import {
  ACCOUNT_RULES,
  PAYOUT_RULES,
  PROFIT_REQUEST_RULE,
  accountMaxPayoutGross,
} from '@/lib/accountRules'

export function isDemoAccount(volId: unknown): volId is string {
  return typeof volId === 'string' && volId.startsWith('TEST-')
}

function hashString(s: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface DemoConfig {

  accountSize: number

  accountType: 'evaluation' | 'funded' | string
}

function rulesFor(accountSize: number) {
  const sizes = [25000, 50000, 100000, 150000] as const

  let best: (typeof sizes)[number] = 25000
  for (const s of sizes) if (accountSize >= s) best = s
  return ACCOUNT_RULES[best]
}

function maxDrawdownFor(accountSize: number): number {
  return accountSize >= 150000 ? 5000 : accountSize >= 100000 ? 3500 : accountSize >= 50000 ? 2000 : 1000
}

const SYMBOLS = ['MNQ', 'MES', 'NQ', 'ES', 'MGC', 'M2K']

interface DemoTrade {
  id: string
  symbol: string
  side: string
  quantity: number
  entryPrice: number
  exitPrice: number
  pnl: number
  commission: number
  netPnl: number
  openedAt: string
  closedAt: string
  durationSeconds: number
  maxAdverseExcursion: number
  maxFavorableExcursion: number
  createdAt: string
}

interface DemoProfile {
  accountSize: number
  accountType: string
  initialBalance: number
  balance: number
  equity: number
  pnl: number
  tradingDays: number
  winningDays: number
  winRate: number
  trades: DemoTrade[]

  trailingDrawdownPeak: number
  trailingDrawdownFloor: number
  trailingDrawdownBuffer: number
  trailingDrawdownMax: number

  cycleStartDt: string
}

function utcMidnight(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
}

export function buildDemoProfile(volId: string, cfg: DemoConfig): DemoProfile {
  const rng = mulberry32(hashString(volId))
  const { accountSize } = cfg
  const accountType = cfg.accountType === 'funded' ? 'funded' : cfg.accountType
  const isFunded = accountType === 'funded'
  const rules = rulesFor(accountSize)
  const profitTarget = rules.profitTarget
  const maxDrawdown = maxDrawdownFor(accountSize)

  const sizeFactor = accountSize / 100000
  const targetPnl = isFunded
    ? Math.round((6500 + rng() * 2500) * sizeFactor)
    : Math.round(profitTarget * (0.45 + rng() * 0.15))

  const tradingDays = isFunded ? 12 : 5
  const winningDays = isFunded ? 7 : 3

  const targetWinRate = isFunded ? 0.62 : 0.57
  const avgWin = 380 + rng() * 60
  const avgLoss = -(200 + rng() * 50)

  const tradesPerDay = isFunded ? 4 : 3
  const totalTrades = tradingDays * tradesPerDay

  const wins = Math.round(totalTrades * targetWinRate)
  const losses = totalTrades - wins

  const rawWinSum = wins * avgWin
  const rawLossSum = losses * avgLoss
  const rawNet = rawWinSum + rawLossSum

  let scale = rawNet !== 0 ? targetPnl / rawNet : 1
  scale = Math.max(0.6, Math.min(1.8, scale))

  const initialBalance = accountSize

  const today = utcMidnight(new Date())
  const sessionDays: Date[] = []
  let cursor = new Date(today)
  while (sessionDays.length < tradingDays) {
    const dow = cursor.getUTCDay()
    if (dow >= 1 && dow <= 5) sessionDays.unshift(new Date(cursor))
    cursor = new Date(cursor.getTime() - 24 * 60 * 60 * 1000)
  }
  const cycleStartDt = sessionDays[0].toISOString().slice(0, 10)

  const dayIsWinning: boolean[] = sessionDays.map((_, i) => i < winningDays)

  for (let i = dayIsWinning.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[dayIsWinning[i], dayIsWinning[j]] = [dayIsWinning[j], dayIsWinning[i]]
  }

  const trades: DemoTrade[] = []
  let runningPnl = 0
  let tradeSeq = 0

  for (let d = 0; d < sessionDays.length; d++) {
    const day = sessionDays[d]
    const dayWinning = dayIsWinning[d]

    const dayTrades = tradesPerDay

    const dayWins = dayWinning ? Math.ceil(dayTrades * 0.75) : Math.floor(dayTrades * 0.4)

    for (let t = 0; t < dayTrades; t++) {
      const isWin = t < dayWins
      const sym = SYMBOLS[Math.floor(rng() * SYMBOLS.length)]
      const qty = 1 + Math.floor(rng() * 3)

      const wiggle = 0.7 + rng() * 0.6
      const gross = isWin ? avgWin * wiggle * scale : avgLoss * wiggle * scale
      const commission = -(0.85 + rng() * 0.6) * qty
      const netPnl = Math.round((gross + commission) * 100) / 100

      const openMin = 30 + Math.floor(rng() * 360)
      const durSec = 60 + Math.floor(rng() * 3000)
      const openedAt = new Date(day.getTime() + (13 * 60 + openMin) * 60 * 1000)
      const closedAt = new Date(openedAt.getTime() + durSec * 1000)

      const side = rng() > 0.5 ? 'Buy' : 'Sell'
      const entryPrice = Math.round((15000 + rng() * 6000) * 100) / 100
      const tickMove = gross / (qty * 2)
      const exitPrice =
        side === 'Buy'
          ? Math.round((entryPrice + tickMove) * 100) / 100
          : Math.round((entryPrice - tickMove) * 100) / 100

      const mae = -Math.abs(Math.round((Math.abs(gross) * (0.3 + rng() * 0.5)) * 100) / 100)
      const mfe = Math.abs(Math.round((Math.abs(gross) * (0.4 + rng() * 0.8)) * 100) / 100)

      tradeSeq++
      runningPnl += netPnl
      trades.push({
        id: `demo-${volId}-${tradeSeq}`,
        symbol: sym,
        side,
        quantity: qty,
        entryPrice,
        exitPrice,
        pnl: Math.round(gross * 100) / 100,
        commission: Math.round(commission * 100) / 100,
        netPnl,
        openedAt: openedAt.toISOString(),
        closedAt: closedAt.toISOString(),
        durationSeconds: durSec,
        maxAdverseExcursion: mae,
        maxFavorableExcursion: mfe,
        createdAt: closedAt.toISOString(),
      })
    }
  }

  const pnl = Math.round(runningPnl * 100) / 100
  const balance = Math.round((initialBalance + pnl) * 100) / 100

  const equity = isFunded ? Math.round((balance + 40 + rng() * 180) * 100) / 100 : balance

  const sortedByTime = [...trades].sort(
    (a, b) => new Date(a.closedAt).getTime() - new Date(b.closedAt).getTime(),
  )
  let cum = initialBalance
  let peak = initialBalance
  for (const tr of sortedByTime) {
    cum += tr.netPnl
    if (cum > peak) peak = cum
  }
  const trailingDrawdownPeak = Math.round(Math.max(peak, balance, initialBalance) * 100) / 100
  const trailingDrawdownFloor = Math.round((trailingDrawdownPeak - maxDrawdown) * 100) / 100
  const trailingDrawdownBuffer = Math.round((equity - trailingDrawdownFloor) * 100) / 100

  const realWins = trades.filter((t) => t.netPnl > 0).length
  const winRate = trades.length > 0 ? (realWins / trades.length) * 100 : 0

  return {
    accountSize,
    accountType,
    initialBalance,
    balance,
    equity,
    pnl,
    tradingDays,
    winningDays,
    winRate,
    trades,
    trailingDrawdownPeak,
    trailingDrawdownFloor,
    trailingDrawdownBuffer,
    trailingDrawdownMax: maxDrawdown,
    cycleStartDt,
  }
}

export interface DemoSnapshot {
  date: string
  balance: number
  equity: number
  pnl: number
  highWaterMark: number
  drawdown: number
  tradesToday: number
}

export function buildDemoSnapshots(volId: string, cfg: DemoConfig): DemoSnapshot[] {
  const profile = buildDemoProfile(volId, cfg)

  const byDay = new Map<string, { pnl: number; trades: number }>()
  const sorted = [...profile.trades].sort(
    (a, b) => new Date(a.closedAt).getTime() - new Date(b.closedAt).getTime(),
  )
  for (const t of sorted) {
    const d = t.closedAt.slice(0, 10)
    const cur = byDay.get(d) ?? { pnl: 0, trades: 0 }
    cur.pnl += t.netPnl
    cur.trades += 1
    byDay.set(d, cur)
  }

  const days = Array.from(byDay.entries()).sort(([a], [b]) => a.localeCompare(b))
  const out: DemoSnapshot[] = []
  let balance = profile.initialBalance
  let hwm = profile.initialBalance

  out.push({
    date: profile.cycleStartDt,
    balance: Math.round(balance * 100) / 100,
    equity: Math.round(balance * 100) / 100,
    pnl: 0,
    highWaterMark: Math.round(hwm * 100) / 100,
    drawdown: 0,
    tradesToday: 0,
  })

  for (const [date, info] of days) {
    balance += info.pnl
    if (balance > hwm) hwm = balance
    const drawdown = Math.max(0, hwm - balance)

    const noiseRng = mulberry32(hashString(volId + date))
    const equity = balance + (noiseRng() - 0.4) * 120
    out.push({
      date,
      balance: Math.round(balance * 100) / 100,
      equity: Math.round(equity * 100) / 100,
      pnl: Math.round(info.pnl * 100) / 100,
      highWaterMark: Math.round(hwm * 100) / 100,
      drawdown: Math.round(drawdown * 100) / 100,
      tradesToday: info.trades,
    })
  }

  return out
}

export function buildDemoAccount(local: any): any {
  const profile = buildDemoProfile(local.volumetricaAccountId, {
    accountSize: Number(local.accountSize) || 100000,
    accountType: local.accountType,
  })
  return {
    id: local.id,
    volumetricaAccountId: local.volumetricaAccountId,
    accountType: local.accountType,
    accountSize: local.accountSize,
    status: local.status,
    billingStyle: local.billingStyle,
    fundedEvalAccountId: local.fundedEvalAccountId,
    balance: profile.balance,
    equity: profile.equity,
    initialBalance: profile.initialBalance,
    volHeader: '',
    resetEligibleUntil: local.resetEligibleUntil ?? null,
    createdAt: local.createdAt,
    splitBasisAt: local.splitBasisAt ?? null,
    provider: local.provider ?? 'volumetrica',
    externalAccountId: local.externalAccountId ?? null,
    powerups: local.powerups ?? {},
    _demo: true,
  }
}

export function buildDemoStats(
  local: any,
  opts: { lastResetDate?: string | null } = {},
): { account: any; stats: any } {
  const profile = buildDemoProfile(local.volumetricaAccountId, {
    accountSize: Number(local.accountSize) || 100000,
    accountType: local.accountType,
  })
  return {
    account: {
      id: local.id,
      volumetricaAccountId: local.volumetricaAccountId,
      accountType: local.accountType,
      accountSize: local.accountSize,
      status: local.status,
      createdAt: local.createdAt,
    },
    stats: {
      balance: profile.balance,
      equity: profile.equity,
      initialBalance: profile.initialBalance,
      pnl: profile.pnl,
      status: 1,
      reason: null,
      tradingDays: profile.tradingDays,
      winningDays: profile.winningDays,
      dailyPL: 0,
      dailyNetPL: 0,
      cycleStartedAt: profile.cycleStartDt,
      lastPayoutResetAt: opts.lastResetDate ?? null,
      trailingDrawdownFloor: profile.trailingDrawdownFloor,
      trailingDrawdownPeak: profile.trailingDrawdownPeak,
      trailingDrawdownBuffer: profile.trailingDrawdownBuffer,
      trailingDrawdownMax: profile.trailingDrawdownMax,
      dailyBreakdown: [],
    },
  }
}

export function buildDemoTrades(local: any, limit = 200): DemoTrade[] {
  const profile = buildDemoProfile(local.volumetricaAccountId, {
    accountSize: Number(local.accountSize) || 100000,
    accountType: local.accountType,
  })

  return [...profile.trades]
    .sort((a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime())
    .slice(0, limit)
}

export function buildDemoStatistics(local: any): any {
  const profile = buildDemoProfile(local.volumetricaAccountId, {
    accountSize: Number(local.accountSize) || 100000,
    accountType: local.accountType,
  })
  const snaps = buildDemoSnapshots(local.volumetricaAccountId, {
    accountSize: Number(local.accountSize) || 100000,
    accountType: local.accountType,
  })
  let hwm = 0
  let maxDd = 0
  for (const s of snaps) {
    if (s.balance > hwm) hwm = s.balance
    if (s.drawdown > maxDd) maxDd = s.drawdown
  }
  const wins = profile.trades.filter((t) => t.netPnl > 0).length
  const losses = profile.trades.filter((t) => t.netPnl < 0).length
  const winningDayCount = profile.winningDays
  const losingDayCount = Math.max(0, profile.tradingDays - profile.winningDays)
  return {
    accountId: local.id,
    tradingDays: profile.tradingDays,
    winningDays: profile.winningDays,
    losingDays: losingDayCount,
    totalPnl: profile.pnl,
    biggestWinDay: Math.round((profile.pnl / Math.max(1, winningDayCount)) * 1.6 * 100) / 100,
    biggestLossDay: -Math.round((Math.abs(profile.pnl) / Math.max(1, profile.tradingDays)) * 0.5 * 100) / 100,
    averageDailyPnl: Math.round((profile.pnl / Math.max(1, profile.tradingDays)) * 100) / 100,
    winRate: profile.tradingDays > 0 ? (winningDayCount / profile.tradingDays) * 100 : 0,
    maxDrawdown: Math.round(maxDd * 100) / 100,
    currentDrawdown: 0,
    highWaterMark: Math.round(hwm * 100) / 100,
    lastUpdated: new Date().toISOString(),

    _tradeWins: wins,
    _tradeLosses: losses,
  }
}

export interface DemoEligibility {
  tradingDays: number
  winningDays: number
  sessionWinningDays: number
  tradeAggWinningDays: number
  tradeAggTradingDays: number
  tradeAggVetoApplied: boolean
  minTradingDays: number
  minWinningDays: number
  eligible: boolean
  accumulatedProfit: number
  computedMaxPayout: number
  rule50Applies: boolean
  provider: string

  demoKyc: 'none' | 'pending' | 'in_review' | 'approved' | 'rejected'
}

export function buildDemoEligibility(local: any): DemoEligibility {
  const profile = buildDemoProfile(local.volumetricaAccountId, {
    accountSize: Number(local.accountSize) || 100000,
    accountType: local.accountType,
  })

  const accumulatedProfit = Math.max(0, Math.round((profile.balance - profile.initialBalance) * 100) / 100)

  const splitBasis = local.splitBasisAt ?? local.createdAt
  const rule50Applies = true
  const computedMaxPayout = Math.min(
    accountMaxPayoutGross(Number(local.accountSize) || 100000, splitBasis),
    Math.floor(rule50Applies ? accumulatedProfit * PROFIT_REQUEST_RULE.PCT : accumulatedProfit),
  )

  const eligible =
    profile.tradingDays >= PAYOUT_RULES.MIN_TRADING_DAYS &&
    profile.winningDays >= PAYOUT_RULES.MIN_WINNING_DAYS

  return {
    tradingDays: profile.tradingDays,
    winningDays: profile.winningDays,

    sessionWinningDays: profile.winningDays,
    tradeAggWinningDays: profile.winningDays,
    tradeAggTradingDays: profile.tradingDays,
    tradeAggVetoApplied: false,
    minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
    minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
    eligible,
    accumulatedProfit,
    computedMaxPayout,
    rule50Applies,
    provider: 'demo',

    demoKyc: profile.accountType === 'funded' ? 'approved' : 'none',
  }
}

const DEMO_CAL_SYMBOLS = SYMBOLS

function ymd(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

export function buildDemoDayTrades(volId: string, date: string, accountSize = 100000): DemoTrade[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return []
  const [y, m, dd] = date.split('-').map(Number)
  const day = new Date(Date.UTC(y, m - 1, dd))
  const dow = day.getUTCDay()
  if (dow === 0 || dow === 6) return []
  const today = utcMidnight(new Date())
  if (day.getTime() > today.getTime()) return []

  const rng = mulberry32(hashString(volId + '|' + date))

  if (rng() < 0.3) return []

  const sizeFactor = accountSize / 100000
  const tradeCount = 2 + Math.floor(rng() * 4)

  const greenDay = rng() < 0.58

  const baseMag = (250 + rng() * 1400) * sizeFactor
  const targetPnl = Math.round((greenDay ? baseMag : -baseMag * (0.6 + rng() * 0.6)))

  const raw: { gross: number; sym: string; qty: number; side: string; openMin: number; durSec: number }[] = []
  let rawSum = 0
  for (let i = 0; i < tradeCount; i++) {
    const isWin = greenDay ? rng() < 0.7 : rng() < 0.4
    const sym = DEMO_CAL_SYMBOLS[Math.floor(rng() * DEMO_CAL_SYMBOLS.length)]
    const qty = 1 + Math.floor(rng() * 3)
    const mag = (180 + rng() * 320) * sizeFactor
    const gross = isWin ? mag : -mag * (0.7 + rng() * 0.5)
    const openMin = 30 + Math.floor(rng() * 360)
    const durSec = 60 + Math.floor(rng() * 3000)
    const side = rng() > 0.5 ? 'Buy' : 'Sell'
    raw.push({ gross, sym, qty, side, openMin, durSec })
    rawSum += gross
  }
  let scale = rawSum !== 0 ? targetPnl / rawSum : 1
  scale = Math.max(0.5, Math.min(2.2, scale))

  const out: DemoTrade[] = []
  let seq = 0
  for (const r of raw) {
    seq++
    const grossScaled = r.gross * scale
    const commission = -(0.85 + rng() * 0.6) * r.qty
    const netPnl = Math.round((grossScaled + commission) * 100) / 100
    const openedAt = new Date(day.getTime() + (13 * 60 + r.openMin) * 60 * 1000)
    const closedAt = new Date(openedAt.getTime() + r.durSec * 1000)
    const entryPrice = Math.round((15000 + rng() * 6000) * 100) / 100
    const tickMove = grossScaled / (r.qty * 2)
    const exitPrice =
      r.side === 'Buy'
        ? Math.round((entryPrice + tickMove) * 100) / 100
        : Math.round((entryPrice - tickMove) * 100) / 100
    const mae = -Math.abs(Math.round(Math.abs(grossScaled) * (0.3 + rng() * 0.5) * 100) / 100)
    const mfe = Math.abs(Math.round(Math.abs(grossScaled) * (0.4 + rng() * 0.8) * 100) / 100)
    out.push({
      id: `demo-cal-${volId}-${date}-${seq}`,
      symbol: r.sym,
      side: r.side,
      quantity: r.qty,
      entryPrice,
      exitPrice,
      pnl: Math.round(grossScaled * 100) / 100,
      commission: Math.round(commission * 100) / 100,
      netPnl,
      openedAt: openedAt.toISOString(),
      closedAt: closedAt.toISOString(),
      durationSeconds: r.durSec,
      maxAdverseExcursion: mae,
      maxFavorableExcursion: mfe,
      createdAt: closedAt.toISOString(),
    })
  }

  out.sort((a, b) => new Date(a.closedAt).getTime() - new Date(b.closedAt).getTime())
  return out
}

export interface DemoCalendarDay {
  date: string
  inMonth: boolean
  pnl: number
  tradeCount: number
  hasNote: boolean
}

export interface DemoCalendar {
  accountId: string
  month: string
  gridStart: string
  gridEnd: string
  days: DemoCalendarDay[]
  totals: { totalPnl: number; tradeCount: number; tradingDays: number; winningDays: number }
}

export function buildDemoCalendar(local: any, month: string): DemoCalendar {
  const volId: string = local.volumetricaAccountId
  const accountSize = Number(local.accountSize) || 100000
  const [year, monthIdx0] = month.split('-').map(Number)
  const monthIdx = monthIdx0 - 1
  const firstOfMonth = new Date(Date.UTC(year, monthIdx, 1))
  const gridStart = new Date(firstOfMonth)
  gridStart.setUTCDate(firstOfMonth.getUTCDate() - firstOfMonth.getUTCDay())
  const gridEnd = new Date(gridStart)
  gridEnd.setUTCDate(gridStart.getUTCDate() + 41)

  const days: DemoCalendarDay[] = []
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart)
    d.setUTCDate(gridStart.getUTCDate() + i)
    const dStr = ymd(d)
    const dayTrades = buildDemoDayTrades(volId, dStr, accountSize)
    const pnl = Math.round(dayTrades.reduce((s, t) => s + t.netPnl, 0) * 100) / 100
    days.push({
      date: dStr,
      inMonth: d.getUTCMonth() === monthIdx,
      pnl,
      tradeCount: dayTrades.length,
      hasNote: false,
    })
  }

  const totals = days
    .filter(d => d.inMonth)
    .reduce(
      (acc, d) => {
        acc.totalPnl += d.pnl
        acc.tradeCount += d.tradeCount
        acc.tradingDays += d.tradeCount > 0 ? 1 : 0
        acc.winningDays += d.pnl > 0 ? 1 : 0
        return acc
      },
      { totalPnl: 0, tradeCount: 0, tradingDays: 0, winningDays: 0 },
    )
  totals.totalPnl = Math.round(totals.totalPnl * 100) / 100

  return {
    accountId: local.id,
    month,
    gridStart: ymd(gridStart),
    gridEnd: ymd(gridEnd),
    days,
    totals,
  }
}
