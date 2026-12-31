import { BRAND } from '@/config/brand'

import {
  buildDemoProfile,
  buildDemoSnapshots,
  buildDemoEligibility,
  buildDemoCalendar,
  buildDemoTrades,
  buildDemoDayTrades,
  buildDemoStatistics,
  type DemoSnapshot,
  type DemoCalendar,
} from '@/lib/demo-data'
import {
  getAccountRules,
  accountTraderSharePct,
  accountMaxPayoutGross,
  accountMaxPayoutNet,
  formatContractLimit,
  maeDenyPct,
  PAYOUT_RULES,
  PROFIT_REQUEST_RULE,
  type AccountStyle,
} from '@/lib/accountRules'

import {
  getResetPriceUsd,
  RESET_DISCOUNT_RATE,
  FUNDED_RESET_PRICE_USD,
  PRODUCTS,
} from '@/lib/stripe'
import { COMMISSION_CREDIT_MIN_AGE_DAYS, isLegacyAccount } from '@/lib/accountRules'

export type V4Status =
  | 'funded'
  | 'active'
  | 'eval'
  | 'breached'
  | 'closed'
  | 'setup'
  | 'passed'

export interface V4Account {
  id: string

  volId: string
  label: string
  accountType: 'funded' | 'evaluation'
  accountSize: number

  style: AccountStyle
  styleLabel: 'Gas' | 'Electric' | 'Diesel'

  provider?: 'volumetrica' | 'tradesea' | 'wealthcharts'

  createdAt: string

  splitBasisAt?: string | null
  status: string

  localStatus?: string | null

  fundedCap?: {
    overCap: boolean
    cap: number
    rank: number | null
    cappedCount: number
    exempt: boolean
  } | null

  uiStatus: V4Status

  balance?: number
  initialBalance?: number
  pnl?: number

  billingStyle?: 'standard' | 'activation' | 'instant'

  resetEligibleUntil?: string | null
}

export const V4_RESET_WINDOW_DEMO_ISO = new Date(
  Date.now() + 40 * 3600 * 1000,
).toISOString()

export const V4_ACCOUNTS: V4Account[] = [
  {
    id: 'demo-acct-1',
    volId: 'TEST-FUND-100K',
    label: 'Gas 100K — Funded',
    accountType: 'funded',
    accountSize: 100000,
    style: 'track',
    styleLabel: 'Gas',
    createdAt: '2026-06-12T15:00:00Z',
    status: 'active',
    uiStatus: 'funded',
  },
  {
    id: 'demo-acct-2',
    volId: 'TEST-EVAL-50K',
    label: 'Electric 50K — Evaluation',
    accountType: 'evaluation',
    accountSize: 50000,
    style: 'street',
    styleLabel: 'Electric',
    createdAt: '2026-06-15T15:00:00Z',
    status: 'active',
    uiStatus: 'eval',
  },
  {
    id: 'demo-acct-3',
    volId: 'TEST-FUND-150K',
    label: 'Diesel 150K — Funded',
    accountType: 'funded',
    accountSize: 150000,
    style: 'street',
    styleLabel: 'Diesel',
    createdAt: '2026-06-10T15:00:00Z',
    status: 'active',
    uiStatus: 'funded',
  },
  {
    id: 'demo-acct-4',
    volId: 'TEST-EVAL-25K',
    label: 'Gas 25K — Evaluation',
    accountType: 'evaluation',
    accountSize: 25000,
    style: 'track',
    styleLabel: 'Gas',
    createdAt: '2026-06-16T15:00:00Z',
    status: 'active',
    uiStatus: 'eval',
  },
  {
    id: 'demo-acct-5',
    volId: 'TEST-FUND-100K-2',
    label: 'Electric 100K — Active',
    accountType: 'funded',
    accountSize: 100000,
    style: 'street',
    styleLabel: 'Electric',
    createdAt: '2026-06-13T15:00:00Z',
    status: 'active',
    uiStatus: 'active',
  },
  {
    id: 'demo-acct-6',
    volId: 'TEST-EVAL-50K-2',
    label: 'Gas 50K — Breached',
    accountType: 'evaluation',
    accountSize: 50000,
    style: 'track',
    styleLabel: 'Gas',
    createdAt: '2026-06-09T15:00:00Z',
    status: 'failed',
    uiStatus: 'breached',
    billingStyle: 'standard',

    resetEligibleUntil: V4_RESET_WINDOW_DEMO_ISO,
  },
]

export function maskVolId(volId: string): string {
  const tail = volId.slice(-4)
  return `PF-••••-${tail}`
}

const STATUS_META: Record<V4Status, { label: string; tone: 'emerald' | 'crimson' | 'neutral' }> = {
  funded: { label: 'Funded', tone: 'emerald' },
  active: { label: 'Active', tone: 'emerald' },
  eval: { label: 'Evaluation', tone: 'neutral' },
  breached: { label: 'Breached', tone: 'crimson' },

  closed: { label: 'Closed', tone: 'neutral' },

  setup: { label: 'Setting up', tone: 'neutral' },
  passed: { label: 'Passed', tone: 'emerald' },
}

export function statusMeta(s: V4Status) {
  return STATUS_META[s]
}

export { RESET_DISCOUNT_RATE, FUNDED_RESET_PRICE_USD }

export interface V4ResetQuote {

  fee: number

  basePrice: number | null

  funded: boolean

  discountPct: number
}

