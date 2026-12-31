import { getPowerup } from './powerups'
import { maeDenyPct } from './accountRules'
import { sessionDateOf, chicagoParts } from './cme-sessions'
import { contractSpecFor } from './futures-contract-specs'

export type ConductSeverity = 'none' | 'warn' | 'deny' | 'terminate'

export type ConductStyle = 'track' | 'street'

export const MAE_DENY_PCT_BY_STYLE: Record<ConductStyle, number> = {
  track: 30,
  street: 50,
}

export const CONSISTENCY_PCT = 30

export interface LogicalPosition {

  positionId: string
  symbol: string | null
  side: string | null

  quantity: number

  openedAt: string | null

  closedAt: string | null

  grossPnl: number

  netPnl: number

  mae: number

  maeAvailable?: boolean

  maeSource?: 'reconstructed'

  mfe: number

  mfeAvailable?: boolean

  holdSeconds: number | null

  sourceTradeIds: Array<string | number | null>
}

export interface ExcessiveRiskAnalysis {

  maxMaePctDd: number

  over50: Array<{ positionId: string; symbol: string | null; maePctDd: number; mae: number }>

  over40: Array<{ positionId: string; symbol: string | null; maePctDd: number; mae: number }>

  over20: Array<{ positionId: string; symbol: string | null; maePctDd: number; mae: number }>

  dataComplete?: boolean
  positionsChecked?: number
  positionsMissingMae?: number
  severity: ConductSeverity
}

export interface ConsistencyAnalysis {

  applies: boolean

  topDayNetProfit: number

  topDayDate: string | null

  totalNetProfit: number

  topDayPct: number

  severity: ConductSeverity
}

export interface DoublingDownAnalysis {

  hardDoublings: number

  sizeUpsAfterLoss: number

  samples: Array<{ date: string; from: number; to: number; gapSeconds: number; symbolChange: boolean; type: 'doubling' | 'size_up' }>
  severity: ConductSeverity
}

export interface ScheduledEventAnalysis {

  instances: number
  samples: Array<{ positionId: string; symbol: string | null; entryUtc: string; holdSeconds: number; quantity: number; netPnl: number; window: string }>
  dataComplete?: boolean
  positionsMissingMae?: number
  severity: ConductSeverity
}

export interface OverTradingAnalysis {
  medianTradesPerDay: number
  maxTradesPerDay: number
  worstDay: { date: string; trades: number; netPnl: number; consecutiveLosses: number } | null
  severity: ConductSeverity
}

export interface ProfitConcentrationAnalysis {
  top1Pct: number
  top2Pct: number
  severity: ConductSeverity
}

export interface BotLikeExecutionAnalysis {

  rapidRoundTrips?: number

  instantBigWins: number

  samples: Array<{ positionId: string; symbol: string | null; holdSeconds: number; quantity: number; netPnl: number; closedAt: string | null }>
  severity: ConductSeverity
}

export interface PositionInterval {

  accountId: string
  symbol: string | null

  side: string | null
  quantity: number
  openedAt: string | null
  closedAt: string | null
}

export interface CrossAccountHedgingAnalysis {

  applies: boolean
  siblingAccountsScanned: number
  siblingPositionCount: number

  hedgeInstances: number

  sustainedHedgeInstances: number

  totalHedgedOverlapSeconds: number

  mirrorInstances: number
  samples: Array<{
    positionId: string
    symbol: string | null
    root: string
    side: string | null
    quantity: number
    openedAt: string | null
    siblingAccountId: string
    siblingSide: string | null
    siblingQuantity: number
    siblingOpenedAt: string | null
    overlapSeconds: number
    kind: 'hedge' | 'mirror'
  }>
  severity: ConductSeverity
}

export interface ConductFlags {
  excessive_single_trade_risk: ExcessiveRiskAnalysis

  consistency: ConsistencyAnalysis
  doubling_down: DoublingDownAnalysis
  scheduled_event_pre_positioning: ScheduledEventAnalysis
  over_trading: OverTradingAnalysis
  profit_concentration: ProfitConcentrationAnalysis
  bot_like_execution: BotLikeExecutionAnalysis

  cross_account_hedging: CrossAccountHedgingAnalysis

  worst_severity: ConductSeverity

  rationale: string[]

  warn_flag_count: number

  warn_flag_names: string[]

  lone_doubling_first_offense: boolean

  lone_warn_flag_type: string | null

  severe_flag_names: string[]

  consistency_review: boolean
}

export interface TradeLike {
  tradeId?: string | number | null

  providerPositionId?: string | null
  symbol?: string | null
  side?: string | null
  quantity?: number | null
  entryPrice?: number | null
  exitPrice?: number | null
  grossPnl?: number | null
  netPnl?: number | null
  commission?: number | null
  openedAt?: string | null
  closedAt?: string | null
  durationSeconds?: number | null
  maxAdverseExcursion?: number | null
  maxFavorableExcursion?: number | null

  isCloseTrade?: boolean | null
}

const SPLIT_FILL_EXIT_EPSILON_SECONDS = 3

