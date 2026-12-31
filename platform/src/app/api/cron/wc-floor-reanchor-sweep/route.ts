import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sendOpsAlert } from '@/lib/ops-alert'
import { ensureSchema, getAdminSetting, setAdminSetting } from '@/lib/db'
import { sweepWcPayoutFloorReanchorBacklog } from '@/lib/wealthcharts-payout-risk-reset'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const LIMIT = 200

const BUDGET_MS = 45_000

const ALERT_STATE_KEY = 'wc_floor_reanchor_sweep_alert_state'
const ALERT_STATE_ACTOR = 'wc-floor-reanchor-sweep'

const REMINDER_MS = 24 * 60 * 60 * 1000

interface AlertState {

  signature: string

  firstSeenAt: string

  lastAlertAt: string
}

function parseAlertState(raw: string | null): AlertState | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed.signature !== 'string') return null
    return {
      signature: parsed.signature,
      firstSeenAt: typeof parsed.firstSeenAt === 'string' ? parsed.firstSeenAt : new Date().toISOString(),
      lastAlertAt: typeof parsed.lastAlertAt === 'string' ? parsed.lastAlertAt : new Date(0).toISOString(),
    }
  } catch {
    return null
  }
}

async function pageOnChange(
  signature: string,
  alert: { title: string; body: string; context?: Record<string, string | number | null | undefined> },
): Promise<{ paged: boolean; reason: string }> {
  const now = new Date()
  let previous: AlertState | null = null
  let stateReadable = true
  try {
    const setting = await getAdminSetting(ALERT_STATE_KEY)
    previous = parseAlertState(setting?.valueText ?? null)
    if (setting && previous === null && (setting.valueText ?? null) !== null) stateReadable = false
  } catch (error: any) {
    stateReadable = false
    console.error('[wc-floor-reanchor-sweep] alert state unreadable:', error?.message || error)
  }

  let paged = false
  let reason = 'unchanged'
  if (signature === 'clear') {
    reason = previous && previous.signature !== 'clear' ? 'cleared' : 'clear'
  } else if (!stateReadable) {
    paged = true
    reason = 'state_unreadable'
  } else if (!previous || previous.signature === 'clear') {
    paged = true
    reason = 'first_detection'
  } else if (previous.signature !== signature) {
    paged = true
    reason = 'changed'
  } else {
    const lastAlertAt = Date.parse(previous.lastAlertAt)
    if (!Number.isFinite(lastAlertAt) || now.getTime() - lastAlertAt >= REMINDER_MS) {
      paged = true
      reason = 'daily_reminder'
    }
  }

  if (paged) {

    await sendOpsAlert({
      key: `wc-floor-reanchor-backlog:${signature}`,
      title: alert.title,
      body: alert.body,
      context: {
        ...(alert.context ?? {}),
        alertReason: reason,
        firstSeenAt: signature === (previous?.signature ?? '') ? previous?.firstSeenAt : now.toISOString(),
      },
    }).catch(() => {})
  }

  const next: AlertState = {
    signature,
    firstSeenAt: previous && previous.signature === signature ? previous.firstSeenAt : now.toISOString(),
    lastAlertAt: paged
      ? now.toISOString()
      : (previous?.signature === signature ? previous.lastAlertAt : new Date(0).toISOString()),
  }
  const unchanged = previous
    && previous.signature === next.signature
    && previous.firstSeenAt === next.firstSeenAt
    && previous.lastAlertAt === next.lastAlertAt
  try {

    if (!unchanged) {
      await setAdminSetting(
        ALERT_STATE_KEY,
        { valueText: JSON.stringify(next), valueNum: null },
        ALERT_STATE_ACTOR,
      )
    }
  } catch (error: any) {

    console.error('[wc-floor-reanchor-sweep] could not persist alert state:', error?.message || error)
  }
  return { paged, reason }
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    await ensureSchema()
    const sweep = await sweepWcPayoutFloorReanchorBacklog({
      limit: LIMIT,
      budgetMs: BUDGET_MS,
    })

    if (sweep.budgetExhausted) {

      console.error('[wc-floor-reanchor-sweep] backlog UNMEASURED — selection exceeded its budget')
      const decision = await pageOnChange('unmeasured', {
        title: 'WealthCharts stuck-floor sweep could not measure the backlog',
        body: 'The selection query exceeded its time budget, so the stuck-floor backlog is UNMEASURED this '
          + 'tick — not empty. A trader blocked by an un-re-anchored floor would not be reported until this '
          + 'runs clean.',
        context: { budgetMs: BUDGET_MS, limit: LIMIT },
      })
      return NextResponse.json({
        ok: false,
        measured: false,
        stuck: null,
        alerted: decision.paged,
        alertReason: decision.reason,
        ...sweep,
      }, { status: 200 })
    }

    const stuck = sweep.repairable.length + sweep.manualPeakRepair.length
    if (stuck > 0) {
      console.error('[wc-floor-reanchor-sweep] stuck floors:', {
        repairable: sweep.repairable.map(candidate => candidate.accountId),
        manualPeakRepair: sweep.manualPeakRepair.map(candidate => candidate.accountId),
      })
    }
    const decision = stuck === 0

      ? await pageOnChange('clear', { title: '', body: '' })
      : await pageOnChange(
        `backlog:${sweep.repairable.length}/${sweep.manualPeakRepair.length}`,
        {
          title: 'WealthCharts traders are blocked by a stuck payout floor',
          body: `${stuck} funded account(s) hold a drawdown floor at or above their balance after a payout `
            + 'reset. Each one cannot open a position without being in breach. '
            + `${sweep.repairable.length} would be cleared by the config re-push `
            + '(POST /api/admin/wealthcharts/payout-floor-reanchor — dry-run it first, then ?commit=1) and '
            + `${sweep.manualPeakRepair.length} are TRAILING and need a manual peak reset at the vendor. `
            + 'Nothing here repairs automatically, by design. You are paged on first detection and whenever '
            + 'the count moves, then at most once a day while it holds.',
          context: {
            repairable: sweep.repairable.length,
            manualPeakRepair: sweep.manualPeakRepair.length,
            needsHumanReview: sweep.needsHumanReview,
            indeterminate: sweep.indeterminate,
            scanned: sweep.scanned,
            truncated: sweep.truncated ? 'yes' : 'no',
            accountIds: [...sweep.repairable, ...sweep.manualPeakRepair]
              .map(candidate => candidate.accountId)
              .slice(0, 20)
              .join(','),
          },
        },
      )
    return NextResponse.json({
      ok: true,
      measured: true,
      stuck,
      alerted: decision.paged,
      alertReason: decision.reason,
      ...sweep,
    })
  } catch (error: any) {
    console.error('[wc-floor-reanchor-sweep] failed:', error?.message || error)
    const decision = await pageOnChange('failed', {
      title: 'WealthCharts stuck-floor sweep failed',
      body: 'The scheduled dry-run sweep threw, so the stuck-floor backlog is unmeasured this tick. '
        + 'A trader blocked by an un-re-anchored floor would not be reported until this runs clean.',
      context: { error: String(error?.message || error).slice(0, 500) },
    })

    return NextResponse.json({
      ok: false,
      measured: false,
      stuck: null,
      alerted: decision.paged,
      alertReason: decision.reason,
      error: error?.message || 'unknown',
    }, { status: 200 })
  }
}