export function v4ResetEligible(account: V4Account, now: number = Date.now()): boolean {
  if (account.uiStatus !== 'breached' && account.status !== 'failed') return false
  if (!account.resetEligibleUntil) return false
  if (new Date(account.resetEligibleUntil).getTime() <= now) return false

  if (isLegacyAccount(account.splitBasisAt ?? account.createdAt)) return false
  if (account.accountType === 'funded') return true

  const bs = account.billingStyle ?? 'standard'
  return bs === 'standard' || bs === 'activation'
}

export function v4ResetQuote(account: V4Account): V4ResetQuote | null {
  const funded = account.accountType === 'funded'
  const fee = getResetPriceUsd(
    account.accountSize,
    account.billingStyle ?? 'standard',
    account.accountType,
    account.style,
  )
  if (fee == null) return null

  const basePrice = funded
    ? null
    : Math.round((fee / (1 - RESET_DISCOUNT_RATE)) * 100) / 100
  return {
    fee,
    basePrice,
    funded,
    discountPct: Math.round(RESET_DISCOUNT_RATE * 100),
  }
}

export interface V4Snapshot extends DemoSnapshot {}

export interface V4ProgressRow {
  name: string
  current: number
  target: number

  text: string
  done: boolean

  pct: number
}

export interface V4Cockpit {
  account: V4Account
  balance: number
  equity: number
  initialBalance: number
  pnl: number
  pnlPct: number
  tradingDays: number
  winningDays: number

  winRate: number
  avgWin: number
  avgLoss: number
  tradeCount: number
  profitFactor: number

  profitTarget: number
  maxDrawdown: number
  drawdownBuffer: number
  drawdownFloor: number
  accumulatedProfit: number
  computedMaxPayout: number
  maxPayoutGross: number
  maxPayoutNet: number
  traderSharePct: number
  eligible: boolean
  progress: V4ProgressRow[]

  snapshots: V4Snapshot[]

  drawdownType: 'trailing' | 'eod'
  fundedContracts: number

  dataAsOf?: string | null
  balanceDataAsOf?: string | null
  drawdownFloorDataAsOf?: string | null
  drawdownFloorSource?: 'provider' | 'calculated' | null

  statsDegraded?: boolean

  pnlUnknown?: boolean
}

function fmtMoney(n: number, opts: { sign?: boolean } = {}): string {
  const sign = opts.sign && n > 0 ? '+' : ''
  const neg = n < 0 ? '-' : ''
  return `${neg}${sign}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`
}

const DEEPCHARTS_PLATFORM_URL = BRAND.tradingPortal
const TRADESEA_PLATFORM_URL = 'https://tradesea.ai/'

export const WEALTHCHARTS_PLATFORM_URL =
  process.env.NEXT_PUBLIC_WEALTHCHARTS_PLATFORM_URL || 'https://app.wealthcharts.com/login'

export function platformUrlForAccount(account: Pick<V4Account, 'provider'>): string {
  switch (account.provider) {
    case 'wealthcharts':
      return WEALTHCHARTS_PLATFORM_URL
    case 'tradesea':
      return TRADESEA_PLATFORM_URL
    default:
      return DEEPCHARTS_PLATFORM_URL
  }
}

export function buildV4Cockpit(account: V4Account): V4Cockpit {
  const local = {
    id: account.id,
    volumetricaAccountId: account.volId,
    accountType: account.accountType,
    accountSize: account.accountSize,
    status: account.status,
    createdAt: account.createdAt,
    splitBasisAt: account.createdAt,
  }

  const profile = buildDemoProfile(account.volId, {
    accountSize: account.accountSize,
    accountType: account.accountType,
  })
  const snapshots = buildDemoSnapshots(account.volId, {
    accountSize: account.accountSize,
    accountType: account.accountType,
  })
  const elig = buildDemoEligibility(local)
  const rules = getAccountRules(account.accountSize, account.style)

  const drawdownType = account.styleLabel === 'Diesel' ? 'trailing' : rules.drawdownType

  const wins = profile.trades.filter((t) => t.netPnl > 0)
  const losses = profile.trades.filter((t) => t.netPnl < 0)
  const avgWin = wins.length ? wins.reduce((s, t) => s + t.netPnl, 0) / wins.length : 0
  const avgLoss = losses.length ? losses.reduce((s, t) => s + t.netPnl, 0) / losses.length : 0
  const grossWin = wins.reduce((s, t) => s + t.netPnl, 0)
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0))
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0

  const traderSharePct = accountTraderSharePct(account.createdAt)
  const maxPayoutGross = accountMaxPayoutGross(account.accountSize)
  const maxPayoutNet = accountMaxPayoutNet(account.accountSize, account.createdAt)

  const profitTarget = rules.profitTarget
  const accumulatedProfit = elig.accumulatedProfit

  const progress: V4ProgressRow[] = [
    {
      name: 'Trading days',
      current: profile.tradingDays,
      target: PAYOUT_RULES.MIN_TRADING_DAYS,
      text: `${profile.tradingDays} / ${PAYOUT_RULES.MIN_TRADING_DAYS} days`,
      done: profile.tradingDays >= PAYOUT_RULES.MIN_TRADING_DAYS,
      pct: Math.min(100, (profile.tradingDays / PAYOUT_RULES.MIN_TRADING_DAYS) * 100),
    },
    {
      name: `Winning days (>= ${fmtMoney(PAYOUT_RULES.MIN_WINNING_DAY_PNL)})`,
      current: profile.winningDays,
      target: PAYOUT_RULES.MIN_WINNING_DAYS,
      text: `${profile.winningDays} / ${PAYOUT_RULES.MIN_WINNING_DAYS} days`,
      done: profile.winningDays >= PAYOUT_RULES.MIN_WINNING_DAYS,
      pct: Math.min(100, (profile.winningDays / PAYOUT_RULES.MIN_WINNING_DAYS) * 100),
    },
    {
      name: account.accountType === 'funded' ? 'Profit milestone' : 'Profit target',
      current: Math.max(0, accumulatedProfit),
      target: profitTarget,
      text: `${fmtMoney(Math.max(0, accumulatedProfit))} / ${fmtMoney(profitTarget)}`,
      done: accumulatedProfit >= profitTarget,
      pct: Math.min(100, (Math.max(0, accumulatedProfit) / profitTarget) * 100),
    },
    {
      name: 'Drawdown buffer',
      current: profile.trailingDrawdownBuffer,
      target: profile.trailingDrawdownMax,
      text: `${fmtMoney(profile.trailingDrawdownBuffer)} above floor`,
      done: true,
      pct: Math.min(100, (profile.trailingDrawdownBuffer / profile.trailingDrawdownMax) * 100),
    },
  ]

  return {
    account,
    balance: profile.balance,
    equity: profile.equity,
    initialBalance: profile.initialBalance,
    pnl: profile.pnl,
    pnlPct: (profile.pnl / profile.initialBalance) * 100,
    tradingDays: profile.tradingDays,
    winningDays: profile.winningDays,
    winRate: profile.winRate,
    avgWin,
    avgLoss,
    tradeCount: profile.trades.length,
    profitFactor,
    profitTarget,
    maxDrawdown: profile.trailingDrawdownMax,
    drawdownBuffer: profile.trailingDrawdownBuffer,
    drawdownFloor: profile.trailingDrawdownFloor,
    accumulatedProfit,
    computedMaxPayout: elig.computedMaxPayout,
    maxPayoutGross,
    maxPayoutNet,
    traderSharePct,
    eligible: elig.eligible,
    progress,
    snapshots,
    drawdownType,
    fundedContracts: rules.fundedContracts,
  }
}

