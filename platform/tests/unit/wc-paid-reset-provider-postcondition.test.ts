import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getAccountById: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  getUserById: vi.fn(),
  consumeWcResetExact: vi.fn(),
  createWcResetIntent: vi.fn(),
  markWcResetProviderConfirmed: vi.fn(),
  finalizeWcResetIntent: vi.fn(),
  consumeReset: vi.fn(),
  createPayment: vi.fn(),
  clearBlowup: vi.fn(),
  reactivateSeat: vi.fn(),
  rateLimit: vi.fn(),
  chargeCooldown: vi.fn(),
  recordDecline: vi.fn(),
  claimChargeDup: vi.fn(),
  releaseChargeDup: vi.fn(),
  chargeBudget: vi.fn(),
  recordGlobalDecline: vi.fn(),
  charge: vi.fn(),
  getResetPrice: vi.fn(),
  sendEmail: vi.fn(),
  resolveProvider: vi.fn(),
  caseAuthority: vi.fn(),
  withAccountLease: vi.fn(),
  riskFields: vi.fn(),
  modifyAccount: vi.fn(),
  equitySet: vi.fn(),
  getWcAccount: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getAccountById: mocks.getAccountById,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  getUserById: mocks.getUserById,
  consumeResetEligibilityAndReactivate: mocks.consumeReset,
  consumeWealthchartsResetEligibilityAndReactivateExact:
    mocks.consumeWcResetExact,
  createWealthchartsPaidResetIntentExact: mocks.createWcResetIntent,
  markWealthchartsPaidResetProviderConfirmedExact:
    mocks.markWcResetProviderConfirmed,
  finalizeWealthchartsPaidResetIntentExact: mocks.finalizeWcResetIntent,
  createPayment: mocks.createPayment,
  clearWealthchartsBlowupLatch: mocks.clearBlowup,
  reactivateWealthchartsSeatIfActive: mocks.reactivateSeat,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  chargeCooldownActive: mocks.chargeCooldown,
  recordChargeDecline: mocks.recordDecline,
  claimChargeDup: mocks.claimChargeDup,
  releaseChargeDup: mocks.releaseChargeDup,
}))
vi.mock('@/lib/charge-budget', () => ({
  chargeBudgetGuard: mocks.chargeBudget,
  recordChargeDeclineGlobal: mocks.recordGlobalDecline,
}))
vi.mock('@/lib/authnet', () => ({ chargeWithNonce: mocks.charge }))
vi.mock('@/lib/stripe', () => ({ getResetPriceUsd: mocks.getResetPrice }))
vi.mock('@/lib/accountRules', () => ({
  isLegacyAccount: vi.fn(() => false),
  MAX_RESETS_PER_ACCOUNT: 3,
}))
vi.mock('@/lib/turnstile', () => ({ clientIpFrom: vi.fn(() => '127.0.0.1') }))
vi.mock('@/lib/email', () => ({ sendAccountResetEmail: mocks.sendEmail }))
vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: vi.fn(() => ({ allowed: false })),
  TRADESEA_CUSTOMER_PURCHASE_DISABLED: { error: 'disabled' },
}))
vi.mock('@/lib/account-provider-attribution', () => ({
  resolveStoredAccountProvider: mocks.resolveProvider,
}))
vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorAuthoritySnapshot: mocks.caseAuthority,
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withAccountLease,
}))
vi.mock('@/lib/wealthcharts-seat-state', () => ({
  wealthchartsProviderAccountStatusForLocalWinner: (status: string) =>
    ['active', 'awaiting_agreement'].includes(status) ? 'enabled' : 'disabled',
}))
vi.mock('@/lib/wealthcharts', () => ({

  applyWcAccountChangesWithLeaseHeld: async (id: string, changes: any) => {
    const before = await mocks.getWcAccount(id)
    if (
      before?.success !== true
      || String(before?.data?.account_id ?? '').trim() !== id
    ) {
      return { ok: false, error: `WC state read ${before?.status}: ${before?.message}` }
    }
    const applied = await mocks.modifyAccount(id, changes)
    if (applied?.success !== true) {
      return { ok: false, error: `WC apply ${applied?.status}: ${applied?.message}` }
    }
    await Promise.resolve(mocks.getWcAccount(id)).catch(() => null)
    return { ok: true, readToken: null }
  },
  wcAccountIdentity: (result: any, id: string) => ({
    matched: result?.success === true
      && String(result?.data?.account_id ?? '').trim() === id,
    token: String(result?.data?.status ?? '').trim() || null,
    balance: Number.isFinite(Number(result?.data?.current_balance))
      ? Number(result?.data?.current_balance)
      : null,
  }),
  recordWcReadVocabulary: () => {},
  wcAccountRiskFields: mocks.riskFields,
  modifyWcAccountWithLeaseHeld: mocks.modifyAccount,
  wcEquityRunSetWithLeaseHeld: mocks.equitySet,
  getWcAccount: mocks.getWcAccount,
}))
vi.mock('@/lib/volumetrica', () => ({ resetTradingAccount: vi.fn() }))

import { POST } from '@/app/api/accounts/[accountId]/reset/start/route'

const ACCOUNT = {
  id: 'wc-reset-1',
  userId: 'user-1',
  provider: 'wealthcharts',
  externalAccountId: 'WC-RESET-1',
  externalUserId: 'pf-user-1',
  volumetricaAccountId: 'wealthcharts:WC-RESET-1',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'standard',
  status: 'failed',
  resetCount: 0,
  resetEligibleUntil: '2099-01-01T00:00:00.000Z',
  splitBasisAt: '2026-08-01T00:00:00.000Z',
  createdAt: '2026-08-01T00:00:00.000Z',
}

