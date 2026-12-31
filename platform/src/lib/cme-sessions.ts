export type DayBoundaryStraddle = boolean

export interface ChicagoParts {
  date: string
  hour: number
  minute: number
  weekday: string
}

export function chicagoParts(epoch: number): ChicagoParts {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
    weekday: 'short',
  })
  const parts = fmt.formatToParts(new Date(epoch))
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? ''
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: parseInt(get('hour'), 10),
    minute: parseInt(get('minute'), 10),
    weekday: get('weekday'),
  }
}

export function addDays(yyyymmdd: string, n: number): string {
  const d = new Date(`${yyyymmdd}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export interface SessionAttribution {
  sessionDate: string
  calendarDate: string
  hourCt: number
  weekday: string
  straddle: boolean
}

export function sessionDateOf(epoch: number): SessionAttribution {
  const p = chicagoParts(epoch)
  let sessionDate = p.hour < 16 ? p.date : addDays(p.date, 1)

  const wd = new Date(`${sessionDate}T12:00:00Z`).getUTCDay()
  if (wd === 6) sessionDate = addDays(sessionDate, 2)
  return {
    sessionDate,
    calendarDate: p.date,
    hourCt: p.hour,
    weekday: p.weekday,
    straddle: sessionDate !== p.date,
  }
}

export function epochOf(t: any): number | null {
  if (t == null) return null
  if (typeof t === 'number') return t < 1e12 ? t * 1000 : t
  if (typeof t === 'string') {
    const ms = Date.parse(t)
    return Number.isFinite(ms) ? ms : null
  }
  if (t instanceof Date) {
    const ms = t.getTime()
    return Number.isFinite(ms) ? ms : null
  }
  if (typeof t === 'object' && typeof (t as any).getTime === 'function') {
    const ms = (t as any).getTime()
    return Number.isFinite(ms) ? ms : null
  }
  const ms = Date.parse(String(t))
  return Number.isFinite(ms) ? ms : null
}

export interface TradeLikeForBucketize {
  closedAt?: any
  openedAt?: any
  netPnl?: number | null
  symbol?: string | null
}

export interface SessionDayBucket {

  sessionDate: string

  netPnl: number

  tradeCount: number

  symbols: string[]

  isWinningDay: boolean

  calendarBreakdown: Array<{
    calendarDate: string
    netPnl: number
    tradeCount: number

    isPriorEvening: boolean
  }>

  hasStraddle: boolean
}

export function bucketizeBySession(
  trades: TradeLikeForBucketize[],
  winningDayThreshold: number,
): SessionDayBucket[] {

  const sessions: Record<string, {
    netPnl: number
    tradeCount: number
    symbols: Set<string>
    byCalendar: Record<string, { netPnl: number; tradeCount: number }>
  }> = {}

  for (const t of trades) {
    const ep = epochOf(t.closedAt) ?? epochOf(t.openedAt)
    if (ep == null) continue
    const attr = sessionDateOf(ep)
    if (!sessions[attr.sessionDate]) {
      sessions[attr.sessionDate] = {
        netPnl: 0,
        tradeCount: 0,
        symbols: new Set(),
        byCalendar: {},
      }
    }
    const s = sessions[attr.sessionDate]
    const pnl = Number(t.netPnl ?? 0)
    s.netPnl += pnl
    s.tradeCount++
    if (t.symbol) s.symbols.add(t.symbol)
    if (!s.byCalendar[attr.calendarDate]) {
      s.byCalendar[attr.calendarDate] = { netPnl: 0, tradeCount: 0 }
    }
    s.byCalendar[attr.calendarDate].netPnl += pnl
    s.byCalendar[attr.calendarDate].tradeCount++
  }

  return Object.entries(sessions)
    .map(([sessionDate, s]) => ({
      sessionDate,
      netPnl: Math.round(s.netPnl * 100) / 100,
      tradeCount: s.tradeCount,
      symbols: Array.from(s.symbols),
      isWinningDay: s.netPnl >= winningDayThreshold,
      calendarBreakdown: Object.entries(s.byCalendar)
        .map(([calendarDate, c]) => ({
          calendarDate,
          netPnl: Math.round(c.netPnl * 100) / 100,
          tradeCount: c.tradeCount,

          isPriorEvening: calendarDate < sessionDate,
        }))
        .sort((a, b) => a.calendarDate.localeCompare(b.calendarDate)),
      hasStraddle: Object.keys(s.byCalendar).length > 1,
    }))
    .sort((a, b) => a.sessionDate.localeCompare(b.sessionDate))
}

export function bucketizeByCalendar(
  trades: TradeLikeForBucketize[],
  winningDayThreshold: number,
): Array<{ calendarDate: string; netPnl: number; tradeCount: number; symbols: string[]; isWinningDay: boolean }> {
  const map: Record<string, { netPnl: number; tradeCount: number; symbols: Set<string> }> = {}
  for (const t of trades) {
    const ep = epochOf(t.closedAt) ?? epochOf(t.openedAt)
    if (ep == null) continue
    const attr = sessionDateOf(ep)
    if (!map[attr.calendarDate]) {
      map[attr.calendarDate] = { netPnl: 0, tradeCount: 0, symbols: new Set() }
    }
    map[attr.calendarDate].netPnl += Number(t.netPnl ?? 0)
    map[attr.calendarDate].tradeCount++
    if (t.symbol) map[attr.calendarDate].symbols.add(t.symbol)
  }
  return Object.entries(map)
    .map(([calendarDate, v]) => ({
      calendarDate,
      netPnl: Math.round(v.netPnl * 100) / 100,
      tradeCount: v.tradeCount,
      symbols: Array.from(v.symbols),
      isWinningDay: v.netPnl >= winningDayThreshold,
    }))
    .sort((a, b) => a.calendarDate.localeCompare(b.calendarDate))
}