function toLocal(account: V4Account) {
  return {
    id: account.id,
    volumetricaAccountId: account.volId,
    accountType: account.accountType,
    accountSize: account.accountSize,
    status: account.status,
    createdAt: account.createdAt,
    splitBasisAt: account.createdAt,
  }
}

export function currentMonth(): string {
  const d = new Date()
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function v4Calendar(account: V4Account, month: string): DemoCalendar {
  return buildDemoCalendar(toLocal(account), month)
}

export interface V4TradeRow {
  id: string
  symbol: string
  side: string
  quantity: number
  netPnl: number
  closedAt: string
  durationSeconds: number

  boostCredit?: {
    creditUsd: number
    sessionVariant: 'ny' | 'asia' | 'london'

    status: string
  }
}

export function v4Trades(account: V4Account, limit = 40): V4TradeRow[] {
  return buildDemoTrades(toLocal(account), limit).map((t) => ({
    id: t.id,
    symbol: t.symbol,
    side: t.side,
    quantity: t.quantity,
    netPnl: t.netPnl,
    closedAt: t.closedAt,
    durationSeconds: t.durationSeconds,
  }))
}

export function v4DayTrades(account: V4Account, date: string): V4TradeRow[] {
  if (account.uiStatus === 'breached') return []
  return buildDemoDayTrades(account.volId, date, account.accountSize).map((t) => ({
    id: t.id,
    symbol: t.symbol,
    side: t.side,
    quantity: t.quantity,
    netPnl: t.netPnl,
    closedAt: t.closedAt,
    durationSeconds: t.durationSeconds,
  }))
}

export interface V4Stats {
  tradingDays: number
  winningDays: number
  losingDays: number
  totalPnl: number
  biggestWinDay: number
  biggestLossDay: number
  averageDailyPnl: number
  dayWinRate: number
  maxDrawdown: number
  highWaterMark: number

  tradeCount: number
  tradeWins: number
  tradeLosses: number
  tradeWinRate: number
  avgWin: number
  avgLoss: number
  profitFactor: number
  bestTrade: number
  worstTrade: number
}

export function v4Stats(account: V4Account): V4Stats {
  const local = toLocal(account)
  const s = buildDemoStatistics(local)
  const profile = buildDemoProfile(account.volId, {
    accountSize: account.accountSize,
    accountType: account.accountType,
  })
  const wins = profile.trades.filter((t) => t.netPnl > 0)
  const losses = profile.trades.filter((t) => t.netPnl < 0)
  const avgWin = wins.length ? wins.reduce((a, t) => a + t.netPnl, 0) / wins.length : 0
  const avgLoss = losses.length ? losses.reduce((a, t) => a + t.netPnl, 0) / losses.length : 0
  const grossWin = wins.reduce((a, t) => a + t.netPnl, 0)
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.netPnl, 0))
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0
  const pnls = profile.trades.map((t) => t.netPnl)
  return {
    tradingDays: s.tradingDays,
    winningDays: s.winningDays,
    losingDays: s.losingDays,
    totalPnl: s.totalPnl,
    biggestWinDay: s.biggestWinDay,
    biggestLossDay: s.biggestLossDay,
    averageDailyPnl: s.averageDailyPnl,
    dayWinRate: s.winRate,
    maxDrawdown: s.maxDrawdown,
    highWaterMark: s.highWaterMark,
    tradeCount: profile.trades.length,
    tradeWins: wins.length,
    tradeLosses: losses.length,
    tradeWinRate: profile.winRate,
    avgWin,
    avgLoss,
    profitFactor,
    bestTrade: pnls.length ? Math.max(...pnls) : 0,
    worstTrade: pnls.length ? Math.min(...pnls) : 0,
  }
}

