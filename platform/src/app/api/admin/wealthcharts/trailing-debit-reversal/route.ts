import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  setAccountStatus,
  clearWealthchartsBlowupLatch,
  clearWealthchartsEnableReconcileMarker,
  markWealthchartsEnableReconciled,
  refreshUserBillingState,
  logWebhook,
  reactivateWealthchartsSeatIfActive,
} from '@/lib/db'
import {
  modifyWcAccount,
  wcEquityRun,
  wcAccountRiskFields,
} from '@/lib/wealthcharts'
import { streetAccountUsesEodDrawdown, type AccountStyle } from '@/lib/accountRules'
import { stampAdminReactivated } from '@/lib/admin-reactivation'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const FLOOR_BUFFER = 50
const STAMP = 'trailing-debit reversal 2026-08-01'

interface Candidate {
  payoutId: string
  accountId: string
  userId: string
  externalAccountId: string
  externalUserId: string | null
  email: string
  style: AccountStyle
  billingStyle: string | null
  acctCreated: string
  size: number
  delta: number
  frozen: number
  credit: number
  latestBalance: number
  peak: number
  floor: number
  projected: number
  acctStatus: string
  restore: boolean
}

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const commit = request.nextUrl.searchParams.get('commit') === '1'
  const onlyPayout = request.nextUrl.searchParams.get('payout')

  await ensureSchema()

  const { rows } = await sql.query(
    `SELECT pr.id AS payout_id, pr.account_id, pr.wc_equity_reset_at,
            pr.wc_risk_reset_balance AS frozen,
            a.user_id, a.external_account_id, a.external_user_id,
            a.account_size, a.account_style, a.billing_style,
            a.created_at AS acct_created, a.status AS acct_status, a.failed_at,
            u.email,
            lb.balance AS latest_balance, lb.peak_balance AS latest_peak,
            lb.observed_at AS latest_observed
       FROM payout_requests pr
       JOIN accounts a ON a.id = pr.account_id
       JOIN users u ON u.id = a.user_id
       LEFT JOIN LATERAL (
         SELECT s.balance, s.observed_at,
                (SELECT s2.peak_balance FROM wc_account_snapshots s2
                  WHERE s2.external_account_id = a.external_account_id
                    AND s2.peak_balance IS NOT NULL
                  ORDER BY s2.observed_at DESC LIMIT 1) AS peak_balance
           FROM wc_account_snapshots s
          WHERE s.external_account_id = a.external_account_id AND s.balance IS NOT NULL
          ORDER BY s.observed_at DESC LIMIT 1
       ) lb ON TRUE
      WHERE LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
        AND a.account_type = 'funded'
        AND pr.wc_equity_reset_status = 'submitted'
        AND ($1::text IS NULL OR pr.id = $1)
      ORDER BY pr.wc_equity_reset_at ASC`,
    [onlyPayout],
  )

  const skipped: Array<{ id: string; reason: string; detail: string }> = []
  const planned: Candidate[] = []

  for (const r of rows) {
    const skip = (reason: string, detail: string) => skipped.push({ id: r.payout_id, reason, detail })
    const size = Number(r.account_size)
    const style: AccountStyle = r.account_style === 'street' ? 'street' : 'track'
    const opts = { billingStyle: r.billing_style, createdAt: r.acct_created }

    if (streetAccountUsesEodDrawdown(style, opts)) { skip('eod_account', 'EOD floor re-anchors; the debit was correct'); continue }
    if (!r.external_account_id) { skip('no_external_id', ''); continue }

    const delta = wcAccountRiskFields(size, style, 'funded', opts).autoLiquidateValue
    const frozen = r.frozen != null ? Number(r.frozen) : NaN
    if (!Number.isFinite(frozen)) { skip('no_frozen_anchor', 'no wc_risk_reset_balance — debit amount is unknowable'); continue }
    const credit = Number((frozen - size).toFixed(2))
    if (!(credit > 0)) { skip('no_debit_applied', `frozen ${frozen} ≤ size ${size}`); continue }

    const latestBalance = r.latest_balance != null ? Number(r.latest_balance) : NaN
    const peak = r.latest_peak != null ? Number(r.latest_peak) : NaN
    if (!Number.isFinite(latestBalance)) { skip('no_observed_balance', 'no balance-bearing snapshot'); continue }
    if (!Number.isFinite(peak) || !(peak > 0)) { skip('no_peak', 'no peak_balance frame — cannot prove the credit clears the floor'); continue }

    const floor = Number((peak - delta).toFixed(2))
    const projected = Number((latestBalance + credit).toFixed(2))

    if (projected < floor + FLOOR_BUFFER) {
      skip('would_still_breach', `latest=${latestBalance} + credit=${credit} → ${projected} < floor ${floor} + ${FLOOR_BUFFER} — needs a human`)
      continue
    }

    const debitAt = r.wc_equity_reset_at ? new Date(r.wc_equity_reset_at).getTime() : NaN
    const failedAt = r.failed_at ? new Date(r.failed_at).getTime() : NaN
    const restore = r.acct_status === 'failed'
      && Number.isFinite(debitAt) && Number.isFinite(failedAt) && failedAt > debitAt

    planned.push({
      payoutId: r.payout_id, accountId: r.account_id, userId: String(r.user_id),
      externalAccountId: r.external_account_id, externalUserId: r.external_user_id ?? null,
      email: r.email, style, billingStyle: r.billing_style ?? null, acctCreated: r.acct_created,
      size, delta, frozen, credit,
      latestBalance, peak, floor, projected, acctStatus: r.acct_status, restore,
    })
  }

  if (!commit) {
    return NextResponse.json({ ok: true, mode: 'dry_run', planned, skipped })
  }

  const results: Array<{ payoutId: string; outcome: string; detail?: string }> = []

  for (const p of planned) {
    try {

      const claim = await sql.query(
        `UPDATE payout_requests
            SET wc_equity_reset_status = 'reversing', updated_at = NOW()
          WHERE id = $1 AND wc_equity_reset_status = 'submitted'`,
        [p.payoutId])
      if ((claim.rowCount ?? 0) === 0) { results.push({ payoutId: p.payoutId, outcome: 'lost_cas' }); continue }

      let eq
      try {
        eq = await wcEquityRun(p.externalAccountId, 'credit', p.credit)
      } catch (err: any) {

        results.push({ payoutId: p.payoutId, outcome: 'UNKNOWN', detail: err?.message })
        continue
      }
      if (!eq.success) {
        await sql.query(
          `UPDATE payout_requests SET wc_equity_reset_status='submitted', wc_equity_reset_last_error=$2, updated_at=NOW()
            WHERE id=$1 AND wc_equity_reset_status='reversing'`,
          [p.payoutId, `${STAMP}: credit refused (${eq.status}): ${eq.message}`.slice(0, 900)])
        results.push({ payoutId: p.payoutId, outcome: 'credit_refused', detail: `${eq.status}: ${eq.message}` })
        continue
      }

      await sql.query(
        `UPDATE payout_requests
            SET wc_equity_reset_status='reversed_trailing', wc_equity_reset_at=NOW(),
                wc_equity_reset_last_error=$2, updated_at=NOW()
          WHERE id=$1 AND wc_equity_reset_status='reversing'`,
        [p.payoutId, `${STAMP}: credited ${p.credit} back`])

      if (!p.restore) {
        results.push({ payoutId: p.payoutId, outcome: 'credited_no_restore', detail: `+${p.credit}; account ${p.acctStatus} (fail not attributable to the debit)` })
        continue
      }

      const risk = wcAccountRiskFields(p.size, p.style, 'funded', {
        billingStyle: p.billingStyle, createdAt: p.acctCreated,
      })
      const put = await modifyWcAccount(p.externalAccountId, {
        accountStatus: 'enabled',
        eodTrailingStatus: 'disabled',
        autoLiquidateValue: p.delta,
        targetBalance: risk.targetBalance,
      })
      if (!put.success) {
        results.push({ payoutId: p.payoutId, outcome: 'credited_enable_failed', detail: `${put.status}: ${put.message}` })
        continue
      }

      await sql.query(
        `UPDATE accounts
            SET status = 'active', failed_at = NULL, reset_eligible_until = NULL, updated_at = NOW()
          WHERE id = $1`,
        [p.accountId])

      await sql.query(
        `DELETE FROM lifecycle_event_log WHERE account_id = $1 AND event_type = 'funded_breached'`,
        [p.accountId]).catch(() => {})
      await clearWealthchartsBlowupLatch(p.externalAccountId, { resetBalance: p.projected }).catch(() => {})

      await clearWealthchartsEnableReconcileMarker(p.externalAccountId).catch(() => {})
      await markWealthchartsEnableReconciled(p.externalAccountId).catch(() => {})
      await stampAdminReactivated(p.accountId).catch(() => {})
      const seatConfirmed = p.externalUserId
        ? await reactivateWealthchartsSeatIfActive(p.userId).catch(() => false)
        : false
      await refreshUserBillingState(p.userId).catch(() => {})
      await logWebhook({
        source: 'wc-trailing-debit-reversal',
        entityId: p.accountId,
        entityType: 'account',
        statusBefore: 'failed',
        statusAfter: 'active',
        payload: {
          stamp: STAMP, payoutId: p.payoutId, email: p.email,
          credit: p.credit, frozen: p.frozen, size: p.size,
          latestBalance: p.latestBalance, projected: p.projected,
          stalePeak: p.peak, floor: p.floor,
          reason: 'trailing payout debit stranded the account below its provider-side floor — no rule break',
        },
      }).catch(() => {})

      results.push({
        payoutId: p.payoutId,
        outcome: seatConfirmed ? 'ok' : 'restored_seat_unconfirmed',
        detail: `credited +${p.credit}, account restored to active (${p.latestBalance} → ${p.projected}, floor ${p.floor})${seatConfirmed ? '' : '; seat requires reconciliation'}`,
      })
    } catch (err: any) {
      results.push({ payoutId: p.payoutId, outcome: 'error', detail: err?.message })
    }
  }

  return NextResponse.json({ ok: true, mode: 'commit', planned: planned.length, skipped, results })
}
