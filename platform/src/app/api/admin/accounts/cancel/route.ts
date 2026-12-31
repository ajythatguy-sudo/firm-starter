import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import {
  admitLegacyAdminAccountStrict,
} from '@/lib/admin-legacy-account-admission'
import {
  classifyAdminAccountVendorError,
  classifyAdminAccountVendorResult,
  finalizeExactAdminAccountOperationStrict,
  prepareExactAdminAccountOperationStrict,
  recordAdminAccountVendorOutcomeStrict,
} from '@/lib/admin-account-destructive-operations'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const accountId: string | undefined = typeof body.accountId === 'string' ? body.accountId.trim() : undefined
    const reason: string = typeof body.reason === 'string' && body.reason.trim().length > 0
      ? body.reason.trim()
      : 'Cancelled by admin (no reason supplied)'
    const disableInVol: boolean = body.disableInVol === true

    const force: boolean = body.force === true

    if (!accountId) {
      return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    }

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'local_id', id: accountId },
      operation: 'Admin account cancellation',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    if (!admission.ok) {
      return NextResponse.json(admission.body, { status: admission.status })
    }
    const account = admission.account

    if (account.status === 'cancelled') {
      return NextResponse.json({
        success: true,
        already: true,
        account,
        message: `Account ${accountId} was already cancelled`,
      })
    }

    const now = new Date().toISOString()
    const auditNote = `Cancelled by admin-cancel-account ${now} (admin=${admin.email}): ${reason}`
    const prepared = await prepareExactAdminAccountOperationStrict({
      operation: 'cancel',
      account,
      identity: admission.identity,
      resolvedProvider: 'volumetrica',
      vendorAccountId: admission.vendorAccountId!,
      adminId: admin.id,
      adminEmail: admin.email,
      reason,
      force,
      vendorAction: disableInVol ? 'disable' : null,
      localDispositionNote: auditNote,
    })
    if (prepared.kind === 'requires_force') {
      return NextResponse.json({
        error:
          `Refusing to cancel — this active funded account has `
          + `${prepared.tradeCount} trade(s). Retry with force:true only `
          + 'after confirming the exact account.',
        tradeCount: prepared.tradeCount,
        code: 'admin_account_trade_guard_requires_force',
        vendorAlreadyHandled: false,
        requiresForce: true,
      }, { status: 409 })
    }
    if (prepared.kind === 'identity_conflict') {
      return NextResponse.json({
        error:
          'Account identity or provider authority changed; refresh and retry',
        code: prepared.code,
      }, { status: 409 })
    }
    if (prepared.kind === 'operation_in_progress') {
      return NextResponse.json({
        error:
          'A destructive operation is already in progress for this account; '
          + 'do not retry the vendor call',
        code: 'admin_account_operation_in_progress',
        operationId: prepared.operationId,
      }, { status: 409 })
    }
    if (prepared.kind === 'needs_review') {
      return NextResponse.json({
        error:
          'This account has an unresolved destructive operation and requires '
          + 'manual reconciliation before another vendor call',
        code: prepared.code,
        operationId: prepared.operationId,
      }, { status: 409 })
    }

    let operation = prepared.operation
    if (
      prepared.kind === 'prepared'
      && operation.vendorAction === 'disable'
    ) {
      let vendorResult
      try {
        vendorResult = classifyAdminAccountVendorResult(
          'cancel',
          await volumetrica.disableAccountOnce(
            operation.vendorTarget,
            `Cancelled by admin: ${reason.slice(0, 200)}`,
          ),
        )
      } catch (error) {
        vendorResult = classifyAdminAccountVendorError(error)
      }
      try {
        operation = await recordAdminAccountVendorOutcomeStrict({
          operationId: operation.id,
          result: vendorResult,
        })
      } catch (error: any) {
        console.error(
          '[AdminCancelAccount] vendor outcome persistence failed',
          { operationId: operation.id, message: error?.message },
        )
        return NextResponse.json({
          error:
            'The vendor call completed but its outcome could not be '
            + 'persisted. Do not repeat the vendor call; reconcile this '
            + 'operation manually.',
          code: 'admin_account_vendor_outcome_persist_failed',
          operationId: operation.id,
          requiresReview: true,
        }, { status: 503 })
      }
    }

    const finalized = await finalizeExactAdminAccountOperationStrict(
      operation.id,
    )
    if (finalized.kind === 'requires_force') {
      if (finalized.reason === 'trade_guard') {
        return NextResponse.json({
          error:
            `Refusing the local tombstone because `
            + `${finalized.tradeCount ?? 'new'} trade evidence appeared `
            + 'after preparation. The vendor result is already recorded; '
            + 'retry with force:true only after confirming the exact account.',
          code: 'admin_account_trade_guard_requires_force',
          operationId: finalized.operationId,
          tradeCount: finalized.tradeCount,
          vendorOutcome: finalized.vendorOutcome,
          vendorAlreadyHandled:
            finalized.vendorOutcome !== 'not_requested',
          requiresForce: true,
        }, { status: 409 })
      }
      return NextResponse.json({
        error:
          'Vol-side disable did not return conclusive success. The outcome '
          + 'was recorded and the vendor call will not be repeated; retry '
          + 'with force:true only after checking Volumetrica.',
        code: 'admin_account_vendor_disable_requires_force',
        operationId: finalized.operationId,
        tradeCount: finalized.tradeCount,
        vendorOutcome: finalized.vendorOutcome,
        vendorAlreadyHandled: true,
        requiresForce: true,
      }, { status: 502 })
    }
    if (finalized.kind === 'identity_conflict') {
      return NextResponse.json({
        error:
          'Account state changed before the exact local tombstone. The '
          + 'vendor result is preserved for reconciliation.',
        code: 'admin_account_identity_conflict_after_vendor',
        operationId: finalized.operationId,
        requiresReview: finalized.afterVendor,
      }, { status: 409 })
    }
    if (finalized.kind === 'needs_review') {
      return NextResponse.json({
        error:
          'The destructive operation requires manual reconciliation; no '
          + 'local account state was overwritten.',
        code: finalized.code,
        operationId: finalized.operationId,
        vendorOutcome: finalized.vendorOutcome,
      }, { status: 409 })
    }
    if (finalized.kind === 'vendor_pending') {
      return NextResponse.json({
        error:
          'The vendor result has not been recorded. Do not repeat the '
          + 'destructive call until this operation is reconciled.',
        code: 'admin_account_vendor_outcome_pending',
        operationId: finalized.operationId,
      }, { status: 409 })
    }
    if (finalized.kind === 'vendor_rejected') {
      return NextResponse.json({
        error:
          'Volumetrica conclusively rejected the disable request. The '
          + 'local account was not changed; correct the vendor-side '
          + 'condition before starting a new operation.',
        code: 'vendor_disable_rejected',
        operationId: finalized.operationId,
      }, { status: 502 })
    }
    console.log("Application diagnostic [cancel/route.ts:226]"
    )

    return NextResponse.json({
      success: true,
      operationId: finalized.operationId,
      replay: finalized.replay,
      account: finalized.account,
      vol: {
        attempted: operation.vendorAction === 'disable',
        success: operation.vendorOutcome === 'succeeded'
          || operation.vendorOutcome === 'already_absent',
        outcome: operation.vendorOutcome,
        statusCode: operation.vendorStatusCode,
        message: operation.vendorMessage,
      },
    })
  } catch (error: any) {
    console.error('[AdminCancelAccount][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: error?.message || 'Cancel failed' }, { status: 500 })
  }
}