export function collapseSplitFills(trades: TradeLike[]): LogicalPosition[] {
  if (!Array.isArray(trades) || trades.length === 0) return []
  const sorted = [...trades]
    .filter(t => t.closedAt != null)
    .sort((a, b) => {
      const ea = epochOf(a.closedAt) ?? 0
      const eb = epochOf(b.closedAt) ?? 0
      return ea - eb
    })

  const groups: TradeLike[][] = []
  for (const t of sorted) {
    const exitEp = epochOf(t.closedAt)
    if (exitEp == null) continue
    let bucket: TradeLike[] | null = null
    for (let i = groups.length - 1; i >= 0; i--) {
      const head = groups[i][groups[i].length - 1]
      const headEp = epochOf(head.closedAt) ?? 0
      if (exitEp - headEp > SPLIT_FILL_EXIT_EPSILON_SECONDS * 1000) break
      const samePrice = Math.abs(
        Number(head.exitPrice ?? NaN) - Number(t.exitPrice ?? NaN),
      ) < 0.01
      const sameSym = (head.symbol ?? '') === (t.symbol ?? '')
      const sameSide = (head.side ?? '') === (t.side ?? '')
      const headProviderPositionId = String(head.providerPositionId ?? '').trim()
      const tradeProviderPositionId = String(t.providerPositionId ?? '').trim()

      const sameProviderPosition = headProviderPositionId || tradeProviderPositionId
        ? !!headProviderPositionId
          && !!tradeProviderPositionId
          && headProviderPositionId === tradeProviderPositionId
        : true
      if (sameProviderPosition && samePrice && sameSym && sameSide) {
        bucket = groups[i]
        break
      }
    }
    if (bucket) bucket.push(t)
    else groups.push([t])
  }

  return groups.map((legs, idx) => {
    const providerPositionIds = Array.from(new Set(
      legs.map(leg => String(leg.providerPositionId ?? '').trim()).filter(Boolean),
    ))
    const providerPositionId = providerPositionIds.length === 1
      ? providerPositionIds[0]
      : null
    const totalQty = legs.reduce((s, l) => s + Math.abs(Number(l.quantity ?? 0)), 0)
    const grossPnl = legs.reduce((s, l) => s + Number(l.grossPnl ?? 0), 0)
    const netPnl = legs.reduce((s, l) => s + Number(l.netPnl ?? l.grossPnl ?? 0), 0)

    const excursionMetricLegs = legs.filter(leg => leg.isCloseTrade !== false)
    const maeValues = excursionMetricLegs
      .map(l => l.maxAdverseExcursion)
      .filter((v): v is number => v != null && Number.isFinite(Number(v)))
      .map(Number)
    const mfeValues = excursionMetricLegs
      .map(l => l.maxFavorableExcursion)
      .filter((v): v is number => v != null && Number.isFinite(Number(v)))
      .map(Number)
    const maeAvailable = maeValues.length === excursionMetricLegs.length
      && excursionMetricLegs.length > 0
    const mfeAvailable = mfeValues.length === excursionMetricLegs.length
      && excursionMetricLegs.length > 0
    const mae = maeValues.reduce(
      (worst, value) => Math.abs(value) > Math.abs(worst) ? value : worst,
      0,
    )
    const mfe = mfeValues.reduce(
      (best, value) => Math.abs(value) > Math.abs(best) ? value : best,
      0,
    )
    const entryEpochs = legs.map(l => epochOf(l.openedAt)).filter((e): e is number => e != null)
    const exitEpochs = legs.map(l => epochOf(l.closedAt)).filter((e): e is number => e != null)
    const minEntry = entryEpochs.length > 0 ? Math.min(...entryEpochs) : null
    const maxExit = exitEpochs.length > 0 ? Math.max(...exitEpochs) : null

    const dateOnlyArtifact = minEntry != null && maxExit != null
      && minEntry === maxExit
      && minEntry % 60_000 === 0
      && (() => { const p = chicagoParts(minEntry); return p.hour === 0 && p.minute === 0 })()
    const holdSeconds = (minEntry != null && maxExit != null && !dateOnlyArtifact)
      ? Math.max(0, Math.round((maxExit - minEntry) / 1000))
      : null
    return {
      positionId: providerPositionId ?? `pos_${idx}_${legs[0].tradeId ?? idx}`,
      symbol: legs[0].symbol ?? null,
      side: legs[0].side ?? null,
      quantity: totalQty,
      openedAt: minEntry ? new Date(minEntry).toISOString() : null,
      closedAt: maxExit ? new Date(maxExit).toISOString() : null,
      grossPnl: round2(grossPnl),
      netPnl: round2(netPnl),
      mae: round2(mae),
      maeAvailable,
      mfe: round2(mfe),
      mfeAvailable,
      holdSeconds,
      sourceTradeIds: legs.map(l => l.tradeId ?? null),
    }
  })
}

export function severityForBreachCount(count: number): ConductSeverity {
  if (count >= 3) return 'terminate'
  if (count >= 1) return 'deny'
  return 'none'
}

export function analyzeExcessiveSingleTradeRisk(
  positions: LogicalPosition[],
  drawdownLimit: number,

  denyPct: number = MAE_DENY_PCT_BY_STYLE.street,
): ExcessiveRiskAnalysis {
  const positionsWithMae = positions.filter(p => p.maeAvailable !== false)
  const positionsMissingMae = positions.length - positionsWithMae.length
  const empty: ExcessiveRiskAnalysis = {
    maxMaePctDd: 0,
    over50: [],
    over40: [],
    over20: [],
    dataComplete: positionsMissingMae === 0,
    positionsChecked: positionsWithMae.length,
    positionsMissingMae,
    severity: 'none',
  }
  if (!Number.isFinite(drawdownLimit) || drawdownLimit <= 0) return empty
  if (positions.length === 0) return empty

  const dline = Number.isFinite(denyPct) && denyPct > 0 ? denyPct : MAE_DENY_PCT_BY_STYLE.street
  const diag1 = Math.max(0, dline - 10)
  const diag2 = Math.max(0, dline - 30)

  let maxPct = 0
  const overDeny: ExcessiveRiskAnalysis['over50'] = []
  const overDiag1: ExcessiveRiskAnalysis['over40'] = []
  const overDiag2: ExcessiveRiskAnalysis['over20'] = []

  for (const p of positionsWithMae) {
    const pct = (Math.abs(p.mae) / drawdownLimit) * 100
    if (pct > maxPct) maxPct = pct
    const entry = { positionId: p.positionId, symbol: p.symbol, maePctDd: round1(pct), mae: p.mae }
    if (pct >= dline) overDeny.push(entry)
    else if (pct >= diag1) overDiag1.push(entry)
    else if (pct >= diag2) overDiag2.push(entry)
  }

  const severity: ConductSeverity = severityForBreachCount(overDeny.length)

  return {
    maxMaePctDd: round1(maxPct),
    over50: overDeny,
    over40: overDiag1,
    over20: overDiag2,
    dataComplete: positionsMissingMae === 0,
    positionsChecked: positionsWithMae.length,
    positionsMissingMae,
    severity,
  }
}

const DOUBLING_GAP_MAX_MINUTES = 60

