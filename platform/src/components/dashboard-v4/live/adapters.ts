import {
  getAccountRules,
  accountTraderSharePct,
  accountMaxPayoutGross,
  accountMaxPayoutNet,
  PARKED_STATUSES,
  PAYOUT_RULES,
  PROFIT_REQUEST_RULE,
  type AccountStyle,
} from '@/lib/accountRules'
import { computeStats, type TradeRow } from '@/lib/trade-stats'
import type {
  V4Account,
  V4Cockpit,
  V4ProgressRow,
  V4Snapshot,
  V4Stats,
  V4TradeRow,
  V4Status,
  DemoCalendar,
} from '../demo'

function fmtMoney(n: number, opts: { sign?: boolean } = {}): string {
  const sign = opts.sign && n > 0 ? '+' : ''
  const neg = n < 0 ? '-' : ''
  return `${neg}${sign}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`
}

function splitBasisOf(a: { splitBasisAt?: string | null; createdAt: string }): string {
  return a.splitBasisAt || a.createdAt
}

export function styleLabelOf(accountStyle: string | null | undefined, billingStyle?: string | null): 'Gas' | 'Electric' | 'Diesel' {
  const style = (accountStyle || 'track') as AccountStyle
  if (style === 'track') return 'Gas'
  return billingStyle === 'instant' ? 'Diesel' : 'Electric'
}

const BREACHED_STATUSES = new Set(['failed', 'breached', 'cancelled', 'expired'])

const IN_FLIGHT_PARKED_STATUSES = new Set<string>([
  'provisioning',
  'pending_activation',
  'awaiting_activation',
])
const CLOSED_PARKED_STATUSES = new Set<string>(
  PARKED_STATUSES.filter((s) => !IN_FLIGHT_PARKED_STATUSES.has(s)),
)

function uiStatusOf(accountType: string, status: string, localStatus?: string | null): V4Status {
  const s = String(status || '').toLowerCase().trim()
  const local = String(localStatus || '').toLowerCase().trim()
  if (CLOSED_PARKED_STATUSES.has(s)) return 'closed'
  if (BREACHED_STATUSES.has(s)) return 'breached'
  if (CLOSED_PARKED_STATUSES.has(local)) return 'closed'
  if (IN_FLIGHT_PARKED_STATUSES.has(s) || IN_FLIGHT_PARKED_STATUSES.has(local)) return 'setup'

  if (s === 'passed' && accountType !== 'funded') return 'passed'
  return accountType === 'funded' ? 'funded' : 'eval'
}

function fundedCapOf(raw: any): V4Account['fundedCap'] {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.overCap !== 'boolean' || !Number.isFinite(Number(raw.cap))) return null
  const rank = Number(raw.rank)
  return {
    overCap: raw.overCap,
    cap: Number(raw.cap),
    rank: raw.rank == null || !Number.isFinite(rank) ? null : rank,
    cappedCount: Number.isFinite(Number(raw.cappedCount)) ? Number(raw.cappedCount) : 0,
    exempt: raw.exempt === true,
  }
}

export function realAccountToV4(acc: any): V4Account {
  const accountStyle = (acc.accountStyle || 'track') as AccountStyle
  const styleLabel = styleLabelOf(acc.accountStyle, acc.billingStyle)
  const sizeK = Math.round((acc.accountSize ?? 0) / 1000)
  const money = rosterMoney(acc)
  return {
    id: acc.id,
    volId: acc.volumetricaAccountId || acc.externalAccountId || acc.id,
    label: acc.volHeader || `${styleLabel} ${sizeK}K — ${acc.accountType === 'funded' ? 'Funded' : 'Evaluation'}`,
    accountType: acc.accountType === 'funded' ? 'funded' : 'evaluation',
    accountSize: acc.accountSize ?? 0,
    style: accountStyle,
    styleLabel,

    provider: (acc.provider as V4Account['provider']) ?? 'volumetrica',
    createdAt: acc.createdAt,

    splitBasisAt: acc.splitBasisAt ?? null,
    status: acc.status,

    localStatus: acc.localStatus ?? null,
    fundedCap: fundedCapOf(acc.fundedCap),
    uiStatus: uiStatusOf(acc.accountType, acc.status, acc.localStatus),
    balance: money.balance,
    initialBalance: money.initialBalance,
    pnl: money.pnl,

    billingStyle: (acc.billingStyle ?? undefined) as V4Account['billingStyle'],
    resetEligibleUntil: acc.resetEligibleUntil ?? null,
  }
}

export function rosterMoney(acc: any): { balance: number; initialBalance: number; pnl: number } {
  const balance = Number(acc.balance ?? acc.accountSize ?? 0)
  const initialBalance = Number(acc.initialBalance ?? acc.accountSize ?? 0)
  return { balance, initialBalance, pnl: balance - initialBalance }
}

