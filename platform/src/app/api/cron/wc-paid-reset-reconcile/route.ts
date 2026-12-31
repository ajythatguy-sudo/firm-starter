import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchemaStrict,
  listPendingWealthchartsPaidResetIntents,
  reactivateWealthchartsSeatIfActive,
  refreshUserBillingState,
} from '@/lib/db'
import { cache } from '@/lib/cache'
import { sendOpsAlert } from '@/lib/ops-alert'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import { reconcileWealthchartsPaidResetIntentWithLeaseHeld } from '@/lib/wealthcharts-paid-reset-reconcile'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const STRANDED_ALERT_AGE_HOURS = 6

async function countStrandedIntents(): Promise<
  { count: number; oldestHours: number } | null
> {
  try {
    const { rows } = await sql.query(
      `SELECT COUNT(*)::int AS stranded,
              COALESCE(
                MAX(EXTRACT(EPOCH FROM (NOW() - created_at)) / 3600),
                0
              )::float8 AS oldest_hours
         FROM wealthcharts_paid_reset_intents
        WHERE state IN ('pending_provider', 'provider_confirmed')
          AND created_at < NOW() - ($1::int * INTERVAL '1 hour')`,
      [STRANDED_ALERT_AGE_HOURS],
    )
    return {
      count: Number(rows[0]?.stranded ?? 0),
      oldestHours: Number(rows[0]?.oldest_hours ?? 0),
    }
  } catch (error: any) {
    console.error('[cron/wc-paid-reset-reconcile] stranded count failed:', error?.message || error)
    return null
  }
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    await ensureSchemaStrict()
    const intents = await listPendingWealthchartsPaidResetIntents(25)
    const outcomes = []
    for (const intent of intents) {
      try {
        const outcome = await withWealthchartsAccountMutationLease(
          intent.externalAccountId,
          () => reconcileWealthchartsPaidResetIntentWithLeaseHeld(intent),
        )
        if (outcome.kind === 'completed') {

          await cache.invalidate(`wc_account:${intent.externalAccountId}`)
          await reactivateWealthchartsSeatIfActive(intent.userId).catch(() => false)
          await refreshUserBillingState(intent.userId).catch(() => null)
        }
        outcomes.push({ id: intent.id, kind: outcome.kind })
      } catch (error: any) {
        outcomes.push({ id: intent.id, kind: 'error', reason: error?.message || 'unknown' })
      }
    }

    const finalizedFailures = outcomes.filter(
      o => o.kind === 'contained' || o.kind === 'needs_review',
    ).length
    const stranded = await countStrandedIntents()
    if (finalizedFailures > 0 || (stranded && stranded.count > 0)) {
      await sendOpsAlert({
        key: 'wc-paid-reset-stranded',
        title: 'WealthCharts paid resets are stranded',
        body: `${finalizedFailures} paid-reset intent(s) finalized to a FAILURE state this tick`
          + `${stranded ? ` and ${stranded.count} are still unresolved past ${STRANDED_ALERT_AGE_HOURS}h (oldest ${stranded.oldestHours.toFixed(1)}h)` : ''}. `
          + 'Each one is a trader whose card was already charged. Check '
          + 'wealthcharts_paid_reset_intents.last_error and reconcile or refund by hand.',
        context: {
          finalizedFailures,
          strandedOverThreshold: stranded?.count ?? 'unreadable',
          oldestHours: stranded ? stranded.oldestHours.toFixed(1) : 'unreadable',
          candidates: intents.length,
        },
      }).catch(() => {})
    }

    return NextResponse.json({
      ok: true,
      candidates: intents.length,
      outcomes,
      finalizedFailures,
      strandedOverThreshold: stranded?.count ?? null,
    })
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error?.message || 'unknown' })
  }
}
