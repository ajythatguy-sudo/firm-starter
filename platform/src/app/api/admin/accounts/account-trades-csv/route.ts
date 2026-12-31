import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getAccountById,
  getTradeseaTradeDays,
  getWealthchartsTradeDays,
} from '@/lib/db'
import { wealthchartsFillsToDisplayRows } from '@/lib/wealthcharts-trade-normalize'
import { epochOf, sessionDateOf } from '@/lib/cme-sessions'

export const dynamic = 'force-dynamic'

function csvCell(v: unknown): string {
  if (v == null) return ''
  const s = typeof v === 'string' ? v : String(v)
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(',') + '\r\n'
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const accountIdParam = searchParams.get('accountId')
    if (!accountIdParam) {
      return NextResponse.json({ error: 'accountId required' }, { status: 400 })
    }

    let localAccount = await getAccountById(accountIdParam)
    if (!localAccount) {
      const byVol = await sql`
        SELECT id FROM accounts WHERE volumetrica_account_id = ${accountIdParam} LIMIT 1
      `
      if (byVol.rows[0]?.id) {
        localAccount = await getAccountById(byVol.rows[0].id)
      }
    }
    if (!localAccount) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    const localId = localAccount.id
    const volId = localAccount.volumetricaAccountId

    const isWc = localAccount.provider === 'wealthcharts' && !!localAccount.externalAccountId
    const isTradesea = localAccount.provider === 'tradesea' && !!localAccount.externalAccountId
    let tradeRows: any[]
    if (isWc) {
      const wcFills = await sql`
        SELECT external_account_id, redis_message_id, fill_id, fill_time, symbol,
               exchange, side, quantity, price, gross_pnl, net_pnl, commission,
               is_closing, mae, mfe, hold_seconds
        FROM wc_fills
        WHERE external_account_id = ${localAccount.externalAccountId}
        ORDER BY fill_time ASC
      `
      const fills = wcFills.rows.map((r: any) => ({
        externalAccountId: r.external_account_id,
        redisMessageId: r.redis_message_id ?? null,
        fillId: r.fill_id ?? null,
        fillTime: r.fill_time instanceof Date ? r.fill_time.toISOString() : String(r.fill_time),
        symbol: r.symbol ?? null,
        exchange: r.exchange ?? null,
        side: r.side ?? null,
        quantity: r.quantity != null ? Number(r.quantity) : null,
        price: r.price != null ? Number(r.price) : null,
        grossPnl: r.gross_pnl != null ? Number(r.gross_pnl) : null,
        netPnl: r.net_pnl != null ? Number(r.net_pnl) : null,
        commission: r.commission != null ? Number(r.commission) : null,
        isClosing: r.is_closing ?? null,
        mae: r.mae != null ? Number(r.mae) : null,
        mfe: r.mfe != null ? Number(r.mfe) : null,
        holdSeconds: r.hold_seconds != null ? Number(r.hold_seconds) : null,
      }))
      tradeRows = wealthchartsFillsToDisplayRows(fills)
        .map(r => ({
          id: r.id,
          account_id: localId,
          volumetrica_account_id: volId,
          symbol: r.symbol,
          side: r.side,
          quantity: r.quantity,
          entry_price: r.entryPrice,
          exit_price: r.exitPrice,
          pnl: r.pnl,
          commission: r.commission,
          net_pnl: r.netPnl,
          opened_at: r.openedAt,
          closed_at: r.closedAt,
          duration_seconds: r.durationSeconds,
          max_adverse_excursion: r.maxAdverseExcursion,
          max_favorable_excursion: r.maxFavorableExcursion,
          webhook_id: null,
          created_at: r.createdAt,
        }))

    } else if (isTradesea) {

      const tsFills = await sql`
        SELECT external_account_id, fill_id, fill_time, symbol, exchange, side,
               quantity, price, gross_pnl, net_pnl, commission, is_closing,
               source_filename
        FROM tradesea_fills
        WHERE external_account_id = ${localAccount.externalAccountId}
        ORDER BY fill_time ASC
      `

      tradeRows = tsFills.rows.map((r: any) => {
        const fillTime = r.fill_time instanceof Date ? r.fill_time.toISOString() : String(r.fill_time)
        return {
          id: `tsea-${r.external_account_id}-${r.fill_id ?? `${r.source_filename}-${fillTime}`}`,
          account_id: localId,
          volumetrica_account_id: volId,
          symbol: r.symbol ?? null,
          side: r.side ?? null,
          quantity: r.quantity != null ? Number(r.quantity) : null,
          entry_price: null,
          exit_price: r.price != null ? Number(r.price) : null,
          pnl: r.gross_pnl != null ? Number(r.gross_pnl) : null,
          commission: r.commission != null ? Number(r.commission) : null,
          net_pnl: r.net_pnl != null ? Number(r.net_pnl) : null,
          opened_at: null,
          closed_at: fillTime,
          duration_seconds: null,
          max_adverse_excursion: null,
          max_favorable_excursion: null,
          webhook_id: null,
          created_at: fillTime,
        }
      })
    } else {
      const trades = await sql`
        SELECT id, account_id, volumetrica_account_id, symbol, side, quantity,
               entry_price, exit_price, pnl, commission, net_pnl,
               opened_at, closed_at, duration_seconds,
               max_adverse_excursion, max_favorable_excursion,
               webhook_id, created_at
        FROM trades
        WHERE account_id = ${localId} OR volumetrica_account_id = ${volId}
        ORDER BY closed_at ASC NULLS LAST, created_at ASC
      `
      tradeRows = trades.rows
    }

    const HEADER = [
      'id', 'account_id', 'volumetrica_account_id', 'symbol', 'side', 'quantity',
      'entry_price', 'exit_price', 'pnl', 'commission', 'net_pnl',
      'opened_at', 'closed_at', 'duration_seconds',
      'max_adverse_excursion', 'max_favorable_excursion',
      'webhook_id', 'created_at',
    ]

    let csv = csvRow(HEADER)
    for (const t of tradeRows) {
      csv += csvRow([
        t.id, t.account_id, t.volumetrica_account_id, t.symbol, t.side, t.quantity,
        t.entry_price, t.exit_price, t.pnl, t.commission, t.net_pnl,
        t.opened_at?.toISOString?.() ?? t.opened_at,
        t.closed_at?.toISOString?.() ?? t.closed_at,
        t.duration_seconds,
        t.max_adverse_excursion, t.max_favorable_excursion,
        t.webhook_id,
        t.created_at?.toISOString?.() ?? t.created_at,
      ])
    }

    if ((isTradesea || isWc) && localAccount.externalAccountId) {

      const days = isWc
        ? await getWealthchartsTradeDays(localAccount.externalAccountId)
        : await getTradeseaTradeDays(localAccount.externalAccountId)
      const grossBySession = new Map<string, number>()
      for (const t of tradeRows) {
        const closedAt = epochOf(t.closed_at)
        if (closedAt == null) continue
        const day = sessionDateOf(closedAt).sessionDate
        grossBySession.set(day, (grossBySession.get(day) || 0) + (Number(t.pnl) || 0))
      }

      csv += '\r\n'
      const providerLabel = isWc ? 'getWealthchartsTradeDays' : 'getTradeseaTradeDays'
      csv += csvRow([`DAY GROUPING (CME session via ${providerLabel}, $130 winning floor; trade_count = provider fills)`])
      csv += csvRow(['session_day_ct', 'trade_count', 'sum_pnl', 'sum_net_pnl', 'winning_day'])
      for (const d of days) {
        csv += csvRow([d.tradeDate, d.fillCount, (grossBySession.get(d.tradeDate) ?? 0).toFixed(2), d.netPnl.toFixed(2), d.isWinningDay ? 'YES' : ''])
      }
      csv += csvRow([])
      csv += csvRow([`totals (${providerLabel} CME-session count)`, '', '', '', ''])
      csv += csvRow(['trading_days', days.length])
      csv += csvRow(['winning_days', days.filter(d => d.isWinningDay).length])
    } else {

      const byDay = new Map<string, { trades: number; pnl: number; netPnl: number }>()
      for (const t of tradeRows) {
        if (!t.closed_at) continue
        const day = (t.closed_at instanceof Date ? t.closed_at : new Date(t.closed_at))
          .toISOString().slice(0, 10)
        const bucket = byDay.get(day) || { trades: 0, pnl: 0, netPnl: 0 }
        bucket.trades += 1
        bucket.pnl += Number(t.pnl) || 0
        bucket.netPnl += Number(t.net_pnl) || 0
        byDay.set(day, bucket)
      }

      const WINNING_FLOOR = 130
      const sortedDays = Array.from(byDay.entries()).sort(([a], [b]) => a.localeCompare(b))
      const tradingDays = sortedDays.length
      const winningDays = sortedDays.filter(([, v]) => v.netPnl >= WINNING_FLOOR).length

      csv += '\r\n'

      csv += csvRow([`DAY GROUPING (UTC close-day, $130 winning floor${isWc ? '; trade_count = fills for WealthCharts' : ''})`])
      csv += csvRow(['close_day_utc', 'trade_count', 'sum_pnl', 'sum_net_pnl', 'winning_day'])
      for (const [day, v] of sortedDays) {
        csv += csvRow([day, v.trades, v.pnl.toFixed(2), v.netPnl.toFixed(2), v.netPnl >= WINNING_FLOOR ? 'YES' : ''])
      }
      csv += csvRow([])
      csv += csvRow(['totals (local-DB UTC count)', '', '', '', ''])
      csv += csvRow(['trading_days', tradingDays])
      csv += csvRow(['winning_days', winningDays])
    }

    const label = localAccount.volHeader || volId || localId
    const datestamp = new Date().toISOString().slice(0, 10)
    const filename = `trades-${label}-${datestamp}.csv`

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (error: any) {
    console.error('[Admin account-trades-csv] Error:', error)
    return NextResponse.json({ error: 'Export failed: ' + error.message }, { status: 500 })
  }
}
