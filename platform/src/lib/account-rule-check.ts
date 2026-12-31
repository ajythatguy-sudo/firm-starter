import type { Account } from '@/lib/db'
import {
  getCycleAnchorIso,
  getCycleTradesStrict,
  getTradeseaFillsInWindow,
  getWealthchartsFillsInWindow,
} from '@/lib/db'
import {
  FILL_WINDOW_READER_LIMIT,
  WC_FILL_WINDOW_READER_LIMIT,
} from '@/lib/cross-account-positions'
import { ensureFreshTrades } from '@/lib/trade-freshness'
import {
  analyzeConsistency,
  analyzeExcessiveSingleTradeRisk,
  analyzeProfitConcentration,
  collapseSplitFills,
  CONSISTENCY_PCT,
  PROFIT_CONCENTRATION_TOP1_PCT,
  PROFIT_CONCENTRATION_TOP2_PCT,
  type TradeLike,
} from '@/lib/payout-conduct-checks'
import {
  classifyAccountGeneration,
  getAccountRules,
  maeDenyPct as resolveMaeDenyPct,
  type AccountStyle,
} from '@/lib/accountRules'
import { normalizeTradeseaFillsWithCoverage } from '@/lib/tradesea-trade-normalize'
import { normalizeWealthchartsExactConductWithCoverage } from '@/lib/wealthcharts-trade-normalize'
import { scanWealthchartsProviderTradeIntervals } from '@/lib/wealthcharts-trade-history-scanner'
import { getPowerup, isPowerupHeld } from '@/lib/powerups'

const MAX_ROWS = 2000

const FILL_PAIRING_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000

export interface ConsistencyStanding {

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

export interface ConcentrationStanding {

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

export interface MaeStanding {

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

export interface AccountRuleCheck {
  accountId: string
  provider: string

  cycleStartIso: string | null
  computedAtIso: string

  positionsAnalyzed: number

  dataAvailable: boolean

  complete: boolean

  truncated: boolean
  consistency: ConsistencyStanding
  concentration: ConcentrationStanding

  mae: MaeStanding
}

function toTradeLike(row: any): TradeLike {
  return {
    tradeId: row.tradeId ?? row.id ?? null,
    providerPositionId: row.providerPositionId ?? null,
    symbol: row.symbol ?? null,
    side: row.side ?? null,
    quantity: row.quantity ?? null,
    entryPrice: row.entryPrice ?? null,
    exitPrice: row.exitPrice ?? null,

    grossPnl: row.grossPnl ?? row.pnl ?? null,
    netPnl: row.netPnl ?? null,
    commission: row.commission ?? null,
    openedAt: row.openedAt ?? null,
    closedAt: row.closedAt ?? null,
    durationSeconds: row.durationSeconds ?? null,
    maxAdverseExcursion: row.maxAdverseExcursion ?? null,
    maxFavorableExcursion: row.maxFavorableExcursion ?? null,
    isCloseTrade: row.isCloseTrade ?? null,
  }
}

interface TradeLoad {
  trades: TradeLike[]

  complete: boolean