export function analyzeDoublingDown(positions: LogicalPosition[]): DoublingDownAnalysis {
  let hard = 0
  let sizeUp = 0
  const samples: DoublingDownAnalysis['samples'] = []

  const byDay: Record<string, LogicalPosition[]> = {}
  for (const p of positions) {
    if (!p.closedAt) continue
    const ep = epochOf(p.closedAt)
    if (ep == null) continue
    const day = sessionDateOf(ep).sessionDate
    ;(byDay[day] = byDay[day] || []).push(p)
  }
  for (const day of Object.keys(byDay)) {
    const ordered = [...byDay[day]].sort(
      (a, b) => (epochOf(a.openedAt) ?? 0) - (epochOf(b.openedAt) ?? 0),
    )
    for (let i = 1; i < ordered.length; i++) {
      const curr = ordered[i]

      let prev: LogicalPosition | null = null
      for (let j = i - 1; j >= 0; j--) {
        if (Number(ordered[j].netPnl ?? 0) < 0) { prev = ordered[j]; break }
      }
      if (prev == null) continue

      const prevRoot = futuresRootOf(prev.symbol)
      const currRoot = futuresRootOf(curr.symbol)
      const sameRoot = prevRoot != null && currRoot != null && prevRoot === currRoot
      const sameSymbol = (prev.symbol ?? '') !== '' && (prev.symbol ?? '') === (curr.symbol ?? '')
      if (!sameRoot && !sameSymbol) continue
      const prevSpec = contractSpecFor(prev.symbol)
      const currSpec = contractSpecFor(curr.symbol)
      const notionalAware = sameRoot && prevSpec != null && currSpec != null

      if (!notionalAware && !sameSymbol) continue
      const prevSize = notionalAware ? prev.quantity * prevSpec.pointValueUsd : prev.quantity
      const currSize = notionalAware ? curr.quantity * currSpec.pointValueUsd : curr.quantity
      if (currSize <= prevSize) continue

      const prevExitEp = epochOf(prev.closedAt)
      const currEntryEp = epochOf(curr.openedAt)

      if (prevExitEp != null && currEntryEp != null && currEntryEp < prevExitEp) continue

      const gapSeconds = (prevExitEp != null && currEntryEp != null)
        ? Math.max(0, Math.round((currEntryEp - prevExitEp) / 1000))
        : Infinity

      if (gapSeconds > DOUBLING_GAP_MAX_MINUTES * 60) continue

      const isDouble = currSize >= prevSize * 2
      if (isDouble) hard++
      else sizeUp++

      if (samples.length < 10) {
        samples.push({
          date: day,
          from: prev.quantity,
          to: curr.quantity,
          gapSeconds,
          symbolChange: (prev.symbol ?? '') !== (curr.symbol ?? ''),
          type: isDouble ? 'doubling' : 'size_up',
        })
      }
    }
  }

  let severity: ConductSeverity = 'none'

  if (hard >= 5) severity = 'terminate'
  else if (hard >= 2) severity = 'warn'
  else if (hard === 1) severity = 'warn'
  else if (sizeUp >= 3) severity = 'warn'

  return { hardDoublings: hard, sizeUpsAfterLoss: sizeUp, samples, severity }
}

interface EventWindow {

  hhmm: string
  label: string
}

const SCHEDULED_EVENT_WINDOWS_UTC: EventWindow[] = [
  { hhmm: '12:30', label: 'EU/UK 12:30 UTC econ release' },
  { hhmm: '13:30', label: 'US 8:30 ET release (CPI/PPI/NFP/jobless/PCE/GDP)' },
  { hhmm: '14:00', label: 'US 9:00 ET data' },
  { hhmm: '14:15', label: 'US 9:15 ET data (Industrial Production)' },
  { hhmm: '14:30', label: 'US 9:30 ET (EIA Nat Gas, market open)' },
  { hhmm: '15:00', label: 'US 10:00 ET (ISM/Confidence/JOLTS)' },
  { hhmm: '18:00', label: 'US 1:00 ET Treasury auctions' },
  { hhmm: '18:30', label: 'FOMC rate decision (8×/year)' },
  { hhmm: '19:00', label: 'US 2:00 ET FOMC minutes / Treasury' },
  { hhmm: '20:15', label: 'US 3:15 ET FOMC minutes release' },
]

const EVENT_WINDOW_TOLERANCE_SECONDS = 5

const EVENT_MAX_HOLD_SECONDS = 5
const EVENT_MIN_FULL_CONTRACTS = 3

const MICRO_SYMBOL_FLOOR = EVENT_MIN_FULL_CONTRACTS * 10

export function analyzeScheduledEventTrades(positions: LogicalPosition[]): ScheduledEventAnalysis {
  let instances = 0
  const samples: ScheduledEventAnalysis['samples'] = []
  let positionsMissingMae = positions.filter(p => p.maeAvailable === false).length

  for (const p of positions) {
    if (!p.openedAt) continue
    const entryEp = epochOf(p.openedAt)
    if (entryEp == null) continue

    const matchedWindow = matchEventWindow(entryEp)
    if (!matchedWindow) continue

    if (p.maeAvailable === false) continue

    if (p.holdSeconds == null || p.holdSeconds >= EVENT_MAX_HOLD_SECONDS) continue

    const sym = (p.symbol ?? '').toUpperCase()
    const isMicro = sym.startsWith('M') && sym.length > 1 && sym !== 'MES'

      || sym.startsWith('M')
    const sizeThreshold = isMicro ? MICRO_SYMBOL_FLOOR : EVENT_MIN_FULL_CONTRACTS
    if (p.quantity < sizeThreshold) continue

    if (p.maeSource === 'reconstructed') {
      positionsMissingMae++
      continue
    }

    if (Math.abs(p.mae) > 10) continue

    instances++
    if (samples.length < 10) {
      samples.push({
        positionId: p.positionId,
        symbol: p.symbol,
        entryUtc: p.openedAt,
        holdSeconds: p.holdSeconds,
        quantity: p.quantity,
        netPnl: p.netPnl,
        window: matchedWindow.label,
      })
    }
  }

  let severity: ConductSeverity = 'none'
  if (instances >= 4) severity = 'terminate'
  else if (instances >= 1) severity = 'warn'

  return {
    instances,
    samples,
    dataComplete: positionsMissingMae === 0,
    positionsMissingMae,
    severity,
  }
}

function matchEventWindow(entryEpochMs: number): EventWindow | null {
  const d = new Date(entryEpochMs)
  const hhmm = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
  const entrySec = d.getUTCSeconds()
  for (const w of SCHEDULED_EVENT_WINDOWS_UTC) {
    if (w.hhmm === hhmm && entrySec <= EVENT_WINDOW_TOLERANCE_SECONDS) return w

    const [h, m] = w.hhmm.split(':').map(Number)
    const windowEpochUtc = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      h,
      m,
      0,
      0,
    )
    const deltaSec = Math.abs(entryEpochMs - windowEpochUtc) / 1000
    if (deltaSec <= EVENT_WINDOW_TOLERANCE_SECONDS) return w
  }
  return null
}

