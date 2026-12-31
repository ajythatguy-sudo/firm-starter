import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  advanceWealthchartsVerifiedWatermark,
  WC_STREAM_INGEST_MAX_AGE_SECONDS,
} from '@/lib/db'
import {
  classifyWcFieldFreshness,
  latestWcTradingActivityAt,
  WC_FIELD_FRESHNESS_SELECT_SQL,
} from '@/lib/wc-field-freshness'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const INGEST_HEARTBEAT_STALE_SECONDS = 10 * 60

const TRANSIENT_INGEST_REASONS = new Set(['pending_entries', 'consumer_group_behind'])

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const t0 = Date.now()
  const hourKey = new Date().toISOString().slice(0, 13)
  try {

    await ensureSchema()

    await advanceWealthchartsVerifiedWatermark()

    let ingest: Record<string, unknown> = { checked: false }
    try {

      const { rows: stateRows } = await sql.query(
        `SELECT healthy, last_error, pending_count, checked_at,
                verified_complete_cursor, stream_tail_cursor, group_delivered_cursor,
                EXTRACT(EPOCH FROM (NOW() - checked_at)) AS age_seconds
           FROM wc_stream_ingest_state
          WHERE state_key = 'primary'
          LIMIT 1`,
      )
      const st = stateRows[0]
      const rawAge = st == null ? null : Number(st.age_seconds)
      const ageSeconds = rawAge != null && Number.isFinite(rawAge) ? rawAge : null
      const healthy = st?.healthy === true
      const lastError = st?.last_error == null ? null : String(st.last_error)
      const pendingCount = st?.pending_count == null ? null : Number(st.pending_count)

      const heartbeatStale = ageSeconds == null || ageSeconds > INGEST_HEARTBEAT_STALE_SECONDS
      const structuralFault = !heartbeatStale
        && (lastError != null ? !TRANSIENT_INGEST_REASONS.has(lastError) : !healthy)

      const gatePassing = st != null
        && healthy
        && pendingCount === 0
        && lastError == null
        && ageSeconds != null
        && ageSeconds <= WC_STREAM_INGEST_MAX_AGE_SECONDS

      const ageLabel = ageSeconds == null ? 'never' : `${Math.round(ageSeconds)}s`
      const context = {
        checked_at: st?.checked_at ? new Date(st.checked_at).toISOString() : 'NULL (no row)',
        age_seconds: ageSeconds == null ? 'n/a' : Math.round(ageSeconds),
        healthy: st == null ? 'n/a' : String(healthy),
        last_error: lastError ?? 'none',
        pending_count: pendingCount == null ? 'NULL' : pendingCount,
        verified_complete_cursor: st?.verified_complete_cursor ?? 'NULL',
        stream_tail_cursor: st?.stream_tail_cursor ?? 'NULL',
        group_delivered_cursor: st?.group_delivered_cursor ?? 'NULL',
        payout_gate_passing: String(gatePassing),
      }

      ingest = {
        checked: true,
        present: st != null,
        healthy: st == null ? null : healthy,
        lastError,
        pendingCount,
        checkedAt: st?.checked_at ?? null,
        ageSeconds: ageSeconds == null ? null : Math.round(ageSeconds),
        heartbeatStale,
        structuralFault,
        gatePassing,
      }

      if (heartbeatStale) {
        const { sendOpsAlert } = await import('@/lib/ops-alert')
        await sendOpsAlert({
          key: `wc-ingest-heartbeat-stale:${hourKey}`,
          title: 'WealthCharts stream consumer heartbeat FROZEN — payouts blocked',
          body: `wc_stream_ingest_state has not been updated for ${ageLabel} `
            + `(threshold ${INGEST_HEARTBEAT_STALE_SECONDS}s; the payout gate refuses at `
            + `${WC_STREAM_INGEST_MAX_AGE_SECONDS}s). The Fly bot's Redis consumer is not `
            + 'draining — dead ssh tunnel, dead drain loop, or a dead process. Every '
            + 'WealthCharts payout submission is 503ing and no new snapshots or fills are '
            + 'landing. Check the pilot-bot logs and /health, then restart the consumer.',
          context,
        })
      } else if (structuralFault) {
        const { sendOpsAlert } = await import('@/lib/ops-alert')
        await sendOpsAlert({

          key: `wc-ingest-unhealthy:${lastError ?? 'healthy_false'}:${hourKey}`,
          title: 'WealthCharts stream consumer UNHEALTHY — payouts blocked',
          body: `The consumer is alive (heartbeat ${ageLabel} old) but reporting `
            + `"${lastError ?? 'healthy=false'}", which does not self-heal. The payout gate `
            + 'requires healthy=true, pending_count=0 and last_error IS NULL, so every '
            + 'WealthCharts payout submission is 503ing until this clears.',
          context,
        })
      } else if (!gatePassing) {

        console.error(`[wc-snapshot-freshness] payout gate NOT passing (below page threshold): `
          + `last_error=${lastError ?? 'none'} pending=${pendingCount ?? 'NULL'} age=${ageLabel}`)
      } else {
        console.log(`[wc-snapshot-freshness] ingest heartbeat healthy (age=${ageLabel}, gate passing)`)
      }
    } catch (ingestErr: any) {
      console.error('[wc-snapshot-freshness] ingest-state check FAILED:', ingestErr?.message || ingestErr)
      ingest = { checked: false, error: ingestErr?.message || 'unknown' }
    }

    const { rows } = await sql.query(WC_FIELD_FRESHNESS_SELECT_SQL)
    const now = new Date()
    const assessed = rows.map((row: any) => {
      const tradingActivityObservedAt = latestWcTradingActivityAt(row)
      const assessment = classifyWcFieldFreshness({
        now,
        accountCreatedAt: row.created_at ?? null,
        anyProviderObservedAt: row.any_provider_observed_at ?? null,
        balanceObservedAt: row.balance_observed_at ?? null,
        statusObservedAt: row.status_observed_at ?? null,
        thresholdObservedAt: row.threshold_observed_at ?? null,
        tradingActivityObservedAt,
        balanceResetObservedAt: row.balance_reset_observed_at ?? null,
        balanceResetAttemptObservedAt: row.balance_reset_attempt_observed_at ?? null,
        thresholdResetObservedAt: row.threshold_reset_observed_at ?? null,
      })
      return { row, tradingActivityObservedAt, assessment }
    })
    const attention = assessed.filter(item => item.assessment.needsAttention)
    const idle = assessed.filter(item =>
      !item.assessment.needsAttention
      && (item.assessment.balanceState === 'idle'
        || item.assessment.statusState === 'idle'
        || item.assessment.thresholdState === 'idle'))
    const awaiting = assessed.filter(item =>
      item.assessment.balanceState.startsWith('awaiting_')
      || item.assessment.statusState.startsWith('awaiting_')
      || item.assessment.thresholdState.startsWith('awaiting_'))
    const awaitingThreshold = assessed.filter(item =>
      item.assessment.thresholdState.startsWith('awaiting_'))

    if (attention.length > 0) {
      console.error(`[wc-snapshot-freshness] ${attention.length} account(s) have field freshness defects`)
      for (const item of attention) {
        console.error(`  - ${item.row.external_account_id}: ${item.assessment.reasons.join('; ')}`)
      }
      const { sendOpsAlert } = await import('@/lib/ops-alert')
      await sendOpsAlert({
        key: `wc-field-freshness:${now.toISOString().slice(0, 10)}`,
        title: `WealthCharts field freshness needs attention on ${attention.length} account(s)`,
        body: 'Field-specific provider clocks found a balance that did not follow a reset/activity, '
          + 'an ambiguous balance-reset attempt needing confirmation, or a liquidation threshold '
          + 'that remained missing/stale after real trading activity. '
          + 'Synthetic seed/local rows and null-balance lifecycle events do not satisfy these checks.',
        context: {
          attentionCount: attention.length,
          accountIds: attention.slice(0, 20).map(item => item.row.external_account_id).join(','),
          ingest_heartbeat_stale: String((ingest as any).heartbeatStale ?? 'unknown'),
        },
      })
    } else {
      console.log(`[wc-snapshot-freshness] no actionable field freshness defects (${idle.length} idle, ${awaitingThreshold.length} awaiting threshold activity)`)
    }

    return NextResponse.json({
      ok: true,
      ingest,

      staleCount: attention.length,
      attentionCount: attention.length,
      idleCount: idle.length,
      awaitingCount: awaiting.length,
      awaitingThresholdCount: awaitingThreshold.length,
      durationMs: Date.now() - t0,
      stale: attention.map(({ row, tradingActivityObservedAt, assessment }) => ({
        externalAccountId: row.external_account_id,
        accountType: row.account_type,
        accountSize: Number(row.account_size),
        userEmail: row.email ?? null,
        accountCreatedAt: row.created_at,
        anyProviderObservedAt: row.any_provider_observed_at,
        balanceObservedAt: row.balance_observed_at,
        statusObservedAt: row.status_observed_at,
        thresholdObservedAt: row.threshold_observed_at,
        tradingActivityObservedAt,
        balanceResetObservedAt: row.balance_reset_observed_at,
        balanceResetAttemptObservedAt: row.balance_reset_attempt_observed_at,
        thresholdResetObservedAt: row.threshold_reset_observed_at,
        balanceState: assessment.balanceState,
        statusState: assessment.statusState,
        thresholdState: assessment.thresholdState,
        reasons: assessment.reasons,
      })),
    })
  } catch (err: any) {
    console.error('[wc-snapshot-freshness] FAILED:', err?.message || err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 200 })
  }
}