  truncated: boolean
}

async function loadCycleTrades(
  account: Account,
  cycleStartIso: string | null,
  endIso: string,
): Promise<TradeLoad | null> {
  const provider = (account.provider ?? 'volumetrica').toLowerCase()
  const startMs = cycleStartIso ? Date.parse(cycleStartIso) : NaN
  const windowStartIso = Number.isFinite(startMs)
    ? new Date(startMs).toISOString()
    : new Date(Date.parse(endIso) - 90 * 24 * 60 * 60 * 1000).toISOString()

  try {
    if (provider === 'tradesea') {
      if (!account.externalAccountId) return null
      const fills = await getTradeseaFillsInWindow(
        account.externalAccountId,
        windowStartIso,
        endIso,
      )

      const normalized = normalizeTradeseaFillsWithCoverage(fills)
      return {
        trades: normalized.trades.map(toTradeLike),

        truncated: fills.length >= FILL_WINDOW_READER_LIMIT,
        complete: fills.length < FILL_WINDOW_READER_LIMIT && normalized.coverage.complete,
      }
    }

    if (provider === 'wealthcharts') {
      if (!account.externalAccountId) return null

      const lookbackIso = Number.isFinite(startMs)
        ? new Date(startMs - FILL_PAIRING_LOOKBACK_MS).toISOString()
        : windowStartIso
      const fills = await getWealthchartsFillsInWindow(
        account.externalAccountId,
        lookbackIso,
        endIso,
      )

      const lifecycleScan = scanWealthchartsProviderTradeIntervals(account.id, fills)
      const normalized = normalizeWealthchartsExactConductWithCoverage({
        fills,
        lifecycleScan,
        cycleStartIso: cycleStartIso ?? lookbackIso,
        cycleEndIso: endIso,
      })

      return {
        trades: normalized.trades.map(toTradeLike),
        truncated: fills.length >= WC_FILL_WINDOW_READER_LIMIT,
        complete:
          fills.length < WC_FILL_WINDOW_READER_LIMIT
          && normalized.coverage.complete
          && lifecycleScan.complete,
      }
    }

    await ensureFreshTrades(account).catch(() => null)

    const rows = await getCycleTradesStrict(
      account.id,
      account.volumetricaAccountId,
      MAX_ROWS,
      cycleStartIso,
    )

    return {
      trades: rows.map(toTradeLike),
      truncated: rows.length >= MAX_ROWS,
      complete: rows.length < MAX_ROWS,
    }
  } catch (error) {
    console.error(
      `[AccountRuleCheck] trade load failed account=${account.id} provider=${provider}:`,
      error,
    )
    return null
  }
}

export async function computeAccountRuleCheck(account: Account): Promise<AccountRuleCheck> {
  const computedAtIso = new Date().toISOString()
  const provider = (account.provider ?? 'volumetrica').toLowerCase()

  const isFunded = account.accountType === 'funded'
  const isStreet = account.accountStyle === 'street'
  const inScope = isFunded && isStreet

  const effectiveIso = account.streetRulesEffectiveAt ?? account.createdAt ?? null

  const maeStyle: AccountStyle = isStreet ? 'street' : 'track'
  const maeGeneration = classifyAccountGeneration(account)
  const maeLinePct = resolveMaeDenyPct(maeStyle, maeGeneration, account.createdAt ?? null)
  const drawdownLimit = getAccountRules(Number(account.accountSize) || 0, maeStyle).maxDrawdown

  const waiverEntry = account.powerups?.profit_concentration
  const waived =
    !!getPowerup('profit_concentration')?.ruleKey &&
    isPowerupHeld('profit_concentration', waiverEntry)

  const empty = (dataAvailable: boolean, cycleStartIso: string | null): AccountRuleCheck => ({
    accountId: account.id,
    provider,
    cycleStartIso,
    computedAtIso,
    positionsAnalyzed: 0,
    dataAvailable,

    complete: false,
    truncated: false,
    consistency: {
      inScope,
      inForce: false,
      limitPct: CONSISTENCY_PCT,
      measurable: false,
      topDayPct: 0,
      topDayNetProfit: 0,
      topDayDate: null,
      totalNetProfit: 0,
      breach: false,
    },
    concentration: {
      inScope: true,
      top1LimitPct: PROFIT_CONCENTRATION_TOP1_PCT,
      top2LimitPct: PROFIT_CONCENTRATION_TOP2_PCT,
      measurable: false,
      top1Pct: 0,
      top2Pct: 0,
      grossWinnings: 0,
      breach: false,
      indeterminate: false,
      waived,
    },
    mae: {
      inScope: true,
      denyPct: maeLinePct,
      drawdownLimit,
      measurable: false,
      maxMaePctDd: 0,
      positionsOverDenyLine: 0,
      positionsChecked: 0,
      positionsMissingMae: 0,

      dataComplete: false,
      breach: false,
    },
  })

  const cycleStartIso = await getCycleAnchorIso(account).catch(() => null)
  const load = await loadCycleTrades(account, cycleStartIso, computedAtIso)
  if (load === null) return empty(false, cycleStartIso)

  const positions = collapseSplitFills(load.trades)

  const consistency = analyzeConsistency(positions, inScope, effectiveIso)
  const concentration = analyzeProfitConcentration(positions)
  const risk = analyzeExcessiveSingleTradeRisk(positions, drawdownLimit, maeLinePct)

  const grossWinnings = positions.reduce(
    (sum, p) => (p.netPnl > 0 ? sum + p.netPnl : sum),
    0,
  )

  const atOrOverCeiling =
    concentration.top1Pct >= PROFIT_CONCENTRATION_TOP1_PCT ||
    concentration.top2Pct >= PROFIT_CONCENTRATION_TOP2_PCT

  return {
    accountId: account.id,
    provider,
    cycleStartIso,
    computedAtIso,
    positionsAnalyzed: positions.length,
    dataAvailable: true,
    complete: load.complete,
    truncated: load.truncated,
    consistency: {
      inScope,

      inForce: consistency.applies,
      limitPct: CONSISTENCY_PCT,
      measurable: consistency.applies && consistency.totalNetProfit > 0 && consistency.topDayNetProfit > 0,
      topDayPct: consistency.topDayPct,
      topDayNetProfit: consistency.topDayNetProfit,
      topDayDate: consistency.topDayDate,
      totalNetProfit: consistency.totalNetProfit,
      breach: consistency.severity === 'deny',
    },
    concentration: {
      inScope: true,
      top1LimitPct: PROFIT_CONCENTRATION_TOP1_PCT,
      top2LimitPct: PROFIT_CONCENTRATION_TOP2_PCT,
      measurable: grossWinnings > 0,
      top1Pct: concentration.top1Pct,
      top2Pct: concentration.top2Pct,
      grossWinnings: Math.round(grossWinnings * 100) / 100,
      breach: concentration.severity === 'deny',
      indeterminate: atOrOverCeiling && concentration.severity !== 'deny',
      waived,
    },
    mae: {
      inScope: true,
      denyPct: maeLinePct,
      drawdownLimit,

      measurable: (risk.positionsChecked ?? 0) > 0,
      maxMaePctDd: risk.maxMaePctDd,

      positionsOverDenyLine: risk.over50.length,
      positionsChecked: risk.positionsChecked ?? 0,
      positionsMissingMae: risk.positionsMissingMae ?? 0,
      dataComplete: risk.dataComplete !== false,
      breach: risk.severity === 'deny' || risk.severity === 'terminate',
    },
  }
}