export interface V4RuleCheckConsistency {
  inScope: boolean
  inForce: boolean
  limitPct: number
  measurable: boolean
  topDayPct: number
  topDayNetProfit: number
  topDayDate: string | null
  totalNetProfit: number
  breach: boolean
}

export interface V4RuleCheckConcentration {
  inScope: boolean
  top1LimitPct: number
  top2LimitPct: number
  measurable: boolean
  top1Pct: number
  top2Pct: number
  grossWinnings: number
  breach: boolean
  indeterminate: boolean
  waived: boolean
}

export interface V4RuleCheckMae {

  inScope: boolean

  denyPct: number

  drawdownLimit: number

  measurable: boolean
  maxMaePctDd: number
  positionsOverDenyLine: number
  positionsChecked: number
  positionsMissingMae: number

  dataComplete: boolean
  breach: boolean
}

export interface V4RuleCheck {
  accountId: string
  provider: string
  cycleStartIso: string | null
  computedAtIso: string
  positionsAnalyzed: number
  dataAvailable: boolean

  complete: boolean
  truncated: boolean
  consistency: V4RuleCheckConsistency
  concentration: V4RuleCheckConcentration

  mae?: V4RuleCheckMae
}

export function v4RuleCheck(account: V4Account): V4RuleCheck {
  const profile = buildDemoProfile(account.volId, {
    accountSize: account.accountSize,
    accountType: account.accountType,
  })
  const trades = profile.trades

  const inScope = account.accountType === 'funded' && account.style === 'street'
  const rules = getAccountRules(account.accountSize, account.style)
  const limitPct = rules.fundedConsistencyPct ?? 30

  const byDay = new Map<string, number>()
  for (const t of trades) {
    const day = String(t.closedAt ?? '').slice(0, 10)
    if (!day) continue
    byDay.set(day, (byDay.get(day) ?? 0) + t.netPnl)
  }
  let totalNetProfit = 0
  let topDayNetProfit = 0
  let topDayDate: string | null = null
  for (const [day, net] of Array.from(byDay.entries())) {
    totalNetProfit += net
    if (net > topDayNetProfit) {
      topDayNetProfit = net
      topDayDate = day
    }
  }
  const consistencyMeasurable = inScope && totalNetProfit > 0 && topDayNetProfit > 0
  const topDayPct = consistencyMeasurable
    ? Math.min(100, Math.round((topDayNetProfit / totalNetProfit) * 1000) / 10)
    : 0

  const winners = trades.map((t) => t.netPnl).filter((n) => n > 0).sort((a, b) => b - a)
  const grossWinnings = winners.reduce((a, n) => a + n, 0)
  const top1Pct = grossWinnings > 0
    ? Math.min(100, Math.round(((winners[0] ?? 0) / grossWinnings) * 1000) / 10)
    : 0
  const top2Pct = grossWinnings > 0
    ? Math.min(100, Math.round((((winners[0] ?? 0) + (winners[1] ?? 0)) / grossWinnings) * 1000) / 10)
    : 0

  const drawdownLimit = rules.maxDrawdown
  const maeDeny = maeDenyPct(account.style, undefined, account.splitBasisAt ?? account.createdAt)
  const maePcts = trades
    .map((t) => t.maxAdverseExcursion)
    .filter((m): m is number => typeof m === 'number' && Number.isFinite(m))
    .map((m) => (Math.abs(m) / drawdownLimit) * 100)
  const maeMissing = trades.length - maePcts.length
  const maxMaePctDd = maePcts.length ? Math.round(Math.max(...maePcts) * 10) / 10 : 0
  const maeOverLine = maePcts.filter((p) => p >= maeDeny).length

  return {
    accountId: account.id,
    provider: account.provider ?? 'volumetrica',
    cycleStartIso: account.createdAt ?? null,
    computedAtIso: new Date().toISOString(),
    positionsAnalyzed: trades.length,
    dataAvailable: true,
    complete: true,
    truncated: false,
    consistency: {
      inScope,
      inForce: inScope,
      limitPct,
      measurable: consistencyMeasurable,
      topDayPct,
      topDayNetProfit: Math.round(topDayNetProfit * 100) / 100,
      topDayDate,
      totalNetProfit: Math.round(totalNetProfit * 100) / 100,
      breach: consistencyMeasurable && topDayPct > limitPct,
    },
    concentration: {
      inScope: true,
      top1LimitPct: 75,
      top2LimitPct: 90,
      measurable: grossWinnings > 0,
      top1Pct,
      top2Pct,
      grossWinnings: Math.round(grossWinnings * 100) / 100,
      breach: winners.length >= 3 && (top1Pct >= 75 || top2Pct >= 90),
      indeterminate: winners.length < 3 && (top1Pct >= 75 || top2Pct >= 90),
      waived: false,
    },
    mae: {
      inScope: true,
      denyPct: maeDeny,
      drawdownLimit,
      measurable: maePcts.length > 0,
      maxMaePctDd,
      positionsOverDenyLine: maeOverLine,
      positionsChecked: maePcts.length,
      positionsMissingMae: maeMissing,
      dataComplete: maeMissing === 0,

      breach: maeOverLine >= 1,
    },
  }
}

export type { DemoCalendar }
export { fmtMoney }

export interface V4RuleRow {
  label: string
  value: string

  good?: boolean
}

export interface V4RulesSummary {
  styleLabel: 'Gas' | 'Electric' | 'Diesel'
  drawdownLabel: 'Trailing (intraday)' | 'End-of-day'

  eval: V4RuleRow[]

  funded: V4RuleRow[]
}