export const OVER_TRADING_MULTIPLIER = 4
export const OVER_TRADING_CONSECUTIVE_LOSS_FLOOR = 4

export function analyzeOverTrading(positions: LogicalPosition[]): OverTradingAnalysis {
  if (positions.length === 0) {
    return { medianTradesPerDay: 0, maxTradesPerDay: 0, worstDay: null, severity: 'none' }
  }

  interface DayRow { date: string; positions: LogicalPosition[] }

  const byDay: Record<string, LogicalPosition[]> = {}
  for (const p of positions) {
    if (!p.closedAt) continue
    const ep = epochOf(p.closedAt)
    if (ep == null) continue
    const day = sessionDateOf(ep).sessionDate
    ;(byDay[day] = byDay[day] || []).push(p)
  }
  const days: DayRow[] = Object.entries(byDay).map(([date, ps]) => ({ date, positions: ps }))
  if (days.length === 0) {
    return { medianTradesPerDay: 0, maxTradesPerDay: 0, worstDay: null, severity: 'none' }
  }
  const counts = days.map(d => d.positions.length).sort((a, b) => a - b)
  const median = counts.length % 2 === 1
    ? counts[(counts.length - 1) / 2]
    : Math.round((counts[counts.length / 2 - 1] + counts[counts.length / 2]) / 2)
  const max = counts[counts.length - 1]

  let worst: OverTradingAnalysis['worstDay'] = null
  let severity: ConductSeverity = 'none'

  for (const d of days) {

    const others = counts.filter((_, idx, arr) => {

      const firstIdx = arr.indexOf(d.positions.length)
      return idx !== firstIdx
    })
    if (others.length === 0) continue
    const looMedian = others.length % 2 === 1
      ? others[(others.length - 1) / 2]
      : Math.round((others[others.length / 2 - 1] + others[others.length / 2]) / 2)
    if (d.positions.length <= looMedian * OVER_TRADING_MULTIPLIER) continue
    const dayNetPnl = d.positions.reduce((s, p) => s + p.netPnl, 0)
    const ordered = [...d.positions].sort(
      (a, b) => (epochOf(a.openedAt) ?? 0) - (epochOf(b.openedAt) ?? 0),
    )
    let maxConsecutiveLosses = 0
    let cur = 0
    for (const p of ordered) {
      if (p.netPnl < 0) {
        cur++
        if (cur > maxConsecutiveLosses) maxConsecutiveLosses = cur
      } else {
        cur = 0
      }
    }
    const chaotic = dayNetPnl <= 100
      || maxConsecutiveLosses >= OVER_TRADING_CONSECUTIVE_LOSS_FLOOR
    if (!chaotic) continue

    const row: NonNullable<OverTradingAnalysis['worstDay']> = {
      date: d.date,
      trades: d.positions.length,
      netPnl: round2(dayNetPnl),
      consecutiveLosses: maxConsecutiveLosses,
    }
    if (!worst || row.trades > worst.trades) worst = row

    severity = severity === 'terminate' ? 'terminate' : 'warn'
  }

  return { medianTradesPerDay: median, maxTradesPerDay: max, worstDay: worst, severity }
}

export const PROFIT_CONCENTRATION_TOP1_PCT = 75
export const PROFIT_CONCENTRATION_TOP2_PCT = 90

export function analyzeProfitConcentration(
  positions: LogicalPosition[],
): ProfitConcentrationAnalysis {

  const grossPositive = positions.reduce(
    (s, p) => (p.netPnl > 0 ? s + p.netPnl : s),
    0,
  )
  if (grossPositive <= 0) return { top1Pct: 0, top2Pct: 0, severity: 'none' }

  const sortedByNet = [...positions].sort((a, b) => b.netPnl - a.netPnl)

  const win1 = Math.max(0, sortedByNet[0]?.netPnl ?? 0)
  const win2 = win1 + Math.max(0, sortedByNet[1]?.netPnl ?? 0)

  const top1Pct = Math.min(100, round1((win1 / grossPositive) * 100))
  const top2Pct = Math.min(100, round1((win2 / grossPositive) * 100))

  let severity: ConductSeverity = 'none'

  const winnerCount = positions.filter(p => Number(p.netPnl ?? 0) > 0).length
  if (winnerCount >= 3
      && (top1Pct >= PROFIT_CONCENTRATION_TOP1_PCT || top2Pct >= PROFIT_CONCENTRATION_TOP2_PCT)) {
    severity = 'deny'
  }

  return { top1Pct, top2Pct, severity }
}

export function analyzeConsistency(
  positions: LogicalPosition[],
  applies: boolean,
  effectiveIso?: string | null,
): ConsistencyAnalysis {
  const empty: ConsistencyAnalysis = {
    applies,
    topDayNetProfit: 0,
    topDayDate: null,
    totalNetProfit: 0,
    topDayPct: 0,
    severity: 'none',
  }
  if (!applies || positions.length === 0) return empty

  const effEpoch = effectiveIso ? epochOf(effectiveIso) : null
  if (effEpoch == null) return { ...empty, applies: false }
  for (const p of positions) {
    if (!p.closedAt) continue
    const ep = epochOf(p.closedAt)
    if (ep != null && ep < effEpoch) return { ...empty, applies: false }
  }

  const byDay: Record<string, number> = {}
  for (const p of positions) {
    if (!p.closedAt) continue
    const ep = epochOf(p.closedAt)
    if (ep == null) continue
    const day = sessionDateOf(ep).sessionDate
    byDay[day] = (byDay[day] ?? 0) + Number(p.netPnl ?? 0)
  }

  let totalNetProfit = 0
  let topDayNetProfit = 0
  let topDayDate: string | null = null
  for (const [day, net] of Object.entries(byDay)) {
    totalNetProfit += net
    if (net > topDayNetProfit) {
      topDayNetProfit = net
      topDayDate = day
    }
  }
  totalNetProfit = round2(totalNetProfit)
  topDayNetProfit = round2(topDayNetProfit)

  if (totalNetProfit <= 0 || topDayNetProfit <= 0) {
    return { applies, topDayNetProfit, topDayDate, totalNetProfit, topDayPct: 0, severity: 'none' }
  }

  const topDayPct = Math.min(100, round1((topDayNetProfit / totalNetProfit) * 100))

  const severity: ConductSeverity = topDayPct > CONSISTENCY_PCT ? 'deny' : 'none'

  return { applies, topDayNetProfit, topDayDate, totalNetProfit, topDayPct, severity }
}