export function mapSnapshots(snapshotResp: any): V4Snapshot[] {
  const rows: any[] = Array.isArray(snapshotResp?.snapshots) ? snapshotResp.snapshots : []
  return rows.map((s) => ({
    date: String(s.date ?? '').slice(0, 10),
    balance: Number(s.balance ?? 0),
    equity: Number(s.equity ?? s.balance ?? 0),
    pnl: Number(s.pnl ?? 0),
    highWaterMark: Number(s.highWaterMark ?? s.balance ?? 0),
    drawdown: Number(s.drawdown ?? 0),
    tradesToday: 0,
  }))
}

export function toTradeRows(tradesResp: any): TradeRow[] {
  const rows: any[] = Array.isArray(tradesResp?.trades) ? tradesResp.trades : []
  return rows.map((t) => ({
    id: String(t.id),
    symbol: t.symbol ?? null,
    side: t.side ?? null,
    quantity: t.quantity ?? null,
    entryPrice: t.entryPrice ?? null,
    exitPrice: t.exitPrice ?? null,
    pnl: t.pnl ?? null,
    commission: t.commission ?? null,
    netPnl: t.netPnl ?? t.pnl ?? null,
    openedAt: t.openedAt ?? null,
    closedAt: t.closedAt ?? t.createdAt ?? null,
    durationSeconds: t.durationSeconds ?? null,
    maxAdverseExcursion: t.maxAdverseExcursion ?? null,
    maxFavorableExcursion: t.maxFavorableExcursion ?? null,
  })) as TradeRow[]
}

function mapBoostCredit(bc: any): V4TradeRow['boostCredit'] {
  if (!bc || typeof bc !== 'object') return undefined
  const creditUsd = Number(bc.creditUsd)
  const sv = bc.sessionVariant
  if (!Number.isFinite(creditUsd) || creditUsd <= 0) return undefined
  if (sv !== 'ny' && sv !== 'asia' && sv !== 'london') return undefined
  return { creditUsd, sessionVariant: sv, status: String(bc.status ?? '') }
}

export function mapTradeRows(tradesResp: any, limit?: number): V4TradeRow[] {
  const rows: any[] = Array.isArray(tradesResp?.trades) ? tradesResp.trades : []
  const mapped = rows.map((t) => ({
    id: String(t.id),
    symbol: t.symbol ?? '—',
    side: t.side ?? '',
    quantity: t.quantity ?? 0,
    netPnl: Number(t.netPnl ?? t.pnl ?? 0),
    closedAt: t.closedAt ?? t.createdAt ?? '',

    durationSeconds: t.durationSeconds == null ? -1 : Number(t.durationSeconds),
    boostCredit: mapBoostCredit(t.boostCredit),
  }))
  return typeof limit === 'number' ? mapped.slice(0, limit) : mapped
}

export interface V4CockpitLive extends V4Cockpit {

  pnlUnknown?: boolean
}

