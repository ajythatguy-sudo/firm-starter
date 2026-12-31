import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getAccountsByUserId,
  getDailyNote,
  upsertDailyNote,
  getSessionBoostCreditsByAccount,
  getTradeseaFillsInWindow,
} from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import { isDemoAccount, buildDemoDayTrades } from '@/lib/demo-data'
import { sessionDateOf, epochOf } from '@/lib/cme-sessions'
import { ensureFreshTrades } from '@/lib/trade-freshness'
import { wealthchartsFillsToDisplayRows } from '@/lib/wealthcharts-trade-normalize'
import { tradeseaFillsToTradeRows } from '@/lib/tradesea-trade-normalize'
import type { WcFillRow } from '@/lib/db'

export const dynamic = 'force-dynamic'

const MAX_NOTE_CHARS = 5000

async function resolveAccount(userId: string, accountIdParam: string) {
  const accounts = await getAccountsByUserId(userId)
  return accounts.find(a => a.volumetricaAccountId === accountIdParam || a.id === accountIdParam) || null
}

async function stampBoostCredits<T extends { id: unknown }>(accountId: string, trades: T[]): Promise<T[]> {
  if (trades.length === 0) return trades
  const boostCredits = await getSessionBoostCreditsByAccount(accountId).catch(
    () => ({}) as Awaited<ReturnType<typeof getSessionBoostCreditsByAccount>>,
  )
  const keys = Object.keys(boostCredits)
  if (keys.length === 0) return trades
  for (const row of trades) {
    const rowId = String((row as any)?.id ?? '')
    const key = keys.find(k => rowId === k || rowId.endsWith(`-${k}`))
    if (key) {
      const c = boostCredits[key]
      ;(row as any).boostCredit = {
        creditUsd: Math.round(c.creditCents) / 100,
        sessionVariant: c.sessionVariant,
        status: c.status,
      }
    }
  }
  return trades
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rl = await rateLimit(request, { maxRequests: 60, windowMs: 60 * 1000 }, payload.userId)
    if (rl) return rl

    const { searchParams } = new URL(request.url)
    const accountIdParam = searchParams.get('accountId')
    const dateParam = searchParams.get('date')
    if (!accountIdParam) return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    if (!dateParam || !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 })
    }

    await ensureSchema()
    const acct = await resolveAccount(payload.userId, accountIdParam)
    if (!acct) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    if (!isDemoAccount(acct.volumetricaAccountId)) await ensureFreshTrades(acct)

    const note = await getDailyNote({
      userId: payload.userId,
      accountId: acct.id,
      noteDate: dateParam,
    })

    if (isDemoAccount(acct.volumetricaAccountId)) {
      const demoTrades = buildDemoDayTrades(
        acct.volumetricaAccountId,
        dateParam,
        Number(acct.accountSize) || 100000,
      ).map(t => ({
        id: t.id,
        symbol: t.symbol,
        side: t.side,
        quantity: t.quantity,
        entryPrice: t.entryPrice,
        exitPrice: t.exitPrice,
        pnl: t.pnl,
        netPnl: t.netPnl,
        openedAt: t.openedAt,
        closedAt: t.closedAt,
        durationSeconds: t.durationSeconds,
      }))
      return NextResponse.json({ note, trades: demoTrades })
    }

    if (acct.provider === 'tradesea' && (acct as any).externalAccountId) {

      const dayStart = new Date(`${dateParam}T00:00:00.000Z`)
      const windowStart = new Date(dayStart)
      windowStart.setUTCDate(dayStart.getUTCDate() - 1)
      const windowEnd = new Date(dayStart)
      windowEnd.setUTCDate(dayStart.getUTCDate() + 2)
      const tsFills = await getTradeseaFillsInWindow(
        (acct as any).externalAccountId,
        windowStart.toISOString(),
        windowEnd.toISOString(),
      )
      const tsTrades = tradeseaFillsToTradeRows(tsFills)
        .filter((t) => {
          const ep = epochOf(t.closedAt ?? t.openedAt)
          return ep != null && sessionDateOf(ep).sessionDate === dateParam
        })
        .slice(0, 200)
        .map((t) => ({
          id: t.id,
          symbol: t.symbol,
          side: t.side,
          quantity: t.quantity,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          pnl: t.pnl,
          netPnl: t.netPnl,
          openedAt: t.openedAt,
          closedAt: t.closedAt,
          durationSeconds: t.durationSeconds,
        }))
      await stampBoostCredits(acct.id, tsTrades)
      return NextResponse.json({ note, trades: tsTrades })
    }
    if (acct.provider === 'wealthcharts' && (acct as any).externalAccountId) {
      const fillsRes = await sql.query(
        `SELECT external_account_id, redis_message_id, fill_id, fill_time, symbol, exchange,
                side, quantity, price, gross_pnl, net_pnl, commission, is_closing, mae, mfe, hold_seconds
           FROM wc_fills
          WHERE external_account_id = $1
            AND fill_time >= ($2::date - INTERVAL '1 day')
            AND fill_time < ($2::date + INTERVAL '2 day')
          ORDER BY fill_time ASC`,
        [(acct as any).externalAccountId, dateParam],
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
      const wcTrades = wealthchartsFillsToDisplayRows(wcRows)
        .filter((t) => {
          const ep = epochOf(t.closedAt ?? t.openedAt)
          return ep != null && sessionDateOf(ep).sessionDate === dateParam
        })
        .slice(0, 200)
        .map((t) => ({
          id: t.id,
          symbol: t.symbol,
          side: t.side,
          quantity: t.quantity,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          pnl: t.pnl,
          netPnl: t.netPnl,
          openedAt: t.openedAt,
          closedAt: t.closedAt,
          durationSeconds: t.durationSeconds,
        }))
      await stampBoostCredits(acct.id, wcTrades)
      return NextResponse.json({ note, trades: wcTrades })
    }

    const tradesResult = await sql.query(
      `SELECT id, symbol, side, quantity, entry_price, exit_price, pnl, net_pnl,
              opened_at, closed_at, duration_seconds, created_at
       FROM trades
       WHERE (account_id = $1 OR volumetrica_account_id = $2)
         AND COALESCE(closed_at, created_at) >= ($3::date - INTERVAL '1 day')
         AND COALESCE(closed_at, created_at) < ($3::date + INTERVAL '2 day')
       ORDER BY COALESCE(closed_at, created_at) ASC`,
      [acct.id, acct.volumetricaAccountId, dateParam],
    )
    const sessionRows = tradesResult.rows.filter((r: any) => {
      const ep = epochOf(r.closed_at ?? r.created_at)
      return ep != null && sessionDateOf(ep).sessionDate === dateParam
    }).slice(0, 200)
    const trades = sessionRows.map((r: any) => ({
      id: r.id,
      symbol: r.symbol,
      side: r.side,
      quantity: r.quantity != null ? Number(r.quantity) : null,
      entryPrice: r.entry_price != null ? Number(r.entry_price) : null,
      exitPrice: r.exit_price != null ? Number(r.exit_price) : null,
      pnl: r.pnl != null ? Number(r.pnl) : null,
      netPnl: r.net_pnl != null ? Number(r.net_pnl) : null,
      openedAt: r.opened_at?.toISOString?.() ?? r.opened_at,
      closedAt: r.closed_at?.toISOString?.() ?? r.closed_at,
      durationSeconds: r.duration_seconds != null ? Number(r.duration_seconds) : null,
    }))
    await stampBoostCredits(acct.id, trades)

    return NextResponse.json({ note, trades })
  } catch (err: any) {
    console.error('[calendar/note GET] error:', err?.message)
    return NextResponse.json({ error: 'Failed to load note' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rl = await rateLimit(request, { maxRequests: 30, windowMs: 60 * 1000 }, payload.userId)
    if (rl) return rl

    const body = await request.json().catch(() => null) as
      | { accountId?: string; date?: string; noteText?: string }
      | null
    if (!body) return NextResponse.json({ error: 'Invalid body' }, { status: 400 })

    const { accountId: accountIdParam, date: dateParam, noteText } = body
    if (!accountIdParam) return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    if (!dateParam || !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 })
    }
    if (typeof noteText !== 'string') {
      return NextResponse.json({ error: 'noteText must be a string' }, { status: 400 })
    }
    if (noteText.length > MAX_NOTE_CHARS) {
      return NextResponse.json({ error: `noteText exceeds ${MAX_NOTE_CHARS} chars` }, { status: 400 })
    }

    await ensureSchema()
    const acct = await resolveAccount(payload.userId, accountIdParam)
    if (!acct) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    const note = await upsertDailyNote({
      userId: payload.userId,
      accountId: acct.id,
      noteDate: dateParam,
      noteText,
    })

    return NextResponse.json({ note })
  } catch (err: any) {
    console.error('[calendar/note PUT] error:', err?.message)
    return NextResponse.json({ error: 'Failed to save note' }, { status: 500 })
  }
}
