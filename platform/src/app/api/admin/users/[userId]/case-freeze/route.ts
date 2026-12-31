import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import { freezeUserForCase, unfreezeUserForCase } from '@/lib/case-freeze'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const me = await getUserById(payload.userId)
  if (!me?.isAdmin) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { adminId: me.id }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    await ensureSchema()
    const { userId } = await params
    const target = await getUserById(userId)
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const body = await request.json().catch(() => ({}))
    if (typeof body.freeze !== 'boolean') {
      return NextResponse.json({ error: 'Body must include freeze: boolean' }, { status: 400 })
    }
    const reason = typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 1000)
      : undefined

    if (body.freeze) {

      const result = await freezeUserForCase(userId, { reason, actor: auth.adminId, retryVendorPauses: true })
      return NextResponse.json({
        ok: true,
        frozen: true,
        caseFrozenAt: result.caseFrozenAt,
        caseGeneration: result.caseGeneration,
        tradesea: {
          holds: result.tradeseaHoldCount,
          operationsReserved: result.tradeseaOperationCount,
          reviewRequired: result.tradeseaReviewCount,
        },
        actions: result.actions,
        failures: result.failures,
        notes: result.notes,
        skipped: result.skipped,
        ...(result.failures.length > 0 ? { message: 'Freeze flag is set (money gates active); some vendor pauses failed — re-run to retry them.' } : {}),
      })
    }

    const result = await unfreezeUserForCase(userId, {
      actor: auth.adminId,
      acknowledgeNoActions: body.acknowledgeNoActions === true,
    })

    if (result.alreadyUnfrozen) {
      return NextResponse.json({ ok: true, frozen: false, alreadyUnfrozen: true })
    }

    if (result.auditTrailMissing) {
      return NextResponse.json({
        error: 'No case-freeze audit trail was found for this user (the freeze predates the durable action table and its webhook_logs rows were purged at 7 days). Vendor-side pauses may STILL BE LIVE and will not be auto-reverted. Verify every listed account against provider evidence, perform any required provider recovery, then re-run with { acknowledgeNoActions: true } to begin the fenced provider-release flow. This confirmation does not directly clear the case freeze.',
        auditTrailMissing: true,
        nonTerminalAccounts: result.nonTerminalAccounts,
      }, { status: 409 })
    }

    if (result.legacyTradeseaActions?.length) {
      return NextResponse.json({
        error:
          'This freeze contains a historical TradeSea Inactive action. The signed case ledger controls FCM liquidate-only and cannot certify that legacy account-status mutation. The app freeze remains active until R|Manager/current-state evidence confirms the account was manually reactivated and the legacy row is remediated.',
        legacyTradeseaActions: result.legacyTradeseaActions,
        frozen: true,
      }, { status: 409 })
    }

    if (result.malformedActions?.length) {
      return NextResponse.json({
        error:
          'This freeze contains a malformed or unrecognized durable action. No vendor mutation was attempted and the app freeze remains active. Resolve the exact row from provider evidence before retrying release.',
        malformedActions: result.malformedActions,
        frozen: true,
      }, { status: 409 })
    }

    if (result.revertFailures.length > 0) {
      return NextResponse.json({
        ok: true,
        frozen: true,
        reverted: result.reverted,
        revertFailures: result.revertFailures,
        revertNotes: result.revertNotes,
        message: 'Some vendor reverts failed — the freeze flag is KEPT so money stays gated. Re-run to retry.',
      })
    }

    if (result.frozen) {
      return NextResponse.json({
        ok: true,
        frozen: true,
        releasePending: result.releasePending === true,
        retryRequired: result.retryRequired === true,
        releaseFinalizationBlocked:
          result.releaseFinalizationBlocked === true,
        releaseGeneration: result.releaseGeneration,
        reverted: result.reverted,
        revertNotes: result.revertNotes,
        message:
          result.retryRequired
            ? 'A synchronous provider action or lease is still unresolved. Money gates remain active; an administrator must retry this release after the bounded lease or provider error clears.'
            : result.releaseFinalizationBlocked
            ? 'Provider release evidence may settle, but the application freeze cannot clear while the separate commit-bound case-release finalization gate is closed. Money gates remain active.'
            : result.releasePending
            ? 'Synchronous vendor reverts are complete or claimed. Money gates remain active until every signed TradeSea release observation and provider action settles under the exact release generation.'
            : 'Release authority advanced while this request was running. The current case hold remains active.',
      })
    }

    return NextResponse.json({ ok: true, frozen: false, reverted: result.reverted, revertNotes: result.revertNotes })
  } catch (error: any) {
    console.error('[Admin/case-freeze POST] error:', error?.message)
    return NextResponse.json({ error: 'Case freeze failed — re-run to retry' }, { status: 500 })
  }
}
