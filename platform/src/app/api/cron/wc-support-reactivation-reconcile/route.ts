import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchemaStrict,
  reactivateWealthchartsSeatIfActive,
  refreshUserBillingState,
} from '@/lib/db'
import {
  listSupportWealthchartsPendingReactivationIntents,
  withSupportWealthchartsReactivationLease,
} from '@/lib/support-wc-reactivation'
import { reconcileSupportWealthchartsReactivationIntentUnderLease } from '@/lib/support-wc-reactivation-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const startedAt = Date.now()
  try {
    await ensureSchemaStrict()
    const candidates = await listSupportWealthchartsPendingReactivationIntents(25)
    const outcomes: Array<{ id: string; accountId: string; kind: string; reason?: string }> = []
    for (const candidate of candidates) {
      try {
        const leased = await withSupportWealthchartsReactivationLease(
          candidate.externalAccountId,
          () => reconcileSupportWealthchartsReactivationIntentUnderLease(candidate),
        )
        if (!leased.acquired) {
          outcomes.push({
            id: candidate.id,
            accountId: candidate.accountId,
            kind: 'leased_elsewhere',
          })
          continue
        }

        if (leased.value.kind === 'recovered') {
          await reactivateWealthchartsSeatIfActive(candidate.userId)
            .catch(() => false)
          await refreshUserBillingState(candidate.userId).catch(() => null)
        }
        outcomes.push({
          id: candidate.id,
          accountId: candidate.accountId,
          kind: leased.value.kind,
          ...('reason' in leased.value ? { reason: leased.value.reason } : {}),
        })
      } catch (error: any) {
        outcomes.push({
          id: candidate.id,
          accountId: candidate.accountId,
          kind: 'error',
          reason: error?.message || 'unknown',
        })
      }
    }
    return NextResponse.json({
      ok: true,
      candidates: candidates.length,
      outcomes,
      durationMs: Date.now() - startedAt,
    })
  } catch (error: any) {
    console.error('[wc-support-reactivation-reconcile] failed:', error?.message || error)

    return NextResponse.json({
      ok: false,
      error: error?.message || 'unknown',
      durationMs: Date.now() - startedAt,
    })
  }
}
