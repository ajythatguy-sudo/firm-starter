import type { AccountProvider } from './types'

export const volumetricaProvider: AccountProvider = {
  async getAccountStats() {
    throw new Error(
      'volumetricaProvider.getAccountStats is not used; Vol stats live inline in /api/accounts/stats. Use isTradesea(account) to guard the dispatch.',
    )
  },
  async getPayoutEligibility() {
    throw new Error(
      'volumetricaProvider.getPayoutEligibility is not used; Vol eligibility lives inline in /api/payouts/eligibility.',
    )
  },
}
