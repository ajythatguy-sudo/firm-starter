import type { Account } from '@/lib/db'
import {
  getLatestWealthchartsSnapshot,
  getWealthchartsTradeDays,
} from '@/lib/db'
import { wcAccountUsesEodDrawdown } from '@/lib/wealthcharts'
import type {
  AccountProvider,
  AccountStatsResponse,
  AccountStatsOpts,
  PayoutEligibilitySummary,
  TradeDayRow,
} from './types'
import { PAYOUT_RULES, resolveCycleProfit } from './types'

function resolveCycleAnchor(opts?: AccountStatsOpts): string | undefined {
  return opts?.cycleStartUtc
}

export const wealthchartsProvider: AccountProvider = {
  async getAccountStats(account, opts) {
    const externalAccountId = account.externalAccountId || ''
    const cycleStart = resolveCycleAnchor(opts)

    const snapshot = externalAccountId
      ? await getLatestWealthchartsSnapshot(externalAccountId)
      : null

    const initialBalance = Number(account.accountSize) || 0
    const balance = snapshot?.balance ?? initialBalance
    const equity = snapshot?.equity ?? balance

    const { pnl } = resolveCycleProfit({
      balance,
      initialBalance,
      balanceUsable: snapshot?.balance != null,
      balanceObservedAtIso: snapshot?.balanceObservedAt ?? null,
      balanceProvenanceOk: snapshot?.balanceSource === 'provider',

      providerDebitsAtPayout: true,
      cycleStartBalance: opts?.cycleStartBalance ?? null,
      cycleStartBalanceValidFromIso: opts?.cycleStartBalanceValidFromIso ?? null,
    })

    const lossLimit = snapshot?.lossLimit ?? defaultMaxDrawdown(initialBalance)
    const isEod = wcAccountUsesEodDrawdown(
      account.accountStyle === 'street' ? 'street' : 'track',
      { billingStyle: account.billingStyle, createdAt: account.createdAt },
    )
    const peakBalance = Math.max(
      snapshot?.peakBalance ?? -Infinity,
      balance,
      initialBalance,
    )

    const wcThreshold = snapshot?.liquidationThreshold
    const providerFloor = snapshot?.liquidationThresholdSource === 'provider'
      && typeof wcThreshold === 'number'
      && Number.isFinite(wcThreshold)
      && wcThreshold > 0
      ? wcThreshold
      : null
    const trailingFloor = providerFloor
      ?? (isEod ? initialBalance - lossLimit : peakBalance - lossLimit)
    const trailingBuffer = equity - trailingFloor

    const days = externalAccountId
      ? await getWealthchartsTradeDays(externalAccountId, { sinceUtc: cycleStart })
      : []
    let tradingDays = days.length
    let winningDays = days.filter((d) => d.isWinningDay).length
    if (typeof account.tradingDaysOverride === 'number') {
      tradingDays = Math.max(tradingDays, account.tradingDaysOverride)
    }
    if (typeof account.winningDaysOverride === 'number') {
      winningDays = Math.max(winningDays, account.winningDaysOverride)
    }

    const lastDay = days.length > 0 ? days[days.length - 1] : null

    const todayCt = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
    const todayRow = days.find((d) => d.tradeDate === todayCt)
    const dailyPnl = todayRow ? todayRow.netPnl : 0

    const result: AccountStatsResponse = {
      account: {
        id: account.id,
        volumetricaAccountId: externalAccountId,
        accountType: account.accountType,
        accountSize: initialBalance,
        status: account.status || 'active',
        createdAt: account.createdAt ?? null,
      },
      stats: {
        balance,
        equity,
        initialBalance,
        pnl,
        status: snapshot?.wcStatus ?? undefined,
        reason: null,
        tradingDays,
        winningDays,
        dailyPL: dailyPnl,
        dailyNetPL: dailyPnl,
        cycleStartedAt: cycleStart ?? null,
        lastPayoutResetAt: null,
        trailingDrawdownFloor: trailingFloor,
        trailingDrawdownPeak: peakBalance,
        trailingDrawdownBuffer: trailingBuffer,
        trailingDrawdownMax: lossLimit,
        dailyBreakdown: lastDay
          ? {
              tradeDate: lastDay.tradeDate,
              netPnl: lastDay.netPnl,
              fillCount: lastDay.fillCount,
            }
          : null,
      },
      meta: {

        dataAsOf: snapshot?.balanceSource === 'provider'
          ? snapshot.balanceObservedAt
          : null,
        balanceDataAsOf: snapshot?.balanceSource === 'provider'
          ? snapshot.balanceObservedAt
          : null,
        statusDataAsOf: snapshot?.statusSource === 'provider'
          ? snapshot.statusObservedAt
          : null,
        drawdownFloorDataAsOf: providerFloor != null
          ? snapshot?.liquidationThresholdObservedAt ?? null
          : null,
        anyDataAsOf: snapshot?.anyObservedAt ?? null,
        drawdownFloorSource: providerFloor != null ? 'provider' : 'calculated',
        provider: 'wealthcharts',

        drawdownMode: isEod ? 'eod' : 'trailing',
      },
    }
    return result
  },

  async getPayoutEligibility(account, opts) {
    const externalAccountId = account.externalAccountId || ''
    if (!externalAccountId) {
      return { tradingDays: 0, winningDays: 0, eligible: false, days: [] }
    }
    const days: TradeDayRow[] = await getWealthchartsTradeDays(externalAccountId, {
      sinceUtc: resolveCycleAnchor(opts),
    })
    let tradingDays = days.length
    let winningDays = days.filter((d) => d.isWinningDay).length
    if (typeof account.tradingDaysOverride === 'number') {
      tradingDays = Math.max(tradingDays, account.tradingDaysOverride)
    }
    if (typeof account.winningDaysOverride === 'number') {
      winningDays = Math.max(winningDays, account.winningDaysOverride)
    }
    const eligible =
      tradingDays >= PAYOUT_RULES.REQUIRED_TRADING_DAYS &&
      winningDays >= PAYOUT_RULES.REQUIRED_WINNING_DAYS
    return { tradingDays, winningDays, eligible, days }
  },
}

function defaultMaxDrawdown(size: number): number {
  if (size >= 150_000) return 5_000
  if (size >= 100_000) return 3_500
  if (size >= 50_000) return 2_000
  return 1_000
}
