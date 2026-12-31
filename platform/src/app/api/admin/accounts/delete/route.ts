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

export async function DELETE(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const accountId = searchParams.get('accountId')
    const body = await request.json().catch(() => ({}))
    const force = body.force === true
      || searchParams.get('force') === 'true'
    const reason = (
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim()
        : 'Retired through the legacy admin account control'
    )

    if (!accountId) {
      return NextResponse.json({ error: 'Account ID required' }, { status: 400 })
    }

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'volumetrica_id', id: accountId },
      operation: 'Admin Volumetrica account deletion',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    if (!admission.ok) {
      return NextResponse.json(admission.body, { status: admission.status })
    }
    const localAccount = admission.account

    if (localAccount.status === 'cancelled') {
      return NextResponse.json({
        success: true,
        already: true,
        account: localAccount,
        message:
          'Account was already retired; its local evidence remains retained',
      })
    }
    if (!['disabled', 'failed'].includes(localAccount.status)) {
      return NextResponse.json({
        error: 'Can only delete disabled or failed accounts',
      }, { status: 400 })
    }

    const now = new Date().toISOString()
    const disposition =
      `Retired by admin-delete-tombstone ${now} `
      + `(admin=${currentUser.email}): ${reason}`
    const prepared = await prepareExactAdminAccountOperationStrict({
      operation: 'delete',
      account: localAccount,
      identity: admission.identity,
      resolvedProvider: 'volumetrica',
      vendorAccountId: admission.vendorAccountId!,
      adminId: currentUser.id,
      adminEmail: currentUser.email,
      reason,
      force,
      vendorAction: 'delete',
      localDispositionNote: disposition,
    })
    if (prepared.kind === 'requires_force') {
      return NextResponse.json({
        error:
          `Refusing to retire this funded account because it retains `
          + `${prepared.tradeCount} trade(s). Retry with force=true only `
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
          'Account identity, provider authority, or terminal state changed; '
          + 'refresh and retry',
        code: prepared.code,
      }, { status: 409 })
    }
    if (prepared.kind === 'operation_in_progress') {
      return NextResponse.json({
        error:
          'A destructive operation is already in progress; do not repeat '
          + 'the Volumetrica delete call',
        code: 'admin_account_operation_in_progress',
        operationId: prepared.operationId,
      }, { status: 409 })
    }
    if (prepared.kind === 'needs_review') {
      return NextResponse.json({
        error:
          'A prior destructive operation requires manual reconciliation '
          + 'before this account can be retired',
        code: prepared.code,
        operationId: prepared.operationId,
      }, { status: 409 })
    }

    let operation = prepared.operation
    if (prepared.kind === 'prepared') {
      let vendorResult
      try {
        vendorResult = classifyAdminAccountVendorResult(
          'delete',
          await volumetrica.deleteTradingAccount(operation.vendorTarget),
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
          '[AdminDeleteAccount] vendor outcome persistence failed',
          { operationId: operation.id, message: error?.message },
        )
        return NextResponse.json({
          error:
            'The vendor delete call completed but its outcome could not be '
            + 'persisted. Do not repeat it; reconcile this operation '
            + 'manually.',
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
      return NextResponse.json({
        error:
          'A funded-account trade guard changed before the local tombstone. '
          + 'The vendor result is recorded; confirm the exact account and '
          + 'retry with force=true without repeating the vendor call.',
        tradeCount: finalized.tradeCount,
        code: 'admin_account_trade_guard_requires_force',
        vendorAlreadyHandled: true,
        requiresForce: true,
        operationId: finalized.operationId,
      }, { status: 409 })
    }
    if (finalized.kind === 'vendor_rejected') {
      return NextResponse.json({
        error:
          'Volumetrica conclusively rejected account deletion. The local '
          + 'account and all evidence were retained.',
        code: 'vendor_delete_rejected',
        operationId: finalized.operationId,
      }, { status: 502 })
    }
    if (
      finalized.kind === 'needs_review'
      || finalized.kind === 'identity_conflict'
    ) {
      return NextResponse.json({
        error:
          'The vendor outcome or local identity requires manual '
          + 'reconciliation. The local account and evidence were retained.',
        code: finalized.kind === 'needs_review'
          ? finalized.code
          : 'admin_account_identity_conflict_after_vendor',
        operationId: finalized.operationId,
        requiresReview: true,
      }, { status: 409 })
    }
    if (finalized.kind === 'vendor_pending') {
      return NextResponse.json({
        error:
          'The vendor result has not been recorded. Do not repeat the '
          + 'delete call until this operation is reconciled.',
        code: 'admin_account_vendor_outcome_pending',
        operationId: finalized.operationId,
      }, { status: 409 })
    }
    return NextResponse.json({
      success: true,
      operationId: finalized.operationId,
      replay: finalized.replay,
      account: finalized.account,
      vendorOutcome: operation.vendorOutcome,
      message:
        'Vendor account handled; local account retired as a cancelled '
        + 'tombstone with all evidence retained',
    })
  } catch (error: any) {
    console.error('[Admin] Delete account error:', error)
    return NextResponse.json({ error: 'Failed to delete account: ' + error.message }, { status: 500 })
  }
}