export const BOT_HOLD_MAX_SECONDS = 1

export const BOT_NET_PNL_FLOOR_USD = 200

export function analyzeBotLikeExecution(positions: LogicalPosition[]): BotLikeExecutionAnalysis {
  const samples: BotLikeExecutionAnalysis['samples'] = []
  let rapidRoundTrips = 0
  let count = 0
  for (const p of positions) {

    if (p.holdSeconds == null || p.holdSeconds > BOT_HOLD_MAX_SECONDS) continue
    rapidRoundTrips++
    if (p.netPnl < BOT_NET_PNL_FLOOR_USD) continue
    count++
    if (samples.length < 10) {
      samples.push({
        positionId: p.positionId,
        symbol: p.symbol,
        holdSeconds: p.holdSeconds,
        quantity: p.quantity,
        netPnl: p.netPnl,
        closedAt: p.closedAt,
      })
    }
  }

  let severity: ConductSeverity = 'none'
  if (count >= 5) severity = 'terminate'
  else if (count >= 1) severity = 'warn'
  return { rapidRoundTrips, instantBigWins: count, samples, severity }
}

export const HEDGE_MIN_OVERLAP_SECONDS = 10
export const HEDGE_SUSTAINED_OVERLAP_SECONDS = 60
export const HEDGE_TERMINATE_INSTANCES = 5
export const HEDGE_TERMINATE_TOTAL_OVERLAP_SECONDS = 30 * 60
const MIRROR_ENTRY_WINDOW_SECONDS = 30

const MICRO_TO_FULL_ROOT: Record<string, string> = {
  MES: 'ES',
  MNQ: 'NQ',
  MYM: 'YM',
  M2K: 'RTY',
  MGC: 'GC',
  MCL: 'CL',
  MBT: 'BTC',
  MET: 'ETH',
  M6E: '6E',
  M6A: '6A',
  M6B: '6B',
  MHG: 'HG',
  SIL: 'SI',
  QM: 'CL',
  QG: 'NG',
  MNG: 'NG',
  QO: 'GC',
  QI: 'SI',
}

export function futuresRootOf(symbol: string | null | undefined): string | null {
  let s = (symbol ?? '').trim().toUpperCase()
  if (!s) return null
  const prefixMatch = s.match(/^[A-Z]{1,4}\.(.+)$/)
  if (prefixMatch) s = prefixMatch[1]

  s = s.split(/[\s-]/, 1)[0]
  const dated = s.match(/^(.+?)[FGHJKMNQUVXZ]\d{1,2}$/)
  if (dated && dated[1].length >= 1) s = dated[1]
  if (!s) return null
  return MICRO_TO_FULL_ROOT[s] ?? s
}

function sideSignOf(side: string | null | undefined): number {
  const s = (side ?? '').trim().toUpperCase()
  if (s.startsWith('B') || s === 'LONG') return 1
  if (s.startsWith('S')) return -1
  return 0
}

export function analyzeCrossAccountHedging(
  positions: LogicalPosition[],
  siblings: PositionInterval[] | null | undefined,

  evalIntervalsOverride?: PositionInterval[] | null,

  siblingAccountsScanned?: number,
): CrossAccountHedgingAnalysis {
  const empty: CrossAccountHedgingAnalysis = {
    applies: false,
    siblingAccountsScanned: 0,
    siblingPositionCount: 0,
    hedgeInstances: 0,
    sustainedHedgeInstances: 0,
    totalHedgedOverlapSeconds: 0,
    mirrorInstances: 0,
    samples: [],
    severity: 'none',
  }

  if (siblings == null) return empty

  const siblingAccounts = new Set(siblings.map(s => s.accountId))
  const explicitScanned = Number(siblingAccountsScanned)
  const scannedCount = Number.isSafeInteger(explicitScanned) && explicitScanned >= 0
    ? Math.max(siblingAccounts.size, explicitScanned)
    : siblingAccounts.size
  const base: CrossAccountHedgingAnalysis = {
    ...empty,
    applies: true,
    siblingAccountsScanned: scannedCount,
    siblingPositionCount: siblings.length,
  }
  if (siblings.length === 0) return base

  const evalSide: Array<{
    positionId: string
    symbol: string | null
    side: string | null
    quantity: number
    openMs: number
    closeMs: number
  }> = []
  const sourceIntervals = evalIntervalsOverride != null
    ? evalIntervalsOverride.map((iv, i) => ({
        positionId: `interval_${i}`,
        symbol: iv.symbol,
        side: iv.side,
        quantity: iv.quantity,
        openedAt: iv.openedAt,
        closedAt: iv.closedAt,
      }))
    : positions
  for (const p of sourceIntervals) {
    const openMs = epochOf(p.openedAt)
    const closeMs = epochOf(p.closedAt)
    const quantity = Number(p.quantity)
    if (openMs == null || closeMs == null || closeMs < openMs
      || !Number.isFinite(quantity) || quantity <= 0) continue
    evalSide.push({
      positionId: (p as any).positionId ?? 'pos',
      symbol: p.symbol,
      side: p.side,
      quantity,
      openMs,
      closeMs,
    })
  }

  const siblingsByRoot: Record<string, Array<PositionInterval & { openMs: number; closeMs: number; sign: number }>> = {}
  for (const s of siblings) {
    const root = futuresRootOf(s.symbol)
    if (!root) continue
    const openMs = epochOf(s.openedAt)
    const closeMs = epochOf(s.closedAt)
    if (openMs == null || closeMs == null || closeMs < openMs) continue
    const sign = sideSignOf(s.side)
    const quantity = Number(s.quantity)
    if (sign === 0 || !Number.isFinite(quantity) || quantity <= 0) continue
    ;(siblingsByRoot[root] = siblingsByRoot[root] || []).push({ ...s, quantity, openMs, closeMs, sign })
  }

  let hedgeInstances = 0
  let sustainedHedgeInstances = 0
  let totalOverlapSec = 0
  let mirrorInstances = 0
  const samples: CrossAccountHedgingAnalysis['samples'] = []

  for (const p of evalSide) {
    const root = futuresRootOf(p.symbol)
    if (!root) continue
    const sign = sideSignOf(p.side)
    if (sign === 0) continue
    const candidates = siblingsByRoot[root]
    if (!candidates || candidates.length === 0) continue

    const holdSec = Math.max(0, Math.round((p.closeMs - p.openMs) / 1000))
    let oppositeOverlapSec = 0
    let bestOpposite: (typeof candidates)[number] | null = null
    let bestOverlap = 0
    let mirrored = false
    let mirrorPartner: (typeof candidates)[number] | null = null

    for (const s of candidates) {
      if (s.sign === -sign) {
        const overlapMs = Math.min(p.closeMs, s.closeMs) - Math.max(p.openMs, s.openMs)
        const overlapSec = overlapMs > 0 ? Math.round(overlapMs / 1000) : 0
        if (overlapSec >= HEDGE_MIN_OVERLAP_SECONDS) {
          oppositeOverlapSec += overlapSec
          if (overlapSec > bestOverlap) {
            bestOverlap = overlapSec
            bestOpposite = s
          }
        }
      } else if (s.sign === sign) {
        const entryGapSec = Math.abs(p.openMs - s.openMs) / 1000
        if (entryGapSec <= MIRROR_ENTRY_WINDOW_SECONDS) {
          mirrored = true
          if (!mirrorPartner) mirrorPartner = s
        }
      }
    }

    if (oppositeOverlapSec > 0 && bestOpposite) {
      hedgeInstances++
      const capped = Math.min(oppositeOverlapSec, holdSec || oppositeOverlapSec)
      totalOverlapSec += capped
      if (capped >= HEDGE_SUSTAINED_OVERLAP_SECONDS) sustainedHedgeInstances++
      if (samples.length < 10) {
        samples.push({
          positionId: p.positionId,
          symbol: p.symbol,
          root,
          side: p.side,
          quantity: p.quantity,
          openedAt: new Date(p.openMs).toISOString(),
          siblingAccountId: bestOpposite.accountId,
          siblingSide: bestOpposite.side,
          siblingQuantity: bestOpposite.quantity,
          siblingOpenedAt: bestOpposite.openedAt,
          overlapSeconds: bestOverlap,
          kind: 'hedge',
        })
      }
    } else if (mirrored && mirrorPartner) {
      mirrorInstances++
      if (samples.length < 10) {
        samples.push({
          positionId: p.positionId,
          symbol: p.symbol,
          root,
          side: p.side,
          quantity: p.quantity,
          openedAt: new Date(p.openMs).toISOString(),
          siblingAccountId: mirrorPartner.accountId,
          siblingSide: mirrorPartner.side,
          siblingQuantity: mirrorPartner.quantity,
          siblingOpenedAt: mirrorPartner.openedAt,
          overlapSeconds: 0,
          kind: 'mirror',
        })
      }
    }
  }

  let severity: ConductSeverity = 'none'
  if (
    hedgeInstances >= HEDGE_TERMINATE_INSTANCES
    || totalOverlapSec >= HEDGE_TERMINATE_TOTAL_OVERLAP_SECONDS
  ) {
    severity = 'terminate'
  } else if (sustainedHedgeInstances >= 1 || hedgeInstances >= 2) {
    severity = 'deny'
  } else if (hedgeInstances === 1) {
    severity = 'warn'
  }

  return {
    ...base,
    hedgeInstances,
    sustainedHedgeInstances,
    totalHedgedOverlapSeconds: totalOverlapSec,
    mirrorInstances,
    samples,
    severity,
  }
}