export function v4AccountRules(
  account: V4Account,
  opts?: { maeDenyPct?: number | null },
): V4RulesSummary {
  const r = getAccountRules(account.accountSize, account.style)

  const drawdownLabel =
    r.drawdownType === 'trailing' || account.styleLabel === 'Diesel' ? 'Trailing (intraday)' : 'End-of-day'

  const evalRule = r
  const evalDrawdownLabel = drawdownLabel

  const tierBasis = account.splitBasisAt ?? account.createdAt
  const sharePct = Math.round(accountTraderSharePct(tierBasis) * 100)
  const splitLabel = `${sharePct}/${100 - sharePct}`
  const grossCap = accountMaxPayoutGross(account.accountSize, tierBasis)

  const requestPct = Math.round(PROFIT_REQUEST_RULE.PCT * 100)

  const dailyLossLabel = r.dailyLossLimit == null ? 'None' : fmtMoney(r.dailyLossLimit)

  const evalRows: V4RuleRow[] = [
    { label: 'Profit target', value: fmtMoney(r.profitTarget) },
    { label: 'Max drawdown', value: fmtMoney(r.maxDrawdown) },
    { label: 'Drawdown type', value: evalDrawdownLabel },
    { label: 'Daily loss limit', value: dailyLossLabel, good: r.dailyLossLimit == null },
    {
      label: 'Consistency rule',
      value: evalRule.evalConsistencyPct == null ? 'None' : `${evalRule.evalConsistencyPct}%`,
      good: evalRule.evalConsistencyPct == null,
    },
    { label: 'Contract limit', value: formatContractLimit(r.evalContracts) },
    { label: 'Min trading days', value: 'None', good: true },
    { label: 'Min winning day', value: fmtMoney(r.minWinningDayPnl) },
    { label: 'Overnight & weekend holds', value: 'Not allowed', good: false },
    {

      label: 'Inactivity',
      value: `Trade every ${PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_EVAL} days or forfeit`,
    },
  ]

  const maeLimitValue = typeof opts?.maeDenyPct === 'number' && Number.isFinite(opts.maeDenyPct)
    ? `${opts.maeDenyPct}% of your drawdown on one trade`
    : 'See your account agreement'

  const fundedRows: V4RuleRow[] = [
    { label: 'Profit milestone', value: fmtMoney(r.profitTarget) },
    { label: 'Max drawdown', value: fmtMoney(r.maxDrawdown) },
    { label: 'Drawdown type', value: drawdownLabel },
    { label: 'Daily loss limit', value: dailyLossLabel, good: r.dailyLossLimit == null },
    {
      label: 'Consistency rule',
      value: r.fundedConsistencyPct == null ? 'None' : `${r.fundedConsistencyPct}%`,
      good: r.fundedConsistencyPct == null,
    },
    { label: 'Contract limit', value: formatContractLimit(r.fundedContracts) },
    { label: 'Payout split', value: splitLabel, good: true },
    { label: 'Max payout per cycle', value: `${fmtMoney(grossCap)} gross` },
    { label: 'Request up to', value: `${requestPct}% of profit` },
    {
      label: 'Min payout',
      value: `${fmtMoney(PAYOUT_RULES.MIN_PAYOUT)} gross`,
    },
    {
      label: 'Trading days to first payout',
      value: `${PAYOUT_RULES.MIN_TRADING_DAYS} days`,
    },
    {
      label: 'Winning days',
      value: `${PAYOUT_RULES.MIN_WINNING_DAYS} >= ${fmtMoney(PAYOUT_RULES.MIN_WINNING_DAY_PNL)}`,
    },
    {
      label: 'Single-trade MAE limit',
      value: maeLimitValue,
    },
    {
      label: 'Inactivity',
      value: `Trade every ${PAYOUT_RULES.INACTIVITY_FORFEIT_DAYS_FUNDED} days or forfeit`,
    },
  ]

  return { styleLabel: account.styleLabel, drawdownLabel, eval: evalRows, funded: fundedRows }
}

export type V4PowerRarity = 'common' | 'rare' | 'legendary' | 'mythic'
export type V4PowerIcon = 'heat' | 'news' | 'scale' | 'frequency' | 'concentrate' | 'bot' | 'boost' | 'bonus'

export interface V4Power {

  id: string
  name: string
  effectLabel: string

  rule: string
  effect: string
  price: string

  fixedPrice?: boolean
  rarity: V4PowerRarity
  icon: V4PowerIcon

  enabled?: boolean

  usd?: number
}

export const V4_POWER_ELIGIBLE = 'Gas, Electric and Diesel funded accounts (all sizes)'

