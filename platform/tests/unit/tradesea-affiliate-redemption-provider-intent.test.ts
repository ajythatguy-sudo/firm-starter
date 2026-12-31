import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
  getAffiliatePayoutByCreditToken: vi.fn(),
  consumeAffiliateCommissionForCredit: vi.fn(),
  claimCommissionCreditToken: vi.fn(),
  failCommissionCreditClaim: vi.fn(),
  finalizeCommissionCreditGrant: vi.fn(),
  getAffiliateLifetimePaidAndPending: vi.fn(),
  tryStampAffiliateTaxEmailCooldown: vi.fn(),
  setAccountGrantAudit: vi.fn(),
  provisionAccountForUser: vi.fn(),
  provisionWealthchartsAccount: vi.fn(),
  getOneTimePrice: vi.fn(),
  walletDiscountedPrice: vi.fn(),
  flagAffiliateSelfDealing: vi.fn(),
  sendAffiliateTaxFormRequestEmail: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady: mocks.ensureSchema,
  getUserById: mocks.getUserById,
  getAffiliatePayoutByCreditToken: mocks.getAffiliatePayoutByCreditToken,
  consumeAffiliateCommissionForCredit: mocks.consumeAffiliateCommissionForCredit,
  claimCommissionCreditToken: mocks.claimCommissionCreditToken,
  failCommissionCreditClaim: mocks.failCommissionCreditClaim,
  finalizeCommissionCreditGrant: mocks.finalizeCommissionCreditGrant,
  getAffiliateLifetimePaidAndPending: mocks.getAffiliateLifetimePaidAndPending,
  tryStampAffiliateTaxEmailCooldown: mocks.tryStampAffiliateTaxEmailCooldown,
  setAccountGrantAudit: mocks.setAccountGrantAudit,
}))

vi.mock('@/lib/grant-account', () => ({
  provisionAccountForUser: mocks.provisionAccountForUser,
  GrantAccountError: class GrantAccountError extends Error {},
}))

vi.mock('@/lib/wealthcharts/grant', () => ({
  provisionWealthchartsAccount: mocks.provisionWealthchartsAccount,
  WealthChartsGrantError: class WealthChartsGrantError extends Error {},
}))

vi.mock('@/lib/crypto-payments', () => ({
  getOneTimePrice: mocks.getOneTimePrice,
}))

vi.mock('@/lib/promo', () => ({
  walletDiscountedPrice: mocks.walletDiscountedPrice,
}))

vi.mock('@/lib/affiliate-fraud', () => ({
  flagAffiliateSelfDealing: mocks.flagAffiliateSelfDealing,
}))

vi.mock('@/lib/affiliate-auto-payout-core', () => ({
  AFFILIATE_TAX_FORM_THRESHOLD_CENTS: 200_000,
}))

vi.mock('@/lib/email', () => ({
  sendAffiliateTaxFormRequestEmail: mocks.sendAffiliateTaxFormRequestEmail,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED: {
    error: 'TradeSea is coming soon. Join the waitlist and we will let you know when purchasing opens.',
    code: 'tradesea_customer_purchase_disabled',
  },
}))

import { POST } from '@/app/api/affiliate/redeem-account/route'

const USER_ID = 'affiliate-provider-intent-user'
const PROVIDER_OMITTED = Symbol('provider-omitted')

