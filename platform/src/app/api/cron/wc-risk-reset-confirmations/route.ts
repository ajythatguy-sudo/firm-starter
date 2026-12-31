import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sendOpsAlert } from '@/lib/ops-alert'
import { reconcileWealthchartsRiskResetConfirmations } from '@/lib/wealthcharts-risk-reset-confirmation'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const results = await reconcileWealthchartsRiskResetConfirmations(50)
    const mismatches = results.filter(result => result.outcome === 'mismatch')
    const timedOut = results.filter(result => result.outcome === 'timed_out')
    const errors = results.filter(result => result.outcome === 'error')
    if (mismatches.length > 0 || timedOut.length > 0) {
      console.error('[wc-risk-reset-confirmations] review required:', { mismatches, timedOut })

      await sendOpsAlert({
        key: 'wc-risk-reset-confirmations-review',
        title: 'WealthCharts payout floor confirmations need review',
        body: `${mismatches.length} floor mismatch(es) and ${timedOut.length} unconfirmable floor(s) this tick. `
          + 'A mismatch means WealthCharts holds a drawdown floor other than the one the payout reset asked '
          + 'for — if it sits at or above the balance the trader cannot open a position without being in '
          + 'breach. Nothing retries these. Review each payout and repair the floor by hand.',
        context: {
          mismatches: mismatches.length,
          timedOut: timedOut.length,
          scanned: results.length,
          payoutIds: [...mismatches, ...timedOut].map(result => result.payoutId).slice(0, 20).join(','),
        },
      })
    }
    return NextResponse.json({
      ok: errors.length === 0,
      scanned: results.length,
      mismatches: mismatches.length,
      timedOut: timedOut.length,
      results,
    }, { status: errors.length === 0 ? 200 : 500 })
  } catch (error: any) {
    console.error('[wc-risk-reset-confirmations] cron failed:', error?.message || error)
    await sendOpsAlert({
      key: 'wc-risk-reset-confirmations-cron-failed',
      title: 'WealthCharts floor-confirmation cron failed',
      body: 'The confirmation reconciler threw before it could classify anything, so no floor was confirmed '
        + 'this tick and any pending mismatch stays invisible. Check the run and the v2 schema guard.',
      context: { error: String(error?.message || error).slice(0, 500) },
    }).catch(() => {})
    return NextResponse.json({ ok: false, error: error?.message || 'unknown' }, { status: 500 })
  }
}