export const V4_POWERS: V4Power[] = [
  {
    id: 'heat',
    name: 'Trade Through the Heat',
    effectLabel: 'Max Adverse Excursion Waiver',
    rule: 'Excessive single-trade risk flag',
    effect:
      'A single trade can swing deep into drawdown before recovering without flagging your payout for excessive single-trade risk.',
    price: '$300',
    rarity: 'common',
    icon: 'heat',
  },
  {
    id: 'scale',
    name: 'Scale Your Conviction',
    effectLabel: 'Doubling-Down Waiver',
    rule: 'Doubling-down flag',
    effect:
      'Add to and average into positions freely. Your scaling style will not raise a doubling-down flag.',
    price: '$300',
    rarity: 'common',
    icon: 'scale',
  },
  {
    id: 'frequency',
    name: 'Trade as Often as You Want',
    effectLabel: 'Over-Trading Waiver',
    rule: 'Over-trading flag',
    effect: 'High-volume, high-frequency days stay clean, with no over-trading flag on your account.',
    price: '$300',
    rarity: 'common',
    icon: 'frequency',
  },
  {
    id: 'news',
    name: 'Trade the News',
    effectLabel: 'Scheduled-Event Waiver',
    rule: 'Scheduled-event rule',
    effect:
      'Enter and hold around scheduled releases like CPI, FOMC and NFP without tripping the scheduled-event rule.',
    price: '$400',
    rarity: 'rare',
    icon: 'news',
  },
  {
    id: 'concentrate',
    name: 'Let One Trade Carry the Day',
    effectLabel: 'Profit-Concentration Waiver',
    rule: 'Profit-concentration flag',
    effect:
      'A concentrated, profitable run will not flag your payout for putting too much profit in one trade.',
    price: '$400',
    rarity: 'rare',
    icon: 'concentrate',
  },
  {
    id: 'bot',
    name: 'Run Your Automation',
    effectLabel: 'Automation Waiver',
    rule: 'Bot-like-execution rule',
    effect: 'Use automated or algorithmic execution without tripping the bot-like-execution rule.',
    price: '$1,000',
    rarity: 'legendary',
    icon: 'bot',
  },
  {
    id: 'boost',
    name: 'Buy Back Your Drawdown',
    effectLabel: 'Balance Boost',
    rule: 'Add funds while in drawdown',
    effect:
      'While your account is in drawdown, add real funds to your balance to climb back toward your starting line.',
    price: '$10 per $100 added',
    fixedPrice: false,
    rarity: 'mythic',
    icon: 'boost',
  },
  {
    id: 'bonus',
    name: 'Earn 10% Extra',
    effectLabel: 'Profit Bonus',
    rule: 'Bonus on winning trades',
    effect:
      'While active, 10% of the profit on every winning trade is added to your balance automatically, live.',
    price: '+10% on every winning trade',
    fixedPrice: false,
    rarity: 'mythic',
    icon: 'bonus',
  },
]

export function v4PowerById(id: string): V4Power | undefined {
  return V4_POWERS.find((p) => p.id === id)
}

export function v4FundedAccounts(): V4Account[] {
  return V4_ACCOUNTS.filter((a) => a.uiStatus === 'funded')
}

export interface V4OwnedPower {

  instanceId: string

  powerId: string

  amountUsd?: number
}

export function v4NewInstanceId(powerId: string): string {
  return `${powerId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export const V4_OWNED_POWERS_SEED: V4OwnedPower[] = [
  { instanceId: 'scale-seed-1', powerId: 'scale' },
  { instanceId: 'frequency-seed-1', powerId: 'frequency' },
]

export const V4_ACTIVE_POWERS_SEED: Record<string, string[]> = {
  'demo-acct-1': ['heat', 'bonus'],
  'demo-acct-3': ['news'],
}

export interface V4AffStat {
  label: string
  value: string

  pos?: boolean
  hint?: string
}

export const V4_AFF_LINK = `${BRAND.domain}/?ref=JORDAN`

export const V4_AFF_STATS: V4AffStat[] = [
  { label: 'Clicks', value: '4,182', hint: 'Last 30 days' },
  { label: 'Signups', value: '317', hint: 'All time' },
  { label: 'Conversions', value: '128', hint: 'Funded activations' },
  { label: 'Conversion rate', value: '40.4%', hint: 'Signup to funded' },
  { label: 'Commission earned', value: '$11,940', pos: true, hint: 'Lifetime' },
  { label: 'Available to withdraw', value: '$2,310', pos: true, hint: 'Cleared balance' },
  { label: 'Pending commission', value: '$890', hint: 'Clearing' },
  { label: 'Lifetime payout', value: '$9,630', pos: true, hint: 'Paid out' },
]

export const V4_AFF_EARNINGS: V4Snapshot[] = (
  [
    ['Jul', 410], ['Aug', 560], ['Sep', 720], ['Oct', 690],
    ['Nov', 980], ['Dec', 1240], ['Jan', 1180], ['Feb', 1520],
    ['Mar', 1810], ['Apr', 1690], ['May', 2140], ['Jun', 2480],
  ] as [string, number][]
).map(([date, balance]) => ({
  date,
  balance,
  equity: balance,
  pnl: balance,
  highWaterMark: balance,
  drawdown: 0,
  tradesToday: 0,
}))
export interface V4AffCode {
  id: string
  code: string
  discountPct: number
  redemptions: number
  commission: string
  status: 'active' | 'paused'
}

export const V4_AFF_CODES: V4AffCode[] = [
  { id: 'c1', code: 'JORDAN15', discountPct: 15, redemptions: 86, commission: '$6,420', status: 'active' },
  { id: 'c2', code: 'GASUP10', discountPct: 10, redemptions: 41, commission: '$2,180', status: 'active' },
  { id: 'c3', code: 'DIESEL20', discountPct: 20, redemptions: 23, commission: '$1,940', status: 'active' },
  { id: 'c4', code: 'LAUNCH25', discountPct: 25, redemptions: 12, commission: '$1,400', status: 'paused' },
]

export interface V4SubAffiliate {
  id: string
  handle: string
  joined: string
  referrals: number
  generated: string
}

export const V4_SUB_AFFILIATES: V4SubAffiliate[] = [
  { id: 's1', handle: '@demo_trader_01', joined: 'Feb 11, 2026', referrals: 38, generated: '$2,940' },
  { id: 's2', handle: '@demo_trader_02', joined: 'Mar 02, 2026', referrals: 27, generated: '$1,810' },
  { id: 's3', handle: '@demo_trader_03', joined: 'Mar 27, 2026', referrals: 19, generated: '$1,260' },
  { id: 's4', handle: '@demo_trader_04', joined: 'Apr 14, 2026', referrals: 11, generated: '$640' },
  { id: 's5', handle: '@demo_trader_05', joined: 'May 05, 2026', referrals: 6, generated: '$310' },
]

export interface V4AffPayout {
  id: string
  date: string
  method: string
  amount: string
  status: 'paid' | 'processing'
}

export const V4_AFF_PAYOUTS: V4AffPayout[] = [
  { id: 'p1', date: 'Jun 01, 2026', method: 'Bank transfer', amount: '$1,840', status: 'paid' },
  { id: 'p2', date: 'May 01, 2026', method: 'Bank transfer', amount: '$1,520', status: 'paid' },
  { id: 'p3', date: 'Apr 01, 2026', method: 'Crypto (USDC)', amount: '$1,180', status: 'paid' },
  { id: 'p4', date: 'Mar 01, 2026', method: 'Bank transfer', amount: '$960', status: 'paid' },
]

export interface V4GiveawayRequest {
  id: string
  type: 'Gas' | 'Electric' | 'Diesel'
  size: string
  quantity: number
  needed: string
  reason: string
  status: 'Pending' | 'Approved' | 'Fulfilled'
}

export const V4_GIVEAWAY_SEED: V4GiveawayRequest[] = [
  {
    id: 'g-seed-1',
    type: 'Gas',
    size: '50K',
    quantity: 3,
    needed: 'Jun 30, 2026',
    reason: 'End-of-month giveaway for my Discord community (1.2K members).',
    status: 'Approved',
  },
]

export { GIVEAWAY_END_ISO as V4_GIVEAWAY_DEADLINE } from '@/config/giveaway'

export interface V4GiveawayEligibility {
  hasActiveAccount: boolean
  inDiscord: boolean
}

export const V4_GIVEAWAY_ELIGIBILITY: V4GiveawayEligibility = {
  hasActiveAccount: true,
  inDiscord: false,
}

export const V4_GIVEAWAY_STEPS: { n: number; title: string; body: string }[] = [
  {
    n: 1,
    title: `Join the ${BRAND.name} Discord`,
    body: `Join the community so the ${BRAND.name} judges can reach you if your entry wins.`,
  },
  {
    n: 2,
    title: `Post and tag ${BRAND.name}`,
    body: `Post creative content that promotes ${BRAND.name} and tag ${BRAND.name} on TikTok, Instagram Reels, or X.`,
  },
  {
    n: 3,
    title: 'Submit your entry',
    body: 'Paste the public link in the entry form below to submit. Enter as many times as you like; every entry is judged on merit.',
  },
]

export const V4_GIVEAWAY_CRITERIA: { label: string; note: string }[] = [
  { label: 'Creativity', note: 'Originality of concept and execution' },
  { label: 'Effort', note: 'Production quality and clear effort' },
  { label: 'Reach', note: 'Public reach and response' },
]

export interface V4GiveawayEntry {
  id: string
  handle: string
  initials: string
  platform: 'TikTok' | 'Instagram' | 'X'
  caption: string
  videoUrl: string
  score: number
  votes: number
  featured: boolean
  status: 'Approved' | 'Pending'
}

export const V4_GIVEAWAY_MY_ENTRIES: V4GiveawayEntry[] = [
  {
    id: 'my-1',
    handle: '@demo_trader_06',
    initials: 'JD',
    platform: 'Instagram',
    caption: `Why a ${BRAND.name} trader deserves the prize. #ad`,
    videoUrl: 'https://example.com/demo',
    score: 0,
    votes: 12,
    featured: false,
    status: 'Approved',
  },
]