const USER = {
  id: ACCOUNT.userId,
  email: 'wc-reset@example.test',
  name: 'Reset',
  caseFrozenAt: null,
}

const wcRead = (status: string, balance: number) => ({
  success: true,
  status: 200,
  message: 'ok',
  data: {
    account_id: ACCOUNT.externalAccountId,
    status,
    current_balance: balance,
  },
})

const request = () => new NextRequest(
  `https://pilot.test/api/accounts/${ACCOUNT.id}/reset/start`,
  {
    method: 'POST',
    headers: {
      cookie: 'token=valid',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      dataDescriptor: 'COMMON.ACCEPT.INAPP.PAYMENT',
      dataValue: 'opaque-token',
    }),
  },
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyToken.mockReturnValue({ userId: ACCOUNT.userId })
  mocks.getAccountById.mockResolvedValue(ACCOUNT)
  mocks.getAccountByIdStrict.mockResolvedValue(ACCOUNT)
  mocks.getUserById.mockResolvedValue(USER)
  mocks.resolveProvider.mockReturnValue({
    kind: 'resolved',
    provider: 'wealthcharts',
    source: 'explicit',
  })
  mocks.rateLimit.mockResolvedValue(null)
  mocks.chargeCooldown.mockResolvedValue(null)
  mocks.claimChargeDup.mockResolvedValue(null)
  mocks.chargeBudget.mockResolvedValue(null)
  mocks.charge.mockResolvedValue({
    transId: 'txn-1',
    responseCode: '1',
    authCode: 'ok',
  })
  mocks.getResetPrice.mockReturnValue(100)
  mocks.caseAuthority.mockResolvedValue({
    userId: ACCOUNT.userId,
    caseFrozenAt: null,
  })
  mocks.withAccountLease.mockImplementation(
    async (_id: string, work: () => Promise<unknown>) => work(),
  )
  mocks.riskFields.mockReturnValue({
    accountStatus: 'enabled',
    initialBalance: ACCOUNT.accountSize,
  })
  mocks.modifyAccount.mockResolvedValue({ success: true, status: 200 })
  mocks.equitySet.mockResolvedValue({ success: true, status: 200 })
  mocks.getWcAccount.mockResolvedValue(wcRead('enabled', ACCOUNT.accountSize))
  mocks.consumeWcResetExact.mockResolvedValue({
    ...ACCOUNT,
    status: 'active',
    resetCount: 1,
  })
  mocks.createWcResetIntent.mockImplementation(async (input) => ({
    ...input,
    state: 'pending_provider',
  }))
  mocks.markWcResetProviderConfirmed.mockResolvedValue(true)
  mocks.finalizeWcResetIntent.mockResolvedValue(true)
  mocks.clearBlowup.mockResolvedValue(undefined)
  mocks.reactivateSeat.mockResolvedValue(true)
  mocks.createPayment.mockResolvedValue(undefined)
  mocks.sendEmail.mockResolvedValue(undefined)
})

describe('WealthCharts paid-reset provider postcondition', () => {
  it('re-disables an exact failed account when equity reset is incomplete', async () => {
    mocks.equitySet.mockResolvedValue({
      success: false,
      status: 503,
      message: 'timeout',
    })
    mocks.getWcAccount
      .mockResolvedValueOnce(wcRead('enabled', 49_000))
      .mockResolvedValueOnce(wcRead('enabled', 49_000))
      .mockResolvedValueOnce(wcRead('disabled', 49_000))

    const response = await POST(request(), { params: { accountId: ACCOUNT.id } })

    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({
      status: 'paid_pending_vol',
    })
    expect(mocks.modifyAccount).toHaveBeenNthCalledWith(
      2,
      ACCOUNT.externalAccountId,
      { accountStatus: 'disabled' },
    )
    expect(mocks.consumeWcResetExact).not.toHaveBeenCalled()
    expect(mocks.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'vol_pending' }),
    )
  })

  it('accepts a lost equity response only after exact enabled/balance proof', async () => {
    mocks.equitySet.mockResolvedValue({
      success: false,
      status: 0,
      message: 'lost response',
    })
    mocks.getWcAccount.mockResolvedValue(wcRead('enabled', ACCOUNT.accountSize))

    const response = await POST(request(), { params: { accountId: ACCOUNT.id } })

    expect(response.status).toBe(200)
    expect(mocks.getWcAccount).toHaveBeenCalledWith(ACCOUNT.externalAccountId)
    expect(mocks.consumeWcResetExact).toHaveBeenCalledWith({
      accountId: ACCOUNT.id,
      userId: ACCOUNT.userId,
      externalAccountId: ACCOUNT.externalAccountId,
      externalUserId: ACCOUNT.externalUserId,
      expectedResetCount: 0,
    })
    expect(mocks.modifyAccount).toHaveBeenCalledTimes(1)
  })

  it('does not compensate after the exact local failed identity is lost', async () => {
    mocks.equitySet.mockResolvedValue({ success: false, status: 503 })
    mocks.getWcAccount.mockResolvedValue(wcRead('enabled', 49_000))
    mocks.getAccountByIdStrict
      .mockResolvedValueOnce(ACCOUNT)
      .mockResolvedValueOnce({ ...ACCOUNT, externalAccountId: 'WC-NEW-OWNER' })

    const response = await POST(request(), { params: { accountId: ACCOUNT.id } })

    expect(response.status).toBe(502)
    expect(mocks.modifyAccount).toHaveBeenCalledTimes(1)
    expect(mocks.consumeWcResetExact).not.toHaveBeenCalled()
  })
})