export function buildCockpitFromReal(
  account: V4Account,
  data: { stats: any; trades: any; snapshot: any },
): V4CockpitLive {
  const stats = data.stats?.stats ?? {}
  const meta = data.stats?.meta ?? {}

  const statsDegraded = data.stats == null
  const rules = getAccountRules(account.accountSize, account.style)
  const basis = splitBasisOf(account)

  const metaDrawdownMode: 'eod' | 'trailing' | null =
    meta.drawdownMode === 'eod' || meta.drawdownMode === 'trailing' ? meta.drawdownMode : null
  const drawdownType = metaDrawdownMode ?? (account.styleLabel === 'Diesel' ? 'trailing' : rules.drawdownType)

  const balance = Number(stats.balance ?? account.accountSize)
  const equity = Number(stats.equity ?? stats.balance ?? account.accountSize)
  const initialBalance = Number(stats.initialBalance ?? account.accountSize)

  const pnlUnknown = stats.pnl === null
  const pnl = pnlUnknown ? 0 : Number(stats.pnl ?? balance - initialBalance)

  const tradingDays = Number(stats.tradingDays ?? 0)
  const winningDays = Number(stats.winningDays ?? 0)

  const tradeRows = toTradeRows(data.trades)
  const agg = computeStats(tradeRows)
  const profitFactor = agg.profitFactor == null ? 99 : agg.profitFactor

  const traderSharePct = accountTraderSharePct(basis)

  const maxPayoutGross = accountMaxPayoutGross(account.accountSize, basis)
  const maxPayoutNet = accountMaxPayoutNet(account.accountSize, basis)

  const profitTarget = rules.profitTarget
  const accumulatedProfit = pnlUnknown ? 0 : Math.max(0, pnl)

  const requestPct = PROFIT_REQUEST_RULE.PCT

  const computedMaxPayout = pnlUnknown
    ? 0
    : Math.min(maxPayoutGross, Math.floor(accumulatedProfit * requestPct))

  const drawdownFloor = Number(stats.trailingDrawdownFloor ?? initialBalance - rules.maxDrawdown)
  const drawdownBuffer = Number(stats.trailingDrawdownBuffer ?? equity - drawdownFloor)
  const maxDrawdown = Number(stats.trailingDrawdownMax ?? rules.maxDrawdown)

  const eligible =
    tradingDays >= PAYOUT_RULES.MIN_TRADING_DAYS &&
    winningDays >= PAYOUT_RULES.MIN_WINNING_DAYS &&
    computedMaxPayout >= PAYOUT_RULES.MIN_PAYOUT

  const progress: V4ProgressRow[] = [
    {
      name: 'Trading days',
      current: tradingDays,
      target: PAYOUT_RULES.MIN_TRADING_DAYS,
      text: `${tradingDays} / ${PAYOUT_RULES.MIN_TRADING_DAYS} days`,
      done: tradingDays >= PAYOUT_RULES.MIN_TRADING_DAYS,
      pct: Math.min(100, (tradingDays / PAYOUT_RULES.MIN_TRADING_DAYS) * 100),
    },
    {
      name: `Winning days (>= ${fmtMoney(PAYOUT_RULES.MIN_WINNING_DAY_PNL)})`,
      current: winningDays,
      target: PAYOUT_RULES.MIN_WINNING_DAYS,
      text: `${winningDays} / ${PAYOUT_RULES.MIN_WINNING_DAYS} days`,
      done: winningDays >= PAYOUT_RULES.MIN_WINNING_DAYS,
      pct: Math.min(100, (winningDays / PAYOUT_RULES.MIN_WINNING_DAYS) * 100),
    },
    {
      name: account.accountType === 'funded' ? 'Profit milestone' : 'Profit target',
      current: accumulatedProfit,
      target: profitTarget,

      text: pnlUnknown
        ? `Unavailable — verifying this cycle / ${fmtMoney(profitTarget)}`
        : `${fmtMoney(accumulatedProfit)} / ${fmtMoney(profitTarget)}`,
      done: !pnlUnknown && accumulatedProfit >= profitTarget,
      pct: pnlUnknown ? 0 : Math.min(100, (accumulatedProfit / profitTarget) * 100),
    },
    {
      name: 'Drawdown buffer',
      current: drawdownBuffer,
      target: maxDrawdown,
      text: `${fmtMoney(drawdownBuffer)} above floor`,
      done: true,
      pct: Math.min(100, (drawdownBuffer / maxDrawdown) * 100),
    },
  ]

  const compatibilityDataAsOf = typeof meta.dataAsOf === 'string'
    ? meta.dataAsOf
    : null
  const explicitBalanceDataAsOf = typeof meta.balanceDataAsOf === 'string'
    ? meta.balanceDataAsOf
    : null

  const balanceDataAsOf = explicitBalanceDataAsOf
    ?? (account.provider === 'wealthcharts' ? null : compatibilityDataAsOf)

  return {
    account,
    balance,
    equity,
    initialBalance,
    pnl,
    pnlUnknown,
    pnlPct: pnlUnknown || !initialBalance ? 0 : (pnl / initialBalance) * 100,
    tradingDays,
    winningDays,
    winRate: agg.winRate,
    avgWin: agg.avgWin,
    avgLoss: agg.avgLoss,
    tradeCount: agg.totalTrades,
    profitFactor,
    profitTarget,
    maxDrawdown,
    drawdownBuffer,
    drawdownFloor,
    accumulatedProfit,
    computedMaxPayout,
    maxPayoutGross,
    maxPayoutNet,
    traderSharePct,
    eligible,
    progress,
    snapshots: mapSnapshots(data.snapshot),
    drawdownType,
    fundedContracts: rules.fundedContracts,
    statsDegraded,
    dataAsOf: balanceDataAsOf,
    balanceDataAsOf,
    drawdownFloorDataAsOf: typeof meta.drawdownFloorDataAsOf === 'string'
      ? meta.drawdownFloorDataAsOf
      : null,
    drawdownFloorSource:
      meta.drawdownFloorSource === 'provider' || meta.drawdownFloorSource === 'calculated'
        ? meta.drawdownFloorSource

        : 'calculated',
  }
}

