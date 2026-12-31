import type { Account } from '@/lib/db'

export interface AccountStatsResponse {
  account: {
    id: string

    volumetricaAccountId: string
    accountType: string
    accountSize: number
    status: string
    createdAt: string | Date | null
  }
  stats: {
    balance: number
    equity: number
    initialBalance: number

    pnl: number | null

    status?: number | string
    reason?: string | null
    tradingDays: number
    winningDays: number
    dailyPL: number
    dailyNetPL: number
    cycleStartedAt: string | null
    lastPayoutResetAt: string | null

    trailingDrawdownFloor: number | null
    trailingDrawdownPeak: number | null
    trailingDrawdownBuffer: number | null
    trailingDrawdownMax: number
    dailyBreakdown?: any
  }

  meta?: {

    dataAsOf?: string | null

    balanceDataAsOf?: string | null
    statusDataAsOf?: string | null
    drawdownFloorDataAsOf?: string | null

    anyDataAsOf?: string | null

    drawdownFloorSource?: 'provider' | 'calculated'

    provider?: 'volumetrica' | 'tradesea' | 'wealthcharts'

    drawdownMode?: 'eod' | 'trailing' | null
  }
}

export interface TradeDayRow {

  tradeDate: string

  fillCount: number

  netPnl: number

  isWinningDay: boolean
}

export interface PayoutEligibilitySummary {
  tradingDays: number
  winningDays: number

  eligible: boolean

  days: TradeDayRow[]
}

export interface AccountStatsOpts {

  cycleStartUtc?: string

  cycleStartBalance?: number | null

  cycleStartBalanceValidFromIso?: string | null
}

export function resolveCycleProfit(input: {

  balance: number

  initialBalance: number

  balanceUsable: boolean

  balanceObservedAtIso: string | null

  balanceProvenanceOk: boolean

  providerDebitsAtPayout: boolean
  cycleStartBalance?: number | null
  cycleStartBalanceValidFromIso?: string | null
}): { pnl: number | null; cycleStartBalance: number } {
  const raw = input.cycleStartBalance
  const startBalance =
    raw != null && Number.isFinite(Number(raw)) ? Number(raw) : input.initialBalance

  const validFromMs = input.cycleStartBalanceValidFromIso
    ? new Date(input.cycleStartBalanceValidFromIso).getTime()
    : NaN
  const observedMs = input.balanceObservedAtIso
    ? new Date(input.balanceObservedAtIso).getTime()
    : NaN

  const clampFires =
    Number.isFinite(validFromMs)
    && !(input.balanceProvenanceOk && Number.isFinite(observedMs) && observedMs >= validFromMs)

  const anchored = startBalance !== input.initialBalance || Number.isFinite(validFromMs)

  const frozenBasis = anchored && !Number.isFinite(validFromMs)
  const unprovenDebit =
    frozenBasis
    && input.providerDebitsAtPayout
    && input.balanceUsable
    && input.balance < startBalance

  if (anchored && (!input.balanceUsable || clampFires || unprovenDebit)) {
    return { pnl: null, cycleStartBalance: startBalance }
  }
  return { pnl: input.balance - startBalance, cycleStartBalance: startBalance }
}

export interface AccountProvider {

  getAccountStats(account: Account, opts?: AccountStatsOpts): Promise<AccountStatsResponse>

  getPayoutEligibility(account: Account, opts?: AccountStatsOpts): Promise<PayoutEligibilitySummary>
}

export const PAYOUT_RULES = {
  REQUIRED_TRADING_DAYS: 8,
  REQUIRED_WINNING_DAYS: 6,
  MIN_WINNING_DAY_PNL: 130,
  MAX_PAYOUT_GROSS: 2000,
} as const
