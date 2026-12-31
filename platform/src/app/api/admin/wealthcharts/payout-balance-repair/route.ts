import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema } from '@/lib/db'
import {
  modifyWcAccount,
  wcEquityRun,
  wcAccountRiskFields,
  type WcAccountRiskFields,
} from '@/lib/wealthcharts'
import { streetAccountUsesEodDrawdown, type AccountStyle } from '@/lib/accountRules'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const BREACH_BUFFER = 50
const STAMP = 'retro-repair 2026-07-30'

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const commit = request.nextUrl.searchParams.get('commit') === '1'
  const onlyPayout = request.nextUrl.searchParams.get('payout')

  await ensureSchema()

  const { rows } = await sql.query(
    `SELECT pr.id AS payout_id, pr.account_id, pr.amount, pr.created_at,
            a.status AS acct_status, a.account_size, a.account_style, a.billing_style,
            a.created_at AS acct_created, a.external_account_id,
            COALESCE(
              pr.wc_risk_reset_balance,
              (SELECT s.balance FROM wc_account_snapshots s
                WHERE s.external_account_id = a.external_account_id
                  AND s.balance IS NOT NULL AND s.observed_at <= pr.created_at
                ORDER BY s.observed_at DESC LIMIT 1)
            ) AS frozen,
            lb.balance AS latest_balance,
            lb.observed_at AS latest_observed,
            lb.open_position_count AS latest_open_positions,
            (SELECT COUNT(*) FROM payout_requests pr2
              WHERE pr2.account_id = pr.account_id AND pr2.created_at > pr.created_at) AS newer_payouts
       FROM payout_requests pr
       JOIN accounts a ON a.id = pr.account_id
       LEFT JOIN LATERAL (
         SELECT s.balance, s.observed_at, s.open_position_count
           FROM wc_account_snapshots s
          WHERE s.external_account_id = a.external_account_id AND s.balance IS NOT NULL
          ORDER BY s.observed_at DESC LIMIT 1
       ) lb ON TRUE
      WHERE pr.status = 'pending'

        AND COALESCE(pr.wc_risk_reset_contract_version, 1) = 1
        AND pr.created_at < TIMESTAMPTZ '2026-07-30 00:00:00+00'
        AND LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
        AND a.account_type = 'funded'

        AND (pr.wc_equity_reset_status IS NULL
             OR pr.wc_equity_reset_status = 'pending')
        AND ($1::text IS NULL OR pr.id = $1)
      ORDER BY pr.created_at ASC`,
    [onlyPayout],
  )

  const skipped: Array<{ id: string; reason: string; detail: string }> = []
  const planned: Array<{
    payoutId: string; accountId: string; externalAccountId: string
    style: AccountStyle; eod: boolean; size: number; delta: number
    billingStyle: string | null; acctCreated: string
    frozen: number; debit: number; latest: number; projected: number; floor: number
  }> = []

  for (const r of rows) {
    const size = Number(r.account_size)
    const style: AccountStyle = r.account_style === 'street' ? 'street' : 'track'
    const opts = { billingStyle: r.billing_style, createdAt: r.acct_created }
    const eod = streetAccountUsesEodDrawdown(style, opts)
    const delta = wcAccountRiskFields(size, style, 'funded', opts).autoLiquidateValue
    const frozen = r.frozen != null ? Number(r.frozen) : NaN
    const latest = r.latest_balance != null ? Number(r.latest_balance) : NaN
    const skip = (reason: string, detail: string) => skipped.push({ id: r.payout_id, reason, detail })

    if (!eod) { skip('trailing_never_fires', `${style}/${r.billing_style ?? 'standard'} runs a provider-side trailing peak — no re-anchor write exists`); continue }
    if (r.acct_status !== 'active') { skip('inactive_account', `account status=${r.acct_status}`); continue }
    if (Number(r.newer_payouts) > 0) { skip('superseded', `${r.newer_payouts} newer payout(s)`); continue }
    if (!r.external_account_id) { skip('no_external_id', ''); continue }
    if (!Number.isFinite(frozen)) { skip('no_frozen_anchor', 'no marker balance and no snapshot ≤ request'); continue }
    if (!Number.isFinite(latest)) { skip('no_observed_balance', 'no balance-bearing snapshot'); continue }
    if (r.latest_open_positions != null && Number(r.latest_open_positions) > 0) {
      skip('open_position_at_last_frame', `open=${r.latest_open_positions} @ ${r.latest_observed}`); continue
    }
    const debit = Number((frozen - size).toFixed(2))
    const floor = Number((size - delta).toFixed(2))
    const projected = Number((latest - Math.max(debit, 0)).toFixed(2))
    if (debit > 0 && projected < floor + BREACH_BUFFER) {
      skip('would_breach', `latest=${latest} − debit=${debit} → ${projected} < floor ${floor} + ${BREACH_BUFFER}`); continue
    }
    planned.push({
      payoutId: r.payout_id, accountId: r.account_id, externalAccountId: r.external_account_id,
      style, eod, size, delta, billingStyle: r.billing_style, acctCreated: r.acct_created,
      frozen, debit, latest, projected, floor,
    })
  }

  if (!commit) {
    return NextResponse.json({ ok: true, mode: 'dry_run', planned, skipped })
  }

  const results: Array<{ payoutId: string; outcome: string; detail?: string }> = []
  for (const p of planned) {
    try {
      await sql.query(
        `UPDATE payout_requests SET wc_equity_reset_status = 'pending', updated_at = NOW()
          WHERE id = $1
            AND COALESCE(wc_risk_reset_contract_version, 1) = 1
            AND created_at < TIMESTAMPTZ '2026-07-30 00:00:00+00'
            AND wc_equity_reset_status IS NULL`,
        [p.payoutId])
      const claim = await sql.query(
        `UPDATE payout_requests
            SET wc_equity_reset_status = 'sending', wc_equity_reset_attempt_at = NOW(), updated_at = NOW()
          WHERE id = $1
            AND COALESCE(wc_risk_reset_contract_version, 1) = 1
            AND created_at < TIMESTAMPTZ '2026-07-30 00:00:00+00'
            AND wc_equity_reset_status = 'pending' AND wc_equity_reset_attempt_at IS NULL`,
        [p.payoutId])
      if ((claim.rowCount ?? 0) === 0) { results.push({ payoutId: p.payoutId, outcome: 'lost_cas' }); continue }

      const opts = { billingStyle: p.billingStyle, createdAt: p.acctCreated }
      const changes: Partial<WcAccountRiskFields> = {
        eodTrailingStatus: 'enabled',
        autoLiquidateValue: p.delta,
        targetBalance: wcAccountRiskFields(p.size, p.style, 'funded', opts).targetBalance,
        endOfDayTrailingValue: p.floor,
      }
      const put = await modifyWcAccount(p.externalAccountId, changes)
      if (!put.success) {
        await sql.query(
          `UPDATE payout_requests SET wc_equity_reset_status='failed', wc_equity_reset_last_error=$2, updated_at=NOW()
            WHERE id=$1 AND wc_equity_reset_status='sending'`,
          [p.payoutId, `${STAMP}: risk PUT failed (${put.status}): ${put.message}`.slice(0, 900)])
        results.push({ payoutId: p.payoutId, outcome: 'risk_put_refused', detail: `${put.status}: ${put.message}` })
        continue
      }

      if (p.debit > 0) {
        let eq
        try {
          eq = await wcEquityRun(p.externalAccountId, 'debit', p.debit)
        } catch (err: any) {

          results.push({ payoutId: p.payoutId, outcome: 'UNKNOWN', detail: err?.message })
          continue
        }
        if (!eq.success) {
          await sql.query(
            `UPDATE payout_requests SET wc_equity_reset_status='failed', wc_equity_reset_last_error=$2, updated_at=NOW()
              WHERE id=$1 AND wc_equity_reset_status='sending'`,
            [p.payoutId, `${STAMP}: debit refused (${eq.status}): ${eq.message}`.slice(0, 900)])
          await modifyWcAccount(p.externalAccountId, {
            ...changes, endOfDayTrailingValue: Number((p.frozen - p.delta).toFixed(2)),
          }).catch(() => {})
          results.push({ payoutId: p.payoutId, outcome: 'debit_refused', detail: `${eq.status}: ${eq.message}` })
          continue
        }
      }

      await sql.query(
        `UPDATE payout_requests
            SET wc_equity_reset_status='submitted', wc_equity_reset_at=NOW(),
                wc_equity_reset_last_error=$2,
                wc_risk_reset_status = COALESCE(wc_risk_reset_status, 'submitted'),
                wc_risk_reset_balance = COALESCE(wc_risk_reset_balance, $3),
                wc_risk_reset_submitted_at = COALESCE(wc_risk_reset_submitted_at, NOW()),
                updated_at=NOW()
          WHERE id=$1
            AND COALESCE(wc_risk_reset_contract_version, 1) = 1
            AND created_at < TIMESTAMPTZ '2026-07-30 00:00:00+00'
            AND wc_equity_reset_status='sending'`,
        [p.payoutId, STAMP, p.frozen])
      results.push({ payoutId: p.payoutId, outcome: 'ok', detail: `floor + debit ${p.debit > 0 ? p.debit : 'none'}` })
    } catch (err: any) {
      results.push({ payoutId: p.payoutId, outcome: 'error', detail: err?.message })
    }
  }

  return NextResponse.json({ ok: true, mode: 'commit', planned: planned.length, skipped, results })
}
