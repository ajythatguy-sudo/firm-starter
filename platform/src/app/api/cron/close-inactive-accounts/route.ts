import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { ensureSchema, updateAccount } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { sendAccountClosedInactivityEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const EVAL_WINDOW_DAYS = 25
const FUNDED_WINDOW_DAYS = 14

const GRACE_DAYS = 1
const DAY_MS = 86_400_000

async function volActivityInWindow(vid: string, windowDays: number): Promise<{ verified: boolean; activeInWindow?: boolean; lastTradeMs?: number | null }> {
  const start = new Date(Date.now() - (windowDays + GRACE_DAYS + 1) * DAY_MS).toISOString()
  const end = new Date(Date.now() + DAY_MS).toISOString()
  try {
    const r: any = await volumetrica.getHistoricalTrades(vid, start, end)
    if (!r?.success) return { verified: false }
    const trades: any[] = Array.isArray(r?.data) ? r.data : (r?.data?.trades ?? r?.data?.items ?? [])
    let lastTradeMs: number | null = null
    for (const t of trades) {
      const cand = t.exitDate ?? t.entryDate ?? t.openedAt ?? t.closedAt ?? null
      const ms = typeof cand === 'number' ? (cand > 1e12 ? cand : cand * 1000) : (cand ? new Date(cand).getTime() : NaN)
      if (Number.isFinite(ms) && (lastTradeMs === null || ms > lastTradeMs)) lastTradeMs = ms
    }
    const activeInWindow = lastTradeMs !== null && (Date.now() - lastTradeMs) < windowDays * DAY_MS
    return { verified: true, activeInWindow, lastTradeMs }
  } catch {
    return { verified: false }
  }
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  await ensureSchema()

  await sql.query(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS admin_reactivated_at TIMESTAMPTZ`).catch(() => {})

  const LIVE = process.env.CLOSE_INACTIVE_LIVE === 'true'
  const INCLUDE_PENDING = process.env.CLOSE_INACTIVE_INCLUDE_PENDING === 'true'

  const healed: any[] = []
  const healCandidates = await sql.query(`
    SELECT a.id, a.volumetrica_account_id vid, a.vol_header, a.account_type, a.created_at, u.email,
           lt.t last_trade
      FROM accounts a
      JOIN users u ON u.id = a.user_id
      LEFT JOIN LATERAL (SELECT MAX(opened_at) t FROM trades WHERE account_id = a.id) lt ON true
     WHERE a.status = 'disabled'
       AND a.inactivity_closed_at IS NOT NULL
       AND a.inactivity_closed_at > NOW() - INTERVAL '14 days'

       AND LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'
       AND a.external_account_id IS NULL
       AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'
       AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'

       AND u.case_frozen_at IS NULL
  `)
  for (const h of healCandidates.rows as any[]) {
    const win = h.account_type === 'evaluation' ? EVAL_WINDOW_DAYS : FUNDED_WINDOW_DAYS
    const last = h.last_trade ? new Date(h.last_trade).getTime() : new Date(h.created_at).getTime()
    const idleDays = Math.floor((Date.now() - last) / 86_400_000)
    if (idleDays >= win) continue

    if (!/^[0-9a-f-]{36}$/.test(String(h.vid || ''))) continue
    const vol = await volActivityInWindow(h.vid, win)
    if (!vol.verified) { console.error(`[close-inactive] SELF-HEAL: Vol verify failed for ${h.vol_header} — leaving closed, retry next run`); continue }
    if (!vol.activeInWindow) { console.log(`[close-inactive] SELF-HEAL: ${h.vol_header} closure JUSTIFIED per Vol ledger (our copy's timestamps misread it) — leaving closed`); continue }

    const en: any = await volumetrica.enableAccount(h.vid).catch((e: any) => ({ success: false, error: e?.message }))
    if (en?.success) {
      await sql.query(`UPDATE accounts SET status='active', inactivity_closed_at=NULL, updated_at=NOW() WHERE id=$1`, [h.id])
      healed.push({ email: h.email, ref: h.vol_header, volLastTrade: vol.lastTradeMs ? new Date(vol.lastTradeMs).toISOString() : null })
      console.log("[close-inactive] SELF-HEAL: reactivated [close-inactive-accounts/route.ts:81]")
    } else {
      console.error(`[close-inactive] SELF-HEAL enable failed for ${h.vol_header}: ${en?.error}`)
    }
  }

  const { rows } = await sql.query(`
    SELECT a.id, a.volumetrica_account_id AS vid, a.external_account_id, a.user_id,
           a.account_type, a.account_size, a.vol_header, a.created_at, a.admin_reactivated_at,
           a.cycle_started_at,
           u.email, u.name,

           GREATEST(lt.last_trade, wf.last_fill) AS last_activity,
           (a.volumetrica_account_id LIKE 'wealthcharts:%') AS is_wc,
           EXISTS (
             SELECT 1 FROM payout_requests p
             WHERE p.account_id = a.id
               AND p.status NOT IN ('paid','rejected','denied','cancelled','failed')
           ) AS has_pending_payout
      FROM accounts a
      JOIN users u ON u.id = a.user_id
      LEFT JOIN LATERAL (
        SELECT MAX(opened_at) AS last_trade FROM trades WHERE account_id = a.id
      ) lt ON true
      LEFT JOIN LATERAL (
        SELECT MAX(fill_time) AS last_fill FROM wc_fills
        WHERE a.external_account_id IS NOT NULL AND external_account_id = a.external_account_id
      ) wf ON true
     WHERE a.status = 'active'

       AND LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'
       AND a.external_account_id IS NULL
       AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'

       AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'

       AND u.case_frozen_at IS NULL

       AND LOWER(u.email) <> ALL(string_to_array($1::text, ','))
  `, [(process.env.INACTIVITY_EXEMPT_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean).join(',')])

  const now = Date.now()
  const toClose: any[] = []
  const held: any[] = []

  for (const r of rows as any[]) {
    const isEval = r.account_type === 'evaluation'
    const windowDays = isEval ? EVAL_WINDOW_DAYS : FUNDED_WINDOW_DAYS

    const anchorCandidates = [
      r.last_activity ? new Date(r.last_activity).getTime() : new Date(r.created_at).getTime(),
      r.admin_reactivated_at ? new Date(r.admin_reactivated_at).getTime() : 0,
      r.cycle_started_at ? new Date(r.cycle_started_at).getTime() : 0,
    ].filter((t) => Number.isFinite(t))
    const lastActivity = Math.max(...anchorCandidates)
    const idleDays = Math.floor((now - lastActivity) / 86_400_000)

    if (idleDays < windowDays + GRACE_DAYS) continue
    const item = {
      id: r.id, vid: r.vid, userId: r.user_id, isWc: !!r.is_wc,
      email: r.email, name: r.name || 'there',
      isEval, windowDays, idleDays,
      accountLabel: `$${Math.round(Number(r.account_size) / 1000)}K ${isEval ? 'Evaluation' : 'Funded'}`,
      accountRef: r.vol_header || undefined,
      neverTraded: !r.last_activity,
    }
    if (r.has_pending_payout) held.push(item)
    else toClose.push(item)
  }

  const targets = INCLUDE_PENDING ? [...toClose, ...held] : toClose
  const summary = {
    mode: LIVE ? 'LIVE' : 'DRY_RUN',
    includePending: INCLUDE_PENDING,
    scanned: rows.length,
    selfHealed: healed,
    wouldClose: toClose.length,
    heldPendingPayout: held.length,
    evalWindowDays: EVAL_WINDOW_DAYS,
    fundedWindowDays: FUNDED_WINDOW_DAYS,
  }

  if (!LIVE) {
    return NextResponse.json({
      ...summary,
      toClose: toClose.map(t => ({ email: t.email, account: t.accountLabel, ref: t.accountRef, idleDays: t.idleDays, neverTraded: t.neverTraded })),
      held: held.map(t => ({ email: t.email, account: t.accountLabel, ref: t.accountRef, idleDays: t.idleDays })),
    })
  }

  const TIME_BUDGET_MS = 240_000
  const started = Date.now()

  let volVetoed = 0
  const results: any[] = []
  let remaining = 0
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]
    if (Date.now() - started > TIME_BUDGET_MS) { remaining = targets.length - i; break }
    try {

      if (t.isWc) { results.push({ email: t.email, account: t.accountLabel, closed: false, error: 'WC excluded' }); continue }

      if (t.vid && /^[0-9a-f-]{36}$/.test(t.vid)) {
        const vol = await volActivityInWindow(t.vid, t.windowDays)
        if (!vol.verified) {
          results.push({ email: t.email, account: t.accountLabel, closed: false, error: 'Vol history fetch failed — skipped, will retry next run' })
          continue
        }
        if (vol.activeInWindow) {
          volVetoed++
          results.push({ email: t.email, account: t.accountLabel, closed: false, error: `VOL VETO: Vol ledger shows last trade ${vol.lastTradeMs ? new Date(vol.lastTradeMs).toISOString().slice(0, 10) : '?'} within ${t.windowDays}d window — our copy is stale/skewed` })
          continue
        }
        const live: any = await volumetrica.getAccount(t.vid).catch((e: any) => ({ success: false, error: e?.message }))
        if (!live?.success || !live?.data) {
          results.push({ email: t.email, account: t.accountLabel, closed: false, error: 'Vol account fetch failed — skipped, will retry next run' })
          continue
        }
        const d: any = live.data
        const openPositions = Array.isArray(d.positions) ? d.positions.length : 0
        const openOrders = Array.isArray(d.orders) ? d.orders.length : 0
        if (openPositions > 0 || openOrders > 0) {
          results.push({ email: t.email, account: t.accountLabel, closed: false, error: `open exposure at Vol (${openPositions} positions, ${openOrders} orders) — not idle, skipped` })
          continue
        }

        const dis: any = await volumetrica.disableAccount(t.vid, `Inactivity closure (${t.idleDays}d idle, ${t.windowDays}d window, Vol-verified)`).catch((e: any) => ({ success: false, error: e?.message }))
        if (!dis?.success) {
          results.push({ email: t.email, account: t.accountLabel, closed: false, error: `Vol disable failed: ${String(dis?.error || 'unknown').slice(0, 80)} — will retry next run` })
          continue
        }
      }
      await updateAccount(t.id, { status: 'disabled' })

      await sql.query(`UPDATE accounts SET inactivity_closed_at=NOW() WHERE id=$1`, [t.id]).catch(() => {})

      const mail = await sendAccountClosedInactivityEmail(t.email, {
        name: t.name, accountLabel: t.accountLabel, accountRef: t.accountRef,
        windowDays: t.windowDays, isEval: t.isEval,
      }).catch((e: any) => ({ success: false, error: e?.message }))
      if (!mail?.success) console.error("[close-inactive] closure EMAIL FAILED for [close-inactive-accounts/route.ts:222]")
      results.push({ email: t.email, account: t.accountLabel, closed: true, emailSent: !!mail?.success })
    } catch (err: any) {
      results.push({ email: t.email, account: t.accountLabel, closed: false, error: err?.message })
    }
  }
  if (volVetoed > 0) console.error(`[close-inactive] VOL VETOED ${volVetoed} nominations — the trades sync is stale/skewed TODAY; notify the operator`)
  return NextResponse.json({ ...summary, closed: results.filter(r => r.closed).length, volVetoed, remaining, results })
}