const SEVERITY_RANK: Record<ConductSeverity, number> = {
  none: 0, warn: 1, deny: 2, terminate: 3,
}

export function analyzeConduct(
  trades: TradeLike[],
  drawdownLimit: number,

  opts: { style?: ConductStyle; isFunded?: boolean; streetRulesEffectiveAt?: string | null; generation?: 1 | 2 | 3; billingStyle?: string; accountCreatedAt?: string | null; siblingIntervals?: PositionInterval[] | null; evalIntervalsOverride?: PositionInterval[] | null; siblingAccountsScanned?: number } = {},
): { positions: LogicalPosition[]; flags: ConductFlags } {
  const positions = collapseSplitFills(trades)

  const denyPct = maeDenyPct(opts.style, opts.generation, opts.accountCreatedAt)

  const consistencyApplies =
    opts.isFunded === true && opts.style === 'street'

  const excessive = analyzeExcessiveSingleTradeRisk(positions, drawdownLimit, denyPct)
  const consistency = analyzeConsistency(positions, consistencyApplies, opts.streetRulesEffectiveAt)
  const doubling = analyzeDoublingDown(positions)
  const scheduled = analyzeScheduledEventTrades(positions)
  const overTrading = analyzeOverTrading(positions)
  const profitConcentration = analyzeProfitConcentration(positions)
  const botLike = analyzeBotLikeExecution(positions)
  const crossAccountHedging = analyzeCrossAccountHedging(
    positions,
    opts.siblingIntervals,
    opts.evalIntervalsOverride,
    opts.siblingAccountsScanned,
  )

  const flags: ConductFlags = computeConductRollup({
    excessive_single_trade_risk: excessive,
    consistency,
    doubling_down: doubling,
    scheduled_event_pre_positioning: scheduled,
    over_trading: overTrading,
    profit_concentration: profitConcentration,
    bot_like_execution: botLike,
    cross_account_hedging: crossAccountHedging,

    worst_severity: 'none',
    rationale: [],
    warn_flag_count: 0,
    warn_flag_names: [],
    lone_doubling_first_offense: false,
    lone_warn_flag_type: null,
    severe_flag_names: [],
    consistency_review: false,
  })

  return { positions, flags }
}

