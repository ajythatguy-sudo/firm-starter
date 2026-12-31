import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getAccountsByUserId, getDailyNotesInRange, getTradeseaFillsInWindow } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import { isDemoAccount, buildDemoCalendar } from '@/lib/demo-data'
import { bucketizeBySession } from '@/lib/cme-sessions'
import { ensureFreshTrades } from '@/lib/trade-freshness'
import { wealthchartsFillsToDisplayRows } from '@/lib/wealthcharts-trade-normalize'
import { tradeseaFillsToTradeRows } from '@/lib/tradesea-trade-normalize'
import type { WcFillRow } from '@/lib/db'
import { PAYOUT_RULES } from '@/lib/accountRules'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rateLimitResult = await rateLimit(request, { maxRequests: 60, windowMs: 60 * 1000 }, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const { searchParams } = new URL(request.url)
    const accountIdParam = searchParams.get('accountId')
    const monthParam = searchParams.get('month')
    if (!accountIdParam) return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    if (!monthParam || !/^\d{4}-\d{2}$/.test(monthParam)) {
      return NextResponse.json({ error: 'month must be YYYY-MM' }, { status: 400 })
    }

    const accounts = await getAccountsByUserId(payload.userId)
    const localAccount = accounts.find(a => a.volumetricaAccountId === accountIdParam || a.id === accountIdParam)
    if (!localAccount) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    if (isDemoAccount(localAccount.volumetricaAccountId)) {
      return NextResponse.json(buildDemoCalendar(localAccount, monthParam))
    }

    await ensureSchema()

    await ensureFreshTrades(localAccount)

    const [year, monthIdx0] = monthParam.split('-').map(Number)
    const monthIdx = monthIdx0 - 1

    const firstOfMonth = new Date(Date.UTC(year, monthIdx, 1))
    const lastOfMonth = new Date(Date.UTC(year, monthIdx + 1, 0))

    const gridStart = new Date(firstOfMonth)
    gridStart.setUTCDate(firstOfMonth.getUTCDate() - firstOfMonth.getUTCDay())
    const gridEnd = new Date(gridStart)
    gridEnd.setUTCDate(gridStart.getUTCDate() + 41)

    const startStr = gridStart.toISOString().slice(0, 10)
    const endStr = gridEnd.toISOString().slice(0, 10)

    const idForTrades = localAccount.id
    const volId = localAccount.volumetricaAccountId

    let tradeLikes: Array<{ closedAt: any; netPnl: number }>
    if (localAccount.provider === 'tradesea' && (localAccount as any).externalAccountId) {

      const windowStart = new Date(gridStart)
      windowStart.setUTCDate(gridStart.getUTCDate() - 1)
      const windowEnd = new Date(gridEnd)
      windowEnd.setUTCDate(gridEnd.getUTCDate() + 2)
      const tsFills = await getTradeseaFillsInWindow(
        (localAccount as any).externalAccountId,
        windowStart.toISOString(),
        windowEnd.toISOString(),
      )
      tradeLikes = tradeseaFillsToTradeRows(tsFills).map((t) => ({
        closedAt: t.closedAt ?? t.openedAt,
        netPnl: Number(t.netPnl ?? t.pnl) || 0,
      }))
    } else if (localAccount.provider === 'wealthcharts' && (localAccount as any).externalAccountId) {
      const fillsRes = await sql.query(
        `SELECT external_account_id, redis_message_id, fill_id, fill_time, symbol, exchange,
                side, quantity, price, gross_pnl, net_pnl, commission, is_closing, mae, mfe, hold_seconds
           FROM wc_fills
          WHERE external_account_id = $1
            AND fill_time >= ($2::date - INTERVAL '1 day')
            AND fill_time < ($3::date + INTERVAL '2 day')
          ORDER BY fill_time ASC`,
        [(localAccount as any).externalAccountId, startStr, endStr],
      )
      const wcRows: WcFillRow[] = fillsRes.rows.map((r: any) => ({
        externalAccountId: r.external_account_id,
        redisMessageId: r.redis_message_id,
        fillId: r.fill_id,
        fillTime: r.fill_time?.toISOString?.() ?? r.fill_time,
        symbol: r.symbol,
        exchange: r.exchange,
        side: r.side,
        quantity: r.quantity != null ? Number(r.quantity) : null,
        price: r.price != null ? Number(r.price) : null,
        grossPnl: r.gross_pnl != null ? Number(r.gross_pnl) : null,
        netPnl: r.net_pnl != null ? Number(r.net_pnl) : null,
        commission: r.commission != null ? Number(r.commission) : null,
        isClosing: r.is_closing,
        mae: r.mae != null ? Number(r.mae) : null,
        mfe: r.mfe != null ? Number(r.mfe) : null,
        holdSeconds: r.hold_seconds != null ? Number(r.hold_seconds) : null,
      }))
      tradeLikes = wealthchartsFillsToDisplayRows(wcRows).map((t) => ({
        closedAt: t.closedAt ?? t.openedAt,
        netPnl: Number(t.netPnl ?? t.pnl) || 0,
      }))
    } else {
      const tradesRes = await sql.query(
        `SELECT COALESCE(closed_at, created_at) AS closed_at,
                COALESCE(net_pnl, pnl, 0)::float AS net_pnl
         FROM trades
         WHERE (account_id = $1 OR volumetrica_account_id = $2)
           AND COALESCE(closed_at, created_at) >= ($3::date - INTERVAL '1 day')
           AND COALESCE(closed_at, created_at) < ($4::date + INTERVAL '2 day')`,
        [idForTrades, volId, startStr, endStr],
      )
      tradeLikes = tradesRes.rows.map((r: any) => ({
        closedAt: r.closed_at,
        netPnl: Number(r.net_pnl) || 0,
      }))
    }

    const buckets = bucketizeBySession(
      tradeLikes,
      0,
    )
    const pnlByDate = new Map<string, { pnl: number; count: number; straddle: boolean }>()
    for (const b of buckets) {
      pnlByDate.set(b.sessionDate, {
        pnl: b.netPnl,
        count: b.tradeCount,
        straddle: b.hasStraddle,
      })
    }

    const notes = await getDailyNotesInRange({
      userId: payload.userId,
      accountId: localAccount.id,
      start: startStr,
      end: endStr,
    })
    const hasNoteByDate = new Set(notes.map(n => n.noteDate))

    const days: Array<{
      date: string
      inMonth: boolean
      pnl: number
      tradeCount: number
      hasNote: boolean

      straddle: boolean
    }> = []
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart)
      d.setUTCDate(gridStart.getUTCDate() + i)
      const dStr = d.toISOString().slice(0, 10)
      const agg = pnlByDate.get(dStr)
      days.push({
        date: dStr,
        inMonth: d.getUTCMonth() === monthIdx,
        pnl: agg?.pnl ?? 0,
        tradeCount: agg?.count ?? 0,
        hasNote: hasNoteByDate.has(dStr),
        straddle: agg?.straddle ?? false,
      })
    }

    const monthTotals = days
      .filter(d => d.inMonth)
      .reduce(
        (acc, d) => {
          acc.totalPnl += d.pnl
          acc.tradeCount += d.tradeCount
          acc.tradingDays += d.tradeCount > 0 ? 1 : 0
          acc.winningDays += d.pnl >= PAYOUT_RULES.MIN_WINNING_DAY_PNL ? 1 : 0
          return acc
        },
        { totalPnl: 0, tradeCount: 0, tradingDays: 0, winningDays: 0 },
      )

    return NextResponse.json({
      accountId: localAccount.id,
      month: monthParam,
      gridStart: startStr,
      gridEnd: endStr,
      days,
      totals: monthTotals,
    })
  } catch (err: any) {
    console.error('[calendar/month] error:', err?.message)
    return NextResponse.json({ error: 'Failed to load calendar' }, { status: 500 })
  }
}
