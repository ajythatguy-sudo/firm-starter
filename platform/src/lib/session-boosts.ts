export const SESSION_TZ = 'America/New_York' as const

export const BOOST_PCT = 0.10

export type SessionVariant = 'ny' | 'asia' | 'london'

export const SESSION_WINDOWS: Record<
  SessionVariant,
  { startHour: number; endHour: number; crossesMidnight: boolean; label: string }
> = {
  asia:   { startHour: 18, endHour: 3,  crossesMidnight: true,  label: 'Asia' },
  london: { startHour: 3,  endHour: 8,  crossesMidnight: false, label: 'London' },
  ny:     { startHour: 8,  endHour: 17, crossesMidnight: false, label: 'New York' },
}

export const SESSION_BOOST_PRICE_USD: Record<SessionVariant, number> = {
  ny: 30,
  asia: 20,
  london: 20,
}

export function sessionBoostSlug(variant: SessionVariant): string {
  return `session_boost_${variant}`
}

export function parseSessionBoostSlug(slug: string): SessionVariant | null {
  const m = /^session_boost_(ny|asia|london)$/.exec(slug || '')
  return m ? (m[1] as SessionVariant) : null
}

export function isSessionBoostSlug(slug: string): boolean {
  return parseSessionBoostSlug(slug) !== null
}

export const SESSION_BOOST_SLUGS: string[] = ['ny', 'asia', 'london'].map((v) =>
  sessionBoostSlug(v as SessionVariant),
)

interface NyParts {
  date: string
  hour: number
  minute: number
  second: number
}

export function nyParts(epochMs: number): NyParts {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: SESSION_TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  })
  const parts = fmt.formatToParts(new Date(epochMs))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  let hour = parseInt(get('hour'), 10)

  if (hour === 24) hour = 0
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour,
    minute: parseInt(get('minute'), 10),
    second: parseInt(get('second'), 10),
  }
}

export function nyDateOf(epochMs: number): string {
  return nyParts(epochMs).date
}

export function addDays(yyyymmdd: string, n: number): string {
  const d = new Date(`${yyyymmdd}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function etWallClockToEpochMs(yyyymmdd: string, hour: number): number {

  const guess = Date.parse(`${yyyymmdd}T${String(hour).padStart(2, '0')}:00:00Z`)
  const p = nyParts(guess)

  const wantedDayMs = Date.parse(`${yyyymmdd}T00:00:00Z`)
  const gotDayMs = Date.parse(`${p.date}T00:00:00Z`)
  const dayDeltaHours = Math.round((gotDayMs - wantedDayMs) / 3_600_000)
  const hourDelta = p.hour + dayDeltaHours - hour
  return guess - hourDelta * 3_600_000
}

export interface SessionWindow {
  variant: SessionVariant

  startMs: number

  endMs: number

  anchorDate: string
}

export function windowForAnchorDate(variant: SessionVariant, anchorDate: string): SessionWindow {
  const cfg = SESSION_WINDOWS[variant]
  const startMs = etWallClockToEpochMs(anchorDate, cfg.startHour)
  const endDate = cfg.crossesMidnight ? addDays(anchorDate, 1) : anchorDate
  const endMs = etWallClockToEpochMs(endDate, cfg.endHour)
  return { variant, startMs, endMs, anchorDate }
}

export function nextSessionWindow(variant: SessionVariant, activationMs: number): SessionWindow {
  const activationEtDate = nyDateOf(activationMs)
  const anchorDate = addDays(activationEtDate, 1)
  return windowForAnchorDate(variant, anchorDate)
}

export function boostCreditUsd(netPnl: number): number {
  if (!Number.isFinite(netPnl)) return 0
  return Math.round(Math.abs(netPnl) * BOOST_PCT * 100) / 100
}

export function isInWindow(win: SessionWindow, closeMs: number): boolean {
  return closeMs >= win.startMs && closeMs < win.endMs
}
