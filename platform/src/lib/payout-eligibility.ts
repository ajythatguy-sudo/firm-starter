import {
  getAccountsByUserId,
  getCycleAnchorIso,
  getCycleAnchorIsoBefore,
} from '@/lib/db'
import { PAYOUT_RULES } from '@/lib/accountRules'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { maybeGetTradeseaEligibility, maybeGetWealthchartsEligibility } from '@/lib/account-providers'

export interface UserPayoutEligibility {
  eligible: boolean
  reason: 'no_funded_account' | 'insufficient_days' | 'eligible'
  bestTradingDays: number
  bestWinningDays: number
  minTradingDays: number
  minWinningDays: number
  fundedAccountCount: number
}

export interface PayoutGateAccountDetail {
  accountId: string
  volAccountId: string | null
  externalAccountId: string | null

  label: string
  accountSize: number
  status: string
  provider: 'tradesea' | 'wealthcharts' | 'volumetrica'

  anchorIso: string | null

  cycleStartIso: string | null
  tradingDays: number
  winningDays: number

  tradingDaysOverride: number | null
  winningDaysOverride: number | null
  meetsFloor: boolean
}

export interface PayoutGateBreakdown extends UserPayoutEligibility {
  accounts: PayoutGateAccountDetail[]
}

export async function getUserPayoutGateBreakdown(
  userId: string,
  beforePayoutCreatedAtIso?: string,
): Promise<PayoutGateBreakdown> {
  const accounts = await getAccountsByUserId(userId)

  const requestTs = beforePayoutCreatedAtIso ? new Date(beforePayoutCreatedAtIso).getTime() : null
  const fundedAccounts = accounts.filter(a => {
    if (a.accountType !== 'funded') return false
    if (a.status === 'active' || a.status === 'passed') return true
    if (requestTs != null && a.status === 'failed' && a.failedAt) {
      const ft = new Date(a.failedAt).getTime()
      return Number.isFinite(ft) && ft > requestTs
    }
    return false
  })

  if (fundedAccounts.length === 0) {
    return {
      eligible: false,
      reason: 'no_funded_account',
      bestTradingDays: 0,
      bestWinningDays: 0,
      minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
      minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
      fundedAccountCount: 0,
      accounts: [],
    }
  }

  let bestTradingDays = 0
  let bestWinningDays = 0
  const accountDetails: PayoutGateAccountDetail[] = []

  for (const account of fundedAccounts) {

    let lastResetDate: string | null = null
    if (beforePayoutCreatedAtIso) {

      const anchor = await getCycleAnchorIsoBefore(
        { id: account.id, createdAt: account.createdAt },
        beforePayoutCreatedAtIso,
      ).catch(() => null)
      lastResetDate = anchor && anchor !== account.createdAt ? anchor : null
    } else {
      const anchor = await getCycleAnchorIso(account).catch(() => null)

      lastResetDate = anchor && anchor !== account.createdAt ? anchor : null
    }
    const cycleStartIso = lastResetDate || account.createdAt || undefined
    const cycleStartDt = cycleStartIso
      ? new Date(cycleStartIso).toISOString().split('T')[0]
      : undefined

    let tradingDays = 0
    let winningDays = 0
    let provider: 'tradesea' | 'wealthcharts' | 'volumetrica' = 'volumetrica'

    const tradesea = await maybeGetTradeseaEligibility(account, {
      cycleStartUtc: lastResetDate || undefined,
    }).catch(() => null)

    const wealthcharts = tradesea
      ? null
      : await maybeGetWealthchartsEligibility(account, {
          cycleStartUtc: lastResetDate || undefined,
        }).catch(() => null)

    if (tradesea) {
      tradingDays = tradesea.tradingDays
      winningDays = tradesea.winningDays
      provider = 'tradesea'
    } else if (wealthcharts) {
      tradingDays = wealthcharts.tradingDays
      winningDays = wealthcharts.winningDays
      provider = 'wealthcharts'
    } else if (account.volumetricaAccountId && account.volumetricaAccountId !== 'pending') {
      const dayCount = await computeCycleDayCount({
        accountId: account.id,
        volAccountId: account.volumetricaAccountId,
        cycleStartDt,
        cycleStartIso,
        winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,

        cycleEndIso: beforePayoutCreatedAtIso || undefined,
      }).catch(() => ({ tradingDays: 0, winningDays: 0 }))
      tradingDays = dayCount.tradingDays
      winningDays = dayCount.winningDays
    }

    const tradingDaysOverride =
      typeof account.tradingDaysOverride === 'number' ? account.tradingDaysOverride : null
    const winningDaysOverride =
      typeof account.winningDaysOverride === 'number' ? account.winningDaysOverride : null
    if (tradingDaysOverride !== null) {
      tradingDays = Math.max(tradingDays, tradingDaysOverride)
    }
    if (winningDaysOverride !== null) {
      winningDays = Math.max(winningDays, winningDaysOverride)
    }

    bestTradingDays = Math.max(bestTradingDays, tradingDays)
    bestWinningDays = Math.max(bestWinningDays, winningDays)

    accountDetails.push({
      accountId: account.id,
      volAccountId: account.volumetricaAccountId || null,
      externalAccountId: account.externalAccountId || null,
      label:
        account.volHeader
        || account.externalAccountId
        || account.volumetricaAccountId
        || account.id,
      accountSize: account.accountSize,
      status: account.status,
      provider,
      anchorIso: lastResetDate,
      cycleStartIso: cycleStartIso || null,
      tradingDays,
      winningDays,
      tradingDaysOverride,
      winningDaysOverride,
      meetsFloor:
        tradingDays >= PAYOUT_RULES.MIN_TRADING_DAYS
        && winningDays >= PAYOUT_RULES.MIN_WINNING_DAYS,
    })
  }

  const eligible =
    bestTradingDays >= PAYOUT_RULES.MIN_TRADING_DAYS
    && bestWinningDays >= PAYOUT_RULES.MIN_WINNING_DAYS

  return {
    eligible,
    reason: eligible ? 'eligible' : 'insufficient_days',
    bestTradingDays,
    bestWinningDays,
    minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
    minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
    fundedAccountCount: fundedAccounts.length,
    accounts: accountDetails,
  }
}

export async function getUserPayoutEligibility(
  userId: string,
  beforePayoutCreatedAtIso?: string,
): Promise<UserPayoutEligibility> {
  const { accounts: _accounts, ...eligibility } = await getUserPayoutGateBreakdown(
    userId,
    beforePayoutCreatedAtIso,
  )
  return eligibility
}