function dayAggregatesFromTrades(rows: TradeRow[], minWinningDayPnl: number) {
  const byDay = new Map<string, number>()
  for (const t of rows) {
    if (!t.closedAt) continue
    const closed = new Date(t.closedAt as any)
    if (Number.isNaN(closed.getTime())) continue

    const day = closed.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
    byDay.set(day, (byDay.get(day) ?? 0) + Number(t.netPnl ?? 0))
  }
  const totals = Array.from(byDay.values())
  if (!totals.length) {
    return {
      tradingDays: 0, winningDays: 0, losingDays: 0, totalPnl: 0,
      biggestWinDay: 0, biggestLossDay: 0, averageDailyPnl: 0, dayWinRate: 0,
    }
  }
  const winning = totals.filter((n) => n >= minWinningDayPnl).length
  const losing = totals.filter((n) => n < 0).length
  const totalPnl = totals.reduce((s, n) => s + n, 0)
  return {
    tradingDays: totals.length,
    winningDays: winning,
    losingDays: losing,
    totalPnl,
    biggestWinDay: Math.max(0, ...totals),
    biggestLossDay: Math.min(0, ...totals),
    averageDailyPnl: totalPnl / totals.length,
    dayWinRate: (winning / totals.length) * 100,
  }
}

export interface V4StatsLive extends V4Stats {

  totalPnlUnknown?: boolean
}

export function buildStatsFromReal(
  account: V4Account,
  data: { snapshot: any; trades: any; stats?: any },
): V4StatsLive {
  const st = Array.isArray(data.snapshot?.statistics) ? data.snapshot.statistics[0] ?? {} : {}
  const rows = toTradeRows(data.trades)
  const agg = computeStats(rows)
  const profitFactor = agg.profitFactor == null ? 99 : agg.profitFactor

  const server = (data.stats && typeof data.stats === 'object' ? data.stats.stats ?? data.stats : {}) ?? {}
  const day = dayAggregatesFromTrades(rows, PAYOUT_RULES.MIN_WINNING_DAY_PNL)

  const pick = (serverVal: unknown, volVal: unknown, derived: number) => {
    const s = Number(serverVal)
    if (Number.isFinite(s) && serverVal != null) return s
    const v = Number(volVal)
    if (Number.isFinite(v) && volVal != null) return v
    return derived
  }

  const serverPnlUnknown = server.pnl === null
  const totalPnl = serverPnlUnknown ? 0 : pick(server.pnl, st.totalPnl, day.totalPnl)

  return {
    tradingDays: pick(server.tradingDays, st.tradingDays, day.tradingDays),
    winningDays: pick(server.winningDays, st.winningDays, day.winningDays),
    losingDays: pick(undefined, st.losingDays, day.losingDays),
    totalPnl,
    totalPnlUnknown: serverPnlUnknown,
    biggestWinDay: pick(undefined, st.biggestWinDay, day.biggestWinDay),
    biggestLossDay: pick(undefined, st.biggestLossDay, day.biggestLossDay),
    averageDailyPnl: pick(undefined, st.averageDailyPnl, day.averageDailyPnl),
    dayWinRate: pick(undefined, st.winRate, day.dayWinRate),
    maxDrawdown: pick(undefined, st.maxDrawdown, Number(server.trailingDrawdownMax ?? 0)),
    highWaterMark: pick(undefined, st.highWaterMark, Number(server.trailingDrawdownPeak ?? 0)),
    tradeCount: agg.totalTrades,
    tradeWins: agg.winners,
    tradeLosses: agg.losers,
    tradeWinRate: agg.winRate,
    avgWin: agg.avgWin,
    avgLoss: agg.avgLoss,
    profitFactor,
    bestTrade: agg.bestTrade,
    worstTrade: agg.worstTrade,
  }
}

export function mapCalendar(monthResp: any): DemoCalendar {
  return {
    month: monthResp?.month ?? '',
    days: Array.isArray(monthResp?.days) ? monthResp.days : [],
    totals: monthResp?.totals ?? { totalPnl: 0, tradeCount: 0, tradingDays: 0, winningDays: 0 },
  } as DemoCalendar
}

export function mapDayTrades(noteResp: any): V4TradeRow[] {
  const rows: any[] = Array.isArray(noteResp?.trades) ? noteResp.trades : []
  return rows.map((t) => ({
    id: String(t.id),
    symbol: t.symbol ?? '—',
    side: t.side ?? '',
    quantity: t.quantity ?? 0,
    netPnl: Number(t.netPnl ?? t.pnl ?? 0),
    closedAt: t.closedAt ?? t.openedAt ?? '',
    durationSeconds: t.durationSeconds == null ? -1 : Number(t.durationSeconds),
    boostCredit: mapBoostCredit(t.boostCredit),
  }))
}
