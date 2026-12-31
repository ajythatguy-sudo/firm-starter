import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { requireAdmin } from '@/lib/require-admin'
import {
  getUserByEmail, getAccountsByUserId, getTradesByVolAccountId, getTradesByAccountId,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { PAYOUT_RULES } from '@/lib/accountRules'
import { chicagoParts, sessionDateOf, epochOf, bucketizeByCalendar, bucketizeBySession } from '@/lib/cme-sessions'

export const dynamic = 'force-dynamic'

function verifyCronBearer(authHeader: string): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const expected = `Bearer ${secret}`
  if (authHeader.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected))
}

function formatCt(ep: number | null): string | null {
  if (ep == null) return null
  const p = chicagoParts(ep)
  return `${p.date} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} CT (${p.weekday})`
}

interface DayBucket {
  date: string
  netPnl: number
  tradeCount: number
  symbols: string[]
  earliestExitCt: string | null
  latestExitCt: string | null
  isWinningDay: boolean
}

function bucketizeWithTimes(trades: any[], groupBy: 'calendar' | 'session', threshold: number): DayBucket[] {

  const grouped = groupBy === 'calendar'
    ? bucketizeByCalendar(trades, threshold).map(b => ({ date: b.calendarDate, ...b, calendarDate: undefined }))
    : bucketizeBySession(trades, threshold).map(b => ({ date: b.sessionDate, ...b, sessionDate: undefined, calendarBreakdown: undefined, hasStraddle: undefined }))

  const times: Record<string, { min: number | null; max: number | null }> = {}
  for (const t of trades) {
    const ep = epochOf(t.closedAt) ?? epochOf(t.openedAt)
    if (ep == null) continue
    const attr = sessionDateOf(ep)
    const key = groupBy === 'calendar' ? attr.calendarDate : attr.sessionDate
    if (!times[key]) times[key] = { min: null, max: null }
    if (times[key].min == null || ep < times[key].min!) times[key].min = ep
    if (times[key].max == null || ep > times[key].max!) times[key].max = ep
  }
  return grouped.map((b: any) => ({
    date: b.date,
    netPnl: b.netPnl,
    tradeCount: b.tradeCount,
    symbols: b.symbols,
    earliestExitCt: formatCt(times[b.date]?.min ?? null),
    latestExitCt: formatCt(times[b.date]?.max ?? null),
    isWinningDay: b.isWinningDay,
  }))
}

export async function GET(request: NextRequest) {

  const authHeader = request.headers.get('authorization') ?? ''
  if (!verifyCronBearer(authHeader)) {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response
  }

  const { searchParams } = new URL(request.url)
  const email = searchParams.get('email')?.trim()
  const accountIdParam = searchParams.get('accountId')?.trim()
  if (!email) {
    return NextResponse.json({ error: 'Pass ?email=trader@example.com' }, { status: 400 })
  }

  const user = await getUserByEmail(email)
  if (!user) return NextResponse.json({ error: `No user with email ${email}` }, { status: 404 })

  let accounts = await getAccountsByUserId(user.id)
  if (accountIdParam) {
    accounts = accounts.filter(a => a.id === accountIdParam || a.volumetricaAccountId === accountIdParam)
    if (accounts.length === 0) {
      return NextResponse.json({ error: `No account matching ${accountIdParam} on ${email}` }, { status: 404 })
    }
  }

  const threshold = PAYOUT_RULES.MIN_WINNING_DAY_PNL

  const out: any[] = []
  for (const acc of accounts) {

    let trades = await getTradesByVolAccountId(acc.volumetricaAccountId, 1000)
    if (trades.length === 0) {
      trades = await getTradesByAccountId(acc.id, 1000)
    }
    if (trades.length === 0 && acc.volumetricaAccountId) {
      const endDt = new Date().toISOString()
      const startDt = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
      const vol = await volumetrica.getHistoricalTrades(acc.volumetricaAccountId, startDt, endDt).catch(() => null)
      if (vol?.success && Array.isArray(vol.data)) {
        const symbolMap = await volumetrica.getSymbolMap().catch(() => new Map<number, string>())
        trades = vol.data.map(t => volumetrica.normalizeTradeRow(t, symbolMap))
      }
    }

    const calendarBuckets = bucketizeWithTimes(trades as any, 'calendar', threshold)
    const sessionBuckets = bucketizeWithTimes(trades as any, 'session', threshold)

    const tradeTrace = (trades as any[])
      .map(t => {
        const ep = epochOf(t.closedAt) ?? epochOf(t.openedAt)
        if (ep == null) return null
        const info = sessionDateOf(ep)
        return {
          symbol: t.symbol ?? null,
          quantity: t.quantity ?? null,
          netPnl: Number(t.netPnl ?? 0),
          closedAtCt: `${info.calendarDate} ${String(info.hourCt).padStart(2, '0')}:${String(chicagoParts(ep).minute).padStart(2, '0')} CT (${info.weekday})`,
          calendarDate: info.calendarDate,
          sessionDate: info.sessionDate,

          boundaryStraddle: info.calendarDate !== info.sessionDate,
        }
      })
      .filter(Boolean)
      .sort((a: any, b: any) => a.closedAtCt.localeCompare(b.closedAtCt))

    out.push({
      account: {
        id: acc.id,
        volumetricaAccountId: acc.volumetricaAccountId,
        accountType: acc.accountType,
        accountSize: acc.accountSize,
        status: acc.status,
      },
      threshold,
      tradeCount: trades.length,
      summary: {
        calendar: {
          tradingDays: calendarBuckets.length,
          winningDays: calendarBuckets.filter(b => b.isWinningDay).length,
        },
        session: {
          tradingDays: sessionBuckets.length,
          winningDays: sessionBuckets.filter(b => b.isWinningDay).length,
        },
        straddleCount: tradeTrace.filter((t: any) => t.boundaryStraddle).length,
      },
      calendarBuckets,
      sessionBuckets,
      tradeTrace,
    })
  }

  return NextResponse.json({
    email,
    userId: user.id,
    accountsExamined: out.length,
    accounts: out,
    note: 'calendar = grouped by Chicago calendar date of trade exit. session = grouped by CME session date (close before 16:00 CT → calendar date; close at/after 17:00 CT → next calendar date). The system uses SESSION grouping for winning-day counting; traders usually think in calendar days. straddleCount = how many trades cross a session boundary (closed after 17:00 CT) — those are the likely source of confusion.',
  })
}