function request(provider: unknown | typeof PROVIDER_OMITTED): NextRequest {
  const body: Record<string, unknown> = {
    accountSize: '50k',
    billingStyle: 'standard',
    accountStyle: 'track',
    idempotencyToken: 'affiliate-provider-intent-token',
  }
  if (provider !== PROVIDER_OMITTED) body.provider = provider

  return new NextRequest('https://pilot.test/api/affiliate/redeem-account', {
    method: 'POST',
    headers: {
      cookie: 'token=valid-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

function expectNoRedemptionSideEffects(): void {
  expect(mocks.claimCommissionCreditToken).not.toHaveBeenCalled()
  expect(mocks.consumeAffiliateCommissionForCredit).not.toHaveBeenCalled()
  expect(mocks.provisionAccountForUser).not.toHaveBeenCalled()
  expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
  expect(mocks.finalizeCommissionCreditGrant).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-07-31T19:00:00.000Z'))
  for (const mock of Object.values(mocks)) mock.mockReset()

  mocks.getTradeseaReleaseDecision.mockReturnValue({
    allowed: false,
    capability: 'new_eval_purchase',
    ceiling: 'coming_soon',
    reason: 'checked_in_posture',
  })
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.sqlQuery.mockResolvedValue({
    rows: [
      { indexname: 'uq_affiliate_credit_inflight' },
      { indexname: 'uq_affiliate_payouts_credit_idem' },
    ],
  })
  mocks.verifyToken.mockReturnValue({ userId: USER_ID })
  mocks.getUserById.mockResolvedValue({
    id: USER_ID,
    email: 'affiliate-provider-intent@example.com',
    name: 'Provider',
    surname: 'Intent',
    isAffiliate: true,
    purchaseBlocked: false,
    caseFrozenAt: null,
    taxFormOnFile: true,
  })
  mocks.getOneTimePrice.mockReturnValue(100)
  mocks.walletDiscountedPrice.mockReturnValue(100)
  mocks.getAffiliatePayoutByCreditToken.mockResolvedValue(null)
  mocks.flagAffiliateSelfDealing.mockResolvedValue({
    flagged: false,
    summary: '',
  })
  mocks.getAffiliateLifetimePaidAndPending.mockResolvedValue(0)
  mocks.claimCommissionCreditToken.mockResolvedValue({
    claimed: true,
    blocked: false,
    payout: { id: 'affiliate-credit-payout-1' },
  })
  mocks.consumeAffiliateCommissionForCredit.mockResolvedValue({
    settledCents: 10_000,
  })
  mocks.provisionAccountForUser.mockResolvedValue({
    account: { id: 'vol-account-1' },
    emailSent: true,
  })
  mocks.provisionWealthchartsAccount.mockResolvedValue({
    account: { id: 'wealthcharts-account-1' },
    emailSent: true,
  })
  mocks.finalizeCommissionCreditGrant.mockResolvedValue(undefined)
  mocks.setAccountGrantAudit.mockResolvedValue(undefined)
})

afterAll(() => {
  vi.useRealTimers()
})

describe('affiliate redemption provider intent', () => {
  it.each([
    'tradesea',
    'TradeSea AI',
    'app.tradesea.ai',
    'rithmic',
    'Rithmic Paper Trading',
    'TradeSea powered by Rithmic',
  ])('blocks explicit TradeSea/Rithmic alias %s before redemption work', async provider => {
    const response = await POST(request(provider))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error: 'TradeSea is coming soon. Join the waitlist and we will let you know when purchasing opens.',
      code: 'tradesea_customer_purchase_disabled',
    })
    expect(mocks.getTradeseaReleaseDecision)
      .toHaveBeenCalledWith('new_eval_purchase')
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expectNoRedemptionSideEffects()
  })

  it('stays fail-closed if a future or misconfigured release decision says allowed', async () => {
    mocks.getTradeseaReleaseDecision.mockReturnValue({
      allowed: true,
      capability: 'new_eval_purchase',
      ceiling: 'customer',
      reason: 'allowed_customer_release',
    })

    const response = await POST(request('rithmic'))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_customer_purchase_disabled',
    })
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expectNoRedemptionSideEffects()
  })

  it.each([
    'not-a-provider',
    'dxfeed',
    '',
    42,
  ])('rejects explicit unknown provider %j instead of defaulting to Volumetrica', async provider => {
    const response = await POST(request(provider))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Invalid account provider.',
      code: 'account_provider_invalid',
    })
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expectNoRedemptionSideEffects()
  })

  it.each([
    ['an omitted provider', PROVIDER_OMITTED],
    ['Volumetrica', 'volumetrica'],
    ['DeepCharts alias', 'DeepCharts'],
    ['DeepChart alias', 'deep-chart'],
  ])('preserves Volumetrica behavior for %s', async (_label, provider) => {
    const response = await POST(request(provider))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      accountId: 'vol-account-1',
      provider: 'volumetrica',
    })
    expect(mocks.provisionAccountForUser).toHaveBeenCalledTimes(1)
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
    expect(mocks.consumeAffiliateCommissionForCredit)
      .toHaveBeenCalledWith(USER_ID, 10_000, 'affiliate-credit-payout-1')
  })

  it.each([
    'wealthcharts',
    'Wealth Charts',
    'wealth-chart',
  ])('preserves WealthCharts behavior for alias %s', async provider => {
    const response = await POST(request(provider))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      accountId: 'wealthcharts-account-1',
      provider: 'wealthcharts',
    })
    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledTimes(1)
    expect(mocks.provisionAccountForUser).not.toHaveBeenCalled()
    expect(mocks.consumeAffiliateCommissionForCredit)
      .toHaveBeenCalledWith(USER_ID, 10_000, 'affiliate-credit-payout-1')
  })
})