export function computeConductRollup(flags: ConductFlags): ConductFlags {
  const excessive = flags.excessive_single_trade_risk
  const consistency = flags.consistency

  const consistencySeverity: ConductSeverity = consistency?.severity ?? 'none'
  const doubling = flags.doubling_down
  const scheduled = flags.scheduled_event_pre_positioning
  const overTrading = flags.over_trading
  const profitConcentration = flags.profit_concentration
  const botLike = flags.bot_like_execution

  const crossHedge = flags.cross_account_hedging
  const crossHedgeSeverity: ConductSeverity = crossHedge?.severity ?? 'none'

  const baseWorst = pickWorstSeverity([
    excessive.severity,
    consistencySeverity,
    doubling.severity,
    scheduled.severity,
    overTrading.severity,
    profitConcentration.severity,
    botLike.severity,
    crossHedgeSeverity,
  ])
  const correlatedTerminate =
    SEVERITY_RANK[doubling.severity] >= SEVERITY_RANK.warn
    && SEVERITY_RANK[excessive.severity] >= SEVERITY_RANK.deny

  const warnLevelCategories: Array<{ name: string; severity: ConductSeverity }> = [
    { name: 'excessive_single_trade_risk', severity: excessive.severity },
    { name: 'doubling_down', severity: doubling.severity },
    { name: 'scheduled_event_pre_positioning', severity: scheduled.severity },
    { name: 'over_trading', severity: overTrading.severity },
    { name: 'bot_like_execution', severity: botLike.severity },

    { name: 'cross_account_hedging', severity: crossHedgeSeverity },
  ]

  const firedNames = warnLevelCategories
    .filter(c => c.severity === 'warn')
    .map(c => c.name)

  const warnExactNames = firedNames
  const warnFlagCount = warnExactNames.length

  const combinationDeny = firedNames.length >= 2

  const loneDoublingFirstOffense =
    doubling.severity === 'warn'
    && firedNames.length === 1
    && firedNames[0] === 'doubling_down'

  const loneWarnFlagType = warnFlagCount === 1 ? warnExactNames[0] : null

  let worstSeverity: ConductSeverity = baseWorst
  if (correlatedTerminate) {
    worstSeverity = 'terminate'
  } else if (combinationDeny && SEVERITY_RANK.deny > SEVERITY_RANK[baseWorst]) {
    worstSeverity = 'deny'
  }

  const rationale: string[] = []
  if (excessive.severity !== 'none') {

    rationale.push(
      `Excessive single-trade risk: max MAE = ${excessive.maxMaePctDd}% of drawdown ` +
      `(${excessive.over50.length} at/over the per-style deny line, ${excessive.over40.length} + ${excessive.over20.length} in the two tiers below it).`,
    )
  }
  if (doubling.severity !== 'none') {
    rationale.push(
      `Doubling-down: ${doubling.hardDoublings} hard doublings, ${doubling.sizeUpsAfterLoss} other size-ups after a loss.`,
    )
  }
  if (scheduled.severity !== 'none') {
    rationale.push(
      `Scheduled-event pre-positioning: ${scheduled.instances} trade(s) at known release windows with ≤10s hold and MAE ≈ $0.`,
    )
  }
  if (overTrading.severity !== 'none' && overTrading.worstDay) {
    rationale.push(
      `Over-trading: ${overTrading.worstDay.date} = ${overTrading.worstDay.trades} trades (median day = ${overTrading.medianTradesPerDay}); ${overTrading.worstDay.consecutiveLosses} consecutive losses.`,
    )
  }
  if (profitConcentration.severity !== 'none') {
    rationale.push(
      `Profit concentration (section 2.5): top 1 trade = ${profitConcentration.top1Pct}% of gross cycle winnings; top 2 = ${profitConcentration.top2Pct}% (threshold: top 1 ≥ ${PROFIT_CONCENTRATION_TOP1_PCT}% or top 2 ≥ ${PROFIT_CONCENTRATION_TOP2_PCT}% → standalone auto-deny).`,
    )
  }
  if (botLike.severity !== 'none') {
    rationale.push(
      `Bot-like execution (section 2.6): ${botLike.instantBigWins} trade(s) with hold ≤ ${BOT_HOLD_MAX_SECONDS}s AND net P&L ≥ $${BOT_NET_PNL_FLOOR_USD} — a multi-tick instant fill that cannot be produced by hand.`,
    )
  }
  if (crossHedgeSeverity !== 'none' && crossHedge) {
    rationale.push(
      `Cross-account hedging (section 2.7): ${crossHedge.hedgeInstances} position(s) held while an OPPOSITE-side position in the same contract root was open on another of the trader's accounts ` +
      `(${crossHedge.sustainedHedgeInstances} sustained ≥ ${HEDGE_SUSTAINED_OVERLAP_SECONDS}s; total hedged overlap ${crossHedge.totalHedgedOverlapSeconds}s across ${crossHedge.siblingAccountsScanned} sibling account(s)). ` +
      `Hedging between Pilot accounts — including your own — is prohibited on every published surface.`,
    )
  }

  const consistencyDeny = consistencySeverity !== 'none'
  if (consistencyDeny && consistency) {
    rationale.push(
      `Electric 30% consistency: single largest winning day ${consistency.topDayDate ?? 'n/a'} = $${consistency.topDayNetProfit} ` +
      `(${consistency.topDayPct}% of $${consistency.totalNetProfit} cycle net profit; ceiling ${CONSISTENCY_PCT}% → standalone auto-deny).`,
    )
  }
  if (correlatedTerminate) {
    rationale.push(
      'Doubling-down + ≥30% MAE on the same cycle (section 2.2 auto-terminate correlation).',
    )
  }
  if (combinationDeny && !correlatedTerminate) {
    rationale.push(
      `Two or more conduct flags on the same cycle (${firedNames.join(', ')}); each is a contributing factor, and combined with another rule break they escalate the cycle to DENY.`,
    )
  }

  const severeFlagNames = ([
    { name: 'excessive_single_trade_risk', severity: excessive.severity },
    { name: 'doubling_down', severity: doubling.severity },
    { name: 'scheduled_event_pre_positioning', severity: scheduled.severity },
    { name: 'over_trading', severity: overTrading.severity },
    { name: 'profit_concentration', severity: profitConcentration.severity },
    { name: 'bot_like_execution', severity: botLike.severity },
    { name: 'cross_account_hedging', severity: crossHedgeSeverity },
  ] as Array<{ name: string; severity: ConductSeverity }>)
    .filter(c => SEVERITY_RANK[c.severity] >= SEVERITY_RANK.deny)
    .map(c => c.name)

  flags.worst_severity = worstSeverity
  flags.rationale = rationale
  flags.warn_flag_count = warnFlagCount
  flags.warn_flag_names = warnExactNames
  flags.lone_doubling_first_offense = loneDoublingFirstOffense
  flags.lone_warn_flag_type = loneWarnFlagType
  flags.severe_flag_names = severeFlagNames

  flags.consistency_review = false

  return flags
}

export interface PowerupBearingAccount {
  powerups?: Record<string, unknown> | null
}

