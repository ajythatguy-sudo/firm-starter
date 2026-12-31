import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getAccountById: vi.fn(),
  getUserById: vi.fn(),
  getPayoutRequestsWithUsers: vi.fn(),
  updatePayoutRequest: vi.fn(),
  getPayoutRequestById: vi.fn(),
  deletePayoutRequest: vi.fn(),
  logWebhook: vi.fn(),
  ensureSchema: vi.fn(),
  userHasChargebackOrFraudFlag: vi.fn(),
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: vi.fn(),
  sendPayoutApprovedEmail: vi.fn(),
  sendPayoutPaidEmail: vi.fn(),
  sendPayoutRejectedEmail: vi.fn(),
  sendPayoutUnderReviewEmail: vi.fn(),
  recordPayoutTransition: vi.fn(),
  claimStageEmail: vi.fn(),
  issuePayoutCertForPaidPayout: vi.fn(),
  issuePayoutCertForApprovedPayout: vi.fn(),
  formatPayoutDisplayId: vi.fn(),
  rateLimit: vi.fn(),
  computeIdentityOverlaps: vi.fn(),
  isIdenfyVerified: vi.fn(),
  finalizeConfirmedFraudDenial: vi.fn(),
  isManualRejectionRailSafe: vi.fn(),
  verifyGrantPin: vi.fn(),
  ensureTradeseaPaidCycleAnchorReset: vi.fn(),
  ensureWealthchartsPaidRiskReset: vi.fn(),
  waitUntil: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  getAccountById: mocks.getAccountById,
  getUserById: mocks.getUserById,
  getPayoutRequestsWithUsers: mocks.getPayoutRequestsWithUsers,
  updatePayoutRequest: mocks.updatePayoutRequest,
  getPayoutRequestById: mocks.getPayoutRequestById,
  deletePayoutRequest: mocks.deletePayoutRequest,
  logWebhook: mocks.logWebhook,
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady: mocks.ensureSchema,
  userHasChargebackOrFraudFlag: mocks.userHasChargebackOrFraudFlag,
}))
vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: mocks.syncDiscordRoleForUser,
  isDiscordConfigured: mocks.isDiscordConfigured,
}))
vi.mock('@/lib/email', () => ({
  sendPayoutApprovedEmail: mocks.sendPayoutApprovedEmail,
  sendPayoutPaidEmail: mocks.sendPayoutPaidEmail,
  sendPayoutRejectedEmail: mocks.sendPayoutRejectedEmail,
  sendPayoutUnderReviewEmail: mocks.sendPayoutUnderReviewEmail,
}))
vi.mock('@/lib/payoutEvents', () => ({
  recordPayoutTransition: mocks.recordPayoutTransition,
  claimStageEmail: mocks.claimStageEmail,
}))
vi.mock('@/lib/issue-payout-cert', () => ({
  issuePayoutCertForPaidPayout: mocks.issuePayoutCertForPaidPayout,
  issuePayoutCertForApprovedPayout: mocks.issuePayoutCertForApprovedPayout,
  formatPayoutDisplayId: mocks.formatPayoutDisplayId,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: {} },
}))
vi.mock('@/lib/payout-identity-overlap', () => ({
  computeIdentityOverlaps: mocks.computeIdentityOverlaps,
}))
vi.mock('@/lib/kyc', () => ({
  isIdenfyVerified: mocks.isIdenfyVerified,
}))
vi.mock('@/lib/payout-ai-pipeline', () => ({
  finalizeConfirmedFraudDenial: mocks.finalizeConfirmedFraudDenial,
}))
vi.mock('@/lib/payout-fraud-disposition', () => ({
  CONFIRMED_FRAUD_CUSTOMER_MESSAGE: 'confirmed fraud',
}))
vi.mock('@/lib/payout-rail-safety', () => ({
  isManualRejectionRailSafe: mocks.isManualRejectionRailSafe,
}))
vi.mock('@/lib/grant-pin', () => ({
  verifyGrantPin: mocks.verifyGrantPin,
}))
vi.mock('@/lib/tradesea-payout-cycle-reset', () => ({
  ensureTradeseaPaidCycleAnchorReset:
    mocks.ensureTradeseaPaidCycleAnchorReset,
}))
vi.mock('@/lib/wealthcharts-payout-risk-reset', () => ({
  ensureWealthchartsPaidRiskReset:
    mocks.ensureWealthchartsPaidRiskReset,
}))
vi.mock('@vercel/functions', () => ({ waitUntil: mocks.waitUntil }))