export const V4_GIVEAWAY_FEATURED: V4GiveawayEntry[] = [
  {
    id: 'feat-1',
    handle: '@demo_trader_07',
    initials: 'MK',
    platform: 'TikTok',
    caption: 'A cinematic 60-second pitch shot in one take. #ad',
    videoUrl: 'https://example.com/demo',
    score: 94,
    votes: 318,
    featured: true,
    status: 'Approved',
  },
  {
    id: 'feat-2',
    handle: '@demo_trader_08',
    initials: 'SR',
    platform: 'Instagram',
    caption: 'Stop-motion build of a trading desk, then the reveal. #ad',
    videoUrl: 'https://example.com/demo',
    score: 91,
    votes: 271,
    featured: true,
    status: 'Approved',
  },
]

export const V4_GIVEAWAY_COMMUNITY: V4GiveawayEntry[] = [
  {
    id: 'com-1',
    handle: '@demo_trader_09',
    initials: 'DF',
    platform: 'TikTok',
    caption: `My morning routine, ${BRAND.name} edition. #ad`,
    videoUrl: 'https://example.com/demo',
    score: 78,
    votes: 142,
    featured: false,
    status: 'Approved',
  },
  {
    id: 'com-2',
    handle: '@demo_trader_10',
    initials: 'PA',
    platform: 'Instagram',
    caption: 'A skit on the discipline it takes to stay funded. #ad',
    videoUrl: 'https://example.com/demo',
    score: 72,
    votes: 98,
    featured: false,
    status: 'Approved',
  },
  {
    id: 'com-3',
    handle: '@demo_trader_11',
    initials: 'KW',
    platform: 'TikTok',
    caption: 'Why this watch would mean the world to me. #ad',
    videoUrl: 'https://example.com/demo',
    score: 69,
    votes: 76,
    featured: false,
    status: 'Approved',
  },
]

export const V4_GIVEAWAY_ANNOUNCEMENTS: { id: string; date: string; title: string; body: string }[] = [
  {
    id: 'ann-1',
    date: 'Jul 18, 2026',
    title: 'Featured picks refreshed',
    body: `The ${BRAND.name} judges added two new featured applications. Keep submitting - every public entry is reviewed on merit.`,
  },
  {
    id: 'ann-2',
    date: 'Jul 02, 2026',
    title: 'The contest is open',
    body: `Post your video application on TikTok, Instagram Reels, or X, then submit the link here. Winners are chosen by the ${BRAND.name} judges, announced live in the ${BRAND.name} Discord.`,
  },
]