export function applyPowerupExemptions(
  account: PowerupBearingAccount | null | undefined,
  flags: ConductFlags,
): ConductFlags {
  const powerupTypes = Object.keys(account?.powerups ?? {})

  const waived = new Set<string>()
  for (const type of powerupTypes) {
    const ruleKey = getPowerup(type)?.ruleKey
    if (ruleKey) waived.add(ruleKey)
  }

  if (waived.size === 0) return flags

  if (waived.has('excessive_single_trade_risk')) {
    const a = flags.excessive_single_trade_risk
    a.severity = 'none'
    a.maxMaePctDd = 0
    a.over50 = []
    a.over40 = []
    a.over20 = []
  }
  if (waived.has('doubling_down')) {
    const a = flags.doubling_down
    a.severity = 'none'
    a.hardDoublings = 0
    a.sizeUpsAfterLoss = 0
    a.samples = []

    flags.lone_doubling_first_offense = false
  }
  if (waived.has('scheduled_event_pre_positioning')) {
    const a = flags.scheduled_event_pre_positioning
    a.severity = 'none'
    a.instances = 0
    a.samples = []
  }
  if (waived.has('over_trading')) {
    const a = flags.over_trading
    a.severity = 'none'
    a.worstDay = null
  }
  if (waived.has('profit_concentration')) {
    const a = flags.profit_concentration
    a.severity = 'none'
    a.top1Pct = 0
    a.top2Pct = 0
  }
  if (waived.has('bot_like_execution')) {
    const a = flags.bot_like_execution
    a.severity = 'none'
    a.instantBigWins = 0
    a.samples = []
  }

  return computeConductRollup(flags)
}

export type ComplianceVerdict =
  | 'APPROVE'
  | 'DENY'
  | 'REVIEW'

  | 'HOLD_VERIFICATION'

export type ReviewReason = 'fraud' | 'data_unverifiable' | 'tradesea' | 'wealthcharts' | 'integrity'

export interface ConductVerdictResult {
  verdict: Exclude<ComplianceVerdict, 'HOLD_VERIFICATION'>
  reasonCode: string
  reason: string
  reviewReason?: ReviewReason
  warnings: string[]
}

export function verdictFromConduct(
  eligibilityPassed: boolean,
  flags: ConductFlags,
  integrityHold: boolean,

  reviewReasonHint?: ReviewReason,
): ConductVerdictResult {

  if (!eligibilityPassed) {
    return {
      verdict: 'DENY',
      reasonCode: 'eligibility_failed',
      reason: 'Account did not meet payout eligibility (trading/winning day floor or no funded account).',
      warnings: [],
    }
  }

  const MONOTONE_CONDUCT_FLAGS = [
    'excessive_single_trade_risk',
    'doubling_down',
    'scheduled_event_pre_positioning',
    'over_trading',
    'bot_like_execution',
    'cross_account_hedging',
  ] as const
  const hasMonotoneConductDeny = MONOTONE_CONDUCT_FLAGS.some(name => {
    const severity = (flags as Record<string, any>)?.[name]?.severity
    return severity === 'deny' || severity === 'terminate'
  })
  if (hasMonotoneConductDeny) {
    return {
      verdict: 'DENY',
      reasonCode: 'conduct_deny',
      reason: flags.rationale.length > 0
        ? flags.rationale.join(' ')
        : 'Conduct violation(s) on this payout cycle.',
      warnings: [],
    }
  }

  if (integrityHold) {
    const reviewReason: ReviewReason = reviewReasonHint ?? 'integrity'
    return {
      verdict: 'REVIEW',
      reasonCode: `review_${reviewReason}`,
      reason: reviewReasonDescription(reviewReason),
      reviewReason,
      warnings: collectWarnings(flags),
    }
  }

  switch (flags.worst_severity) {
    case 'terminate':
    case 'deny':
      return {
        verdict: 'DENY',
        reasonCode: 'conduct_deny',
        reason: flags.rationale.length > 0
          ? flags.rationale.join(' ')
          : 'Conduct violation(s) on this payout cycle.',
        warnings: [],
      }
    case 'warn':

      return {
        verdict: 'APPROVE',
        reasonCode: 'approve_with_warning',
        reason: 'Approved with a recorded conduct warning (lone warn-level flag, non-blocking).',
        warnings: collectWarnings(flags),
      }
    case 'none':
    default:
      return {
        verdict: 'APPROVE',
        reasonCode: 'approve_clean',
        reason: 'No conduct flags; payout approved.',
        warnings: [],
      }
  }
}

function reviewReasonDescription(r: ReviewReason): string {
  switch (r) {
    case 'fraud':
      return 'Fraud/integrity evidence is unresolved. Automatic verification remains pending.'
    case 'data_unverifiable':
      return 'Trade or account evidence is unresolved. Automatic evidence recovery remains pending.'
    case 'tradesea':
      return 'Legacy TradeSea review marker. Re-evaluate automatically with the current clean-ingest coverage contract.'
    case 'wealthcharts':
      return 'Legacy WealthCharts review hold. Re-evaluate with the current provider-data coverage checks.'
    case 'integrity':
    default:
      return 'Account-integrity evidence is unresolved. Automatic verification remains pending.'
  }
}

function collectWarnings(flags: ConductFlags): string[] {
  if (flags.worst_severity !== 'warn') {

    return []
  }

  const notes: string[] = []
  if (flags.warn_flag_names.length > 0) {
    notes.push(`Recorded conduct warning(s): ${flags.warn_flag_names.join(', ')}.`)
  }
  for (const r of flags.rationale) notes.push(r)
  return notes
}

export function mergeVerdicts(
  deterministic: ComplianceVerdict,
  llm: ComplianceVerdict | null,
): Exclude<ComplianceVerdict, 'HOLD_VERIFICATION'> {
  const norm = (v: ComplianceVerdict): Exclude<ComplianceVerdict, 'HOLD_VERIFICATION'> =>
    v === 'HOLD_VERIFICATION' ? 'REVIEW' : v
  const d = norm(deterministic)
  if (!llm) return d
  const l = norm(llm)
  const rank: Record<Exclude<ComplianceVerdict, 'HOLD_VERIFICATION'>, number> = {
    APPROVE: 0,
    REVIEW: 1,
    DENY: 2,
  }
  return rank[l] >= rank[d] ? l : d
}

function pickWorstSeverity(arr: ConductSeverity[]): ConductSeverity {
  let best: ConductSeverity = 'none'
  for (const s of arr) {
    if (SEVERITY_RANK[s] > SEVERITY_RANK[best]) best = s
  }
  return best
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function epochOf(t: any): number | null {
  if (t == null) return null
  if (typeof t === 'number') return t < 1e12 ? t * 1000 : t
  if (typeof t === 'string') {
    const ms = Date.parse(t)
    return Number.isFinite(ms) ? ms : null
  }
  return null
}