import { PUT } from '@/app/api/admin/payouts/route'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@example.com',
  isAdmin: true,
}

const TRADESEA_ACCOUNT = {
  id: 'account-ts-1',
  userId: 'user-1',
  provider: 'tradesea',
  volumetricaAccountId: 'tradesea:red00000001',
  externalAccountId: 'red00000001',
  accountType: 'funded',
  accountSize: 50_000,
  status: 'active',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
}

const TRADESEA_PAYOUT = {
  id: 'payout-ts-1',
  oderId: '',
  userId: TRADESEA_ACCOUNT.userId,
  accountId: TRADESEA_ACCOUNT.id,
  provider: 'tradesea',
  amount: 1_000,
  status: 'pending',
  paymentMethod: 'ach',
  paymentDetails: '{}',
  tradeDataSnapshot: {
    provider: 'tradesea',
    databaseAccountId: TRADESEA_ACCOUNT.id,
  },
}

const TEST_APPROVAL_PIN = 'test-approval-pin'

function request(status: 'approved' | 'paid'): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/payouts',
    {
      method: 'PUT',
      headers: {
        cookie: 'token=valid-token',
        'content-type': 'application/json',

        'x-payout-approval-pin': TEST_APPROVAL_PIN,
      },
      body: JSON.stringify({
        payoutId: TRADESEA_PAYOUT.id,
        status,
        ...(status === 'approved'
          ? { approvalReason: 'Reviewed TradeSea payout authority' }
          : {}),
      }),
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.PAYOUT_APPROVAL_PIN = TEST_APPROVAL_PIN
  mocks.rateLimit.mockResolvedValue(null)
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockResolvedValue(ADMIN)
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.getPayoutRequestById.mockResolvedValue(TRADESEA_PAYOUT)
  mocks.getAccountById.mockResolvedValue(TRADESEA_ACCOUNT)
})

describe('TradeSea admin payout release gate', () => {
  it('blocks manual approval before status, notification, certificate, or dispatch work', async () => {
    const response = await PUT(request('approved'))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_payout_disabled',
      capability: 'internal_payout_workflow',
    })
    expect(mocks.updatePayoutRequest).not.toHaveBeenCalled()
    expect(mocks.recordPayoutTransition).not.toHaveBeenCalled()
    expect(mocks.sendPayoutApprovedEmail).not.toHaveBeenCalled()
    expect(mocks.issuePayoutCertForApprovedPayout).not.toHaveBeenCalled()
    expect(mocks.waitUntil).not.toHaveBeenCalled()
  })

  it('blocks direct paid projection before status and cycle-reset work', async () => {
    mocks.getPayoutRequestById.mockResolvedValue({
      ...TRADESEA_PAYOUT,
      status: 'approved',
    })

    const response = await PUT(request('paid'))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_payout_disabled',
      capability: 'internal_payout_dispatch',
    })
    expect(mocks.updatePayoutRequest).not.toHaveBeenCalled()
    expect(mocks.sendPayoutPaidEmail).not.toHaveBeenCalled()
    expect(mocks.issuePayoutCertForPaidPayout).not.toHaveBeenCalled()
    expect(mocks.ensureTradeseaPaidCycleAnchorReset).not.toHaveBeenCalled()
    expect(mocks.waitUntil).not.toHaveBeenCalled()
  })

  it('quarantines conflicting TradeSea attribution instead of guessing a provider', async () => {
    mocks.getPayoutRequestById.mockResolvedValue({
      ...TRADESEA_PAYOUT,
      tradeDataSnapshot: {
        ...TRADESEA_PAYOUT.tradeDataSnapshot,
        provider: 'volumetrica',
      },
    })

    const response = await PUT(request('approved'))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'payout_provider_unverified',
      gate: 'provider_signals_conflict',
    })
    expect(mocks.updatePayoutRequest).not.toHaveBeenCalled()
  })
})
