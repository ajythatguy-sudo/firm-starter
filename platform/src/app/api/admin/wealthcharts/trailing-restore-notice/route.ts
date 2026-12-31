import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema, logWebhook } from '@/lib/db'
import { sendWcTrailingRestoreEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const STYLE_LABEL: Record<string, string> = { track: 'Gas', street: 'Electric' }

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const commit = request.nextUrl.searchParams.get('commit') === '1'
  const onlyPayout = request.nextUrl.searchParams.get('payout')

  await ensureSchema()

  const { rows } = await sql.query(
    `SELECT pr.id AS payout_id, pr.amount, pr.status AS payout_status,
            pr.wc_risk_reset_balance AS frozen, pr.wc_equity_reset_at,
            a.id AS account_id, a.account_size, a.account_style, a.status AS acct_status,
            a.external_account_id, u.email, u.name,
            lb.balance AS latest_balance
       FROM payout_requests pr
       JOIN accounts a ON a.id = pr.account_id
       JOIN users u ON u.id = a.user_id
       LEFT JOIN LATERAL (
         SELECT s.balance FROM wc_account_snapshots s
          WHERE s.external_account_id = a.external_account_id
            AND s.balance IS NOT NULL
            AND s.redis_message_id NOT LIKE 'local-%'
          ORDER BY s.observed_at DESC LIMIT 1
       ) lb ON TRUE
      WHERE pr.wc_equity_reset_status = 'reversed_trailing'
        AND ($1::text IS NULL OR pr.id = $1)
      ORDER BY pr.wc_equity_reset_at ASC`,
    [onlyPayout],
  )

  const planned: Array<Record<string, any>> = []
  const skipped: Array<{ payoutId: string; reason: string }> = []

  for (const r of rows) {
    if (!r.email) { skipped.push({ payoutId: r.payout_id, reason: 'no email on the user' }); continue }
    const size = Number(r.account_size)
    const frozen = r.frozen != null ? Number(r.frozen) : NaN
    const credited = Number.isFinite(frozen) ? Number((frozen - size).toFixed(2)) : NaN
    const restored = r.latest_balance != null ? Number(r.latest_balance) : NaN
    if (!Number.isFinite(credited) || !(credited > 0)) { skipped.push({ payoutId: r.payout_id, reason: 'credited amount unknowable' }); continue }
    if (!Number.isFinite(restored)) { skipped.push({ payoutId: r.payout_id, reason: 'no live balance to quote' }); continue }

    if (r.acct_status !== 'active') { skipped.push({ payoutId: r.payout_id, reason: `account is '${r.acct_status}', not active — do not claim it is restored` }); continue }

    const styleKey = r.account_style === 'street' ? 'street' : 'track'
    planned.push({
      payoutId: r.payout_id,
      accountId: r.account_id,
      to: r.email,
      name: (r.name || '').split(' ')[0] || 'there',
      accountLabel: `$${(size / 1000).toFixed(0)}K Funded (${STYLE_LABEL[styleKey]})`,
      creditedUsd: credited,
      restoredBalanceUsd: restored,
      pendingPayoutUsd: Number(r.amount),
      payoutStatus: r.payout_status,
      subject: 'Your account is back — that liquidation was our mistake',
      idempotencyKey: `wc-trailing-restore-2026-08-01-${r.payout_id}`,
    })
  }

  if (!commit) {
    return NextResponse.json({ ok: true, mode: 'dry_run', planned, skipped })
  }

  const results: Array<{ payoutId: string; to: string; outcome: string; detail?: string }> = []
  for (const p of planned) {
    try {
      await sendWcTrailingRestoreEmail(p.to, {
        name: p.name,
        payoutId: p.payoutId,
        accountLabel: p.accountLabel,
        creditedUsd: p.creditedUsd,
        restoredBalanceUsd: p.restoredBalanceUsd,
        pendingPayoutUsd: p.pendingPayoutUsd,
      })
      await logWebhook({
        source: 'wc-trailing-restore-notice',
        entityId: p.accountId,
        entityType: 'account',
        payload: { payoutId: p.payoutId, to: p.to, credited: p.creditedUsd, restored: p.restoredBalanceUsd },
      }).catch(() => {})
      results.push({ payoutId: p.payoutId, to: p.to, outcome: 'sent' })
    } catch (err: any) {
      results.push({ payoutId: p.payoutId, to: p.to, outcome: 'error', detail: err?.message })
    }
  }

  return NextResponse.json({ ok: true, mode: 'commit', results, skipped })
}