export const V4_LIFETIME_PAYOUT = 5500
export const V4_LIFETIME_TRADER_NAME = 'Jordan Doe'
export const V4_LIFETIME_TRADER_HANDLE = '@demo_trader_12'

export { COMMISSION_CREDIT_MIN_AGE_DAYS }

export const V4_AFF_CREDIT = {
  available: 1800,
  pending: 640,
}

export interface V4MarketAccount {

  productKey: keyof typeof PRODUCTS
  styleLabel: 'Gas' | 'Electric' | 'Diesel'

  sizeLabel: string

  accountSize: number

  priceUsd: number

  note: string
}

const MARKET_PRODUCT_KEYS: { key: keyof typeof PRODUCTS; styleLabel: V4MarketAccount['styleLabel']; sizeLabel: string; note: string }[] = [
  { key: 'STANDARD_25K', styleLabel: 'Gas', sizeLabel: '25K', note: 'No activation fee, auto-funded on pass' },
  { key: 'STANDARD_50K', styleLabel: 'Gas', sizeLabel: '50K', note: 'No activation fee, auto-funded on pass' },
  { key: 'STANDARD_100K', styleLabel: 'Gas', sizeLabel: '100K', note: 'No activation fee, auto-funded on pass' },
  { key: 'STANDARD_150K', styleLabel: 'Gas', sizeLabel: '150K', note: 'No activation fee, auto-funded on pass' },
  { key: 'STREET_25K', styleLabel: 'Electric', sizeLabel: '25K', note: 'EOD drawdown, Electric funded ruleset' },
  { key: 'STREET_50K', styleLabel: 'Electric', sizeLabel: '50K', note: 'EOD drawdown, Electric funded ruleset' },
  { key: 'STREET_100K', styleLabel: 'Electric', sizeLabel: '100K', note: 'EOD drawdown, Electric funded ruleset' },
  { key: 'STREET_150K', styleLabel: 'Electric', sizeLabel: '150K', note: 'EOD drawdown, Electric funded ruleset' },
  { key: 'INSTANT_FUNDED_25K', styleLabel: 'Diesel', sizeLabel: '25K', note: 'Skip the eval, funded immediately' },
  { key: 'INSTANT_FUNDED_50K', styleLabel: 'Diesel', sizeLabel: '50K', note: 'Skip the eval, funded immediately' },
  { key: 'INSTANT_FUNDED_100K', styleLabel: 'Diesel', sizeLabel: '100K', note: 'Skip the eval, funded immediately' },
  { key: 'INSTANT_FUNDED_150K', styleLabel: 'Diesel', sizeLabel: '150K', note: 'Skip the eval, funded immediately' },
]

export const V4_MARKET_ACCOUNTS: V4MarketAccount[] = MARKET_PRODUCT_KEYS.map((m) => {
  const p = PRODUCTS[m.key]
  return {
    productKey: m.key,
    styleLabel: m.styleLabel,
    sizeLabel: m.sizeLabel,
    accountSize: p.accountSize,
    priceUsd: Math.round(p.priceMonthly / 100),
    note: m.note,
  }
})

export function v4PowerPriceUsd(p: V4Power): number | null {
  if (p.fixedPrice === false) return null
  const n = Number(String(p.price).replace(/[^0-9.]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

export interface V4MarketPowerUp {

  id: string
  name: string
  effectLabel: string
  effect: string

  rule: string

  priceUsd: number
  icon: V4PowerIcon
  rarity: V4PowerRarity
}

export const V4_MARKET_POWERUPS: V4MarketPowerUp[] = V4_POWERS.flatMap((p) => {
  const priceUsd = v4PowerPriceUsd(p)
  if (priceUsd == null) return []
  return [
    {
      id: p.id,
      name: p.name,
      effectLabel: p.effectLabel,
      effect: p.effect,
      rule: p.rule,
      priceUsd,
      icon: p.icon,
      rarity: p.rarity,
    },
  ]
})

export function v4ParseRatePerDollar(price: string): number | null {

  const m = String(price).match(/\$\s*([0-9.,]+)\s*per\s*\$\s*([0-9.,]+)/i)
  if (!m) return null
  const cost = Number(m[1].replace(/,/g, ''))
  const per = Number(m[2].replace(/,/g, ''))
  if (!Number.isFinite(cost) || !Number.isFinite(per) || per <= 0) return null
  return cost / per
}

export interface V4BalanceBoost {
  id: string
  name: string
  effectLabel: string
  effect: string
  rule: string
  icon: V4PowerIcon
  rarity: V4PowerRarity

  rateLabel: string

  ratePerDollar: number

  stepUsd: number
}

export const V4_BALANCE_BOOST: V4BalanceBoost | null = (() => {
  const p = v4PowerById('boost')
  if (!p) return null
  const ratePerDollar = v4ParseRatePerDollar(p.price)
  if (ratePerDollar == null) return null
  return {
    id: p.id,
    name: p.name,
    effectLabel: p.effectLabel,
    effect: p.effect,
    rule: p.rule,
    icon: p.icon,
    rarity: p.rarity,
    rateLabel: p.price,
    ratePerDollar,
    stepUsd: 100,
  }
})()

export function v4BalanceBoostCost(amountToAdd: number, ratePerDollar: number): number {
  return Math.round(amountToAdd * ratePerDollar)
}
