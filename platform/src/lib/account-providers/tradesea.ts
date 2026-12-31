import type { Account } from '@/lib/db'
import {
  getLatestTradeseaSnapshot,
  getTradeseaTradeDays,
} from '@/lib/db'
import type {
  AccountProvider,
  AccountStatsResponse,
  AccountStatsOpts,
  PayoutEligibilitySummary,
  TradeDayRow,
} from './types'
import { PAYOUT_RULES, resolveCycleProfit } from './types'
import { streetAccountUsesEodDrawdown } from '@/lib/accountRules'

function resolveCycleAnchor(opts?: AccountStatsOpts): string | undefined {
  return opts?.cycleStartUtc
}

export const tradeseaProvider: AccountProvider = {
  async getAccountStats(account, opts) {
    const externalAccountId = account.externalAccountId || ''
    const cycleStart = resolveCycleAnchor(opts)

    const snapshot = externalAccountId
      ? await getLatestTradeseaSnapshot(externalAccountId)
      : null

    const initialBalance = Number(account.accountSize) || 0
    const balance = snapshot?.balance ?? initialBalance
    const equity = snapshot?.equity ?? balance

    const { pnl } = resolveCycleProfit({
      balance,
      initialBalance,
      balanceUsable: snapshot?.balance != null,
      balanceObservedAtIso: snapshot?.balanceObservedAt ?? null,

      balanceProvenanceOk: true,

      providerDebitsAtPayout: false,
      cycleStartBalance: opts?.cycleStartBalance ?? null,
      cycleStartBalanceValidFromIso: opts?.cycleStartBalanceValidFromIso ?? null,
    })

    const snapshotLossLimit = snapshot?.lossLimit
    const lossLimit =
      typeof snapshotLossLimit === 'number'
      && Number.isFinite(snapshotLossLimit)
      && snapshotLossLimit > 0
        ? snapshotLossLimit
        : defaultMaxDrawdown(initialBalance)

    const isEod = streetAccountUsesEodDrawdown(
      (account.accountStyle === 'street' ? 'street' : 'track'),
      { billingStyle: account.billingStyle, createdAt: account.createdAt },
    )
    const peakBalance = Math.max(
      snapshot?.peakBalance ?? -Infinity,
      balance,
      initialBalance,
    )
    const trailingFloor = isEod
      ? initialBalance - lossLimit
      : peakBalance - lossLimit
    const trailingBuffer = equity - trailingFloor

    const days = externalAccountId
      ? await getTradeseaTradeDays(externalAccountId, { sinceUtc: cycleStart })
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
        status: snapshot?.rithmicStatus ?? undefined,
        reason: null,
        tradingDays,
        winningDays,
        dailyPL: snapshot?.dailyPnl ?? 0,
        dailyNetPL: snapshot?.dailyPnl ?? 0,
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

        dataAsOf: snapshot?.balanceObservedAt ?? null,
        balanceDataAsOf: snapshot?.balanceObservedAt ?? null,

        anyDataAsOf: snapshot?.dumpObservedAt ?? null,

        drawdownFloorSource: 'calculated',
        provider: 'tradesea',

        drawdownMode: isEod ? 'eod' : 'trailing',
      } as any,
    }
    return result
  },

  async getPayoutEligibility(account, opts) {
    const externalAccountId = account.externalAccountId || ''
    if (!externalAccountId) {
      return { tradingDays: 0, winningDays: 0, eligible: false, days: [] }
    }
    const days: TradeDayRow[] = await getTradeseaTradeDays(externalAccountId, {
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
