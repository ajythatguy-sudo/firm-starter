import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  assertReady: vi.fn(),
  getAffiliateAvailableBalance: vi.fn(),
  getAffiliatePaymentMethod: vi.fn(),
  getUserById: vi.fn(),
  getAffiliateLifetimePaidAndPending: vi.fn(),
  createAffiliateAutoPayout: vi.fn(),
  updateAffiliatePayout: vi.fn(),
  getAffiliatesEligibleForAutoPayout: vi.fn(),
  claimAffiliatePayoutRun: vi.fn(),
  finishAffiliatePayoutRun: vi.fn(),
  dispatch: vi.fn(),
  dispatchEnabled: vi.fn(),
  verifyCronAuth: vi.fn(),
  flagSelfDealing: vi.fn(),
  loadBotConfig: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  assertPayoutMoneyAuthoritySchemaReady: mocks.assertReady,
  getAffiliateAvailableBalance: mocks.getAffiliateAvailableBalance,
  getAffiliatePaymentMethod: mocks.getAffiliatePaymentMethod,
  getUserById: mocks.getUserById,
  getAffiliateLifetimePaidAndPending: mocks.getAffiliateLifetimePaidAndPending,
  createAffiliateAutoPayout: mocks.createAffiliateAutoPayout,
  updateAffiliatePayout: mocks.updateAffiliatePayout,
  getAffiliatesEligibleForAutoPayout: mocks.getAffiliatesEligibleForAutoPayout,
  claimAffiliatePayoutRun: mocks.claimAffiliatePayoutRun,
  finishAffiliatePayoutRun: mocks.finishAffiliatePayoutRun,
}))

vi.mock('@/lib/affiliate-payout-dispatch', () => ({
  AFFILIATE_PAYOUT_CAP_USD: 7_500,
  dispatchAffiliatePayoutToBot: mocks.dispatch,
  isAffiliatePayoutDispatchEnabled: mocks.dispatchEnabled,
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.verifyCronAuth }))
vi.mock('@/lib/affiliate-fraud', () => ({ flagAffiliateSelfDealing: mocks.flagSelfDealing }))
vi.mock('@/lib/claude-config', () => ({ loadBotConfig: mocks.loadBotConfig }))
vi.mock('@/lib/affiliate-payment-crypto', () => ({ maskTail4: vi.fn(() => '••1234') }))
vi.mock('@/lib/email', () => ({
  sendAffiliateBankingEnrollmentEmail: vi.fn(),
  sendAffiliateAutoPayoutAdminSummaryEmail: vi.fn(),
  sendAffiliateTaxFormRequestEmail: vi.fn(),
}))

import { payAffiliateNow } from '@/lib/affiliate-auto-payout-core'
import { GET as runAffiliateAutoPayouts } from '@/app/api/cron/affiliate-auto-payouts/route'

describe('affiliate provider rollout gate', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.dispatchEnabled.mockReturnValue(false)
    mocks.verifyCronAuth.mockReturnValue(true)
  })

  it('blocks Pay Now before schema work, balance reads, or payout creation', async () => {
    await expect(payAffiliateNow({
      affiliateUserId: 'affiliate-user-1',
      triggeredBy: 'admin@example.test',
    })).resolves.toMatchObject({
      ok: false,
      status: 'blocked',
      reason: expect.stringContaining('rollout'),
    })

    expect(mocks.assertReady).not.toHaveBeenCalled()
    expect(mocks.getAffiliateAvailableBalance).not.toHaveBeenCalled()
    expect(mocks.createAffiliateAutoPayout).not.toHaveBeenCalled()
    expect(mocks.dispatch).not.toHaveBeenCalled()
  })

  it('does not consume the monthly run or create a reservation while dark', async () => {
    const response = await runAffiliateAutoPayouts(
      new Request('https://example.test/api/cron/affiliate-auto-payouts?force=1') as any,
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      skipped: expect.stringContaining('rollout gate'),
    })
    expect(mocks.assertReady).not.toHaveBeenCalled()
    expect(mocks.claimAffiliatePayoutRun).not.toHaveBeenCalled()
    expect(mocks.getAffiliatesEligibleForAutoPayout).not.toHaveBeenCalled()
    expect(mocks.createAffiliateAutoPayout).not.toHaveBeenCalled()
  })
})
