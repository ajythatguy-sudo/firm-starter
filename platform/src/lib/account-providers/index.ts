import type { Account } from '@/lib/db'
import type {
  AccountProvider,
  AccountStatsResponse,
  AccountStatsOpts,
  PayoutEligibilitySummary,
} from './types'
import { volumetricaProvider } from './volumetrica'
import { tradeseaProvider } from './tradesea'
import { wealthchartsProvider } from './wealthcharts'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

function requireAccountProvider(account: Account) {
  const resolution = resolveStoredAccountProvider(account)
  if (resolution.kind === 'invalid') {
    throw new Error(
      `Account provider attribution invalid (${resolution.reason}) for ${account.id}`,
    )
  }
  return resolution.provider
}

export function isTradesea(account: Account): boolean {
  return requireAccountProvider(account) === 'tradesea'
}

export function isWealthcharts(account: Account): boolean {
  return requireAccountProvider(account) === 'wealthcharts'
}

export function getProvider(account: Account): AccountProvider {
  const provider = requireAccountProvider(account)
  if (provider === 'tradesea') return tradeseaProvider
  if (provider === 'wealthcharts') return wealthchartsProvider
  return volumetricaProvider
}

export async function maybeGetTradeseaStats(
  account: Account,
  opts?: AccountStatsOpts,
): Promise<AccountStatsResponse | null> {
  if (!isTradesea(account)) return null
  return tradeseaProvider.getAccountStats(account, opts)
}

export async function maybeGetTradeseaEligibility(
  account: Account,
  opts?: AccountStatsOpts,
): Promise<PayoutEligibilitySummary | null> {
  if (!isTradesea(account)) return null
  return tradeseaProvider.getPayoutEligibility(account, opts)
}

export async function maybeGetWealthchartsStats(
  account: Account,
  opts?: AccountStatsOpts,
): Promise<AccountStatsResponse | null> {
  if (!isWealthcharts(account)) return null
  return wealthchartsProvider.getAccountStats(account, opts)
}

export async function maybeGetWealthchartsEligibility(
  account: Account,
  opts?: AccountStatsOpts,
): Promise<PayoutEligibilitySummary | null> {
  if (!isWealthcharts(account)) return null
  return wealthchartsProvider.getPayoutEligibility(account, opts)
}

export type {
  AccountProvider,
  AccountStatsResponse,
  AccountStatsOpts,
  PayoutEligibilitySummary,
  TradeDayRow,
} from './types'

export { PAYOUT_RULES } from './types'
