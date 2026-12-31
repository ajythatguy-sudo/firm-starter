import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  updateAccount: vi.fn(),
  createAccount: vi.fn(),
  createActivationInvoice: vi.fn(),
  getActivationInvoiceByEvalAccount: vi.fn(),
  updateActivationInvoice: vi.fn(),
  refreshUserBillingState: vi.fn(),
  setAccountFailedWithResetWindow: vi.fn(),
  setWealthchartsAccountStatusExact: vi.fn(),
  deactivateWealthchartsSeatIfIdle: vi.fn(),
  logWebhook: vi.fn(),
  resolveActivationStatusForRow: vi.fn(),
  enableAccount: vi.fn(),
  reactivateUserSubscription: vi.fn(),
  disableAccount: vi.fn(),
  changeAccountStatus: vi.fn(),
  numericToSizeKey: vi.fn(),
  getAccountConfig: vi.fn(),
  normalizeAccountStyle: vi.fn(),
  createTradingAccount: vi.fn(),
  modifyWcAccount: vi.fn(),
  getWcAccount: vi.fn(),
  withWealthchartsAccountMutationLease: vi.fn(),
  wealthchartsProviderAccountStatusForLocalWinner: vi.fn(),
  sendEvaluationPassedEmail: vi.fn(),
  sendEvaluationFailedEmail: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
  sendActivationFeeEmail: vi.fn(),
  generateActivationToken: vi.fn(),
  isActivationBilling: vi.fn(),
  isLiveFundedAccount: vi.fn(),
  classifyAccountGeneration: vi.fn(),
  isUniqueViolation: vi.fn(),
  stampAdminReactivated: vi.fn(),
  admitLegacyAdminAccountStrict: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  updateAccount: mocks.updateAccount,
  createAccount: mocks.createAccount,
  createActivationInvoice: mocks.createActivationInvoice,
  getActivationInvoiceByEvalAccount:
    mocks.getActivationInvoiceByEvalAccount,
  updateActivationInvoice: mocks.updateActivationInvoice,
  refreshUserBillingState: mocks.refreshUserBillingState,
  setAccountFailedWithResetWindow:
    mocks.setAccountFailedWithResetWindow,
  setWealthchartsAccountStatusExact:
    mocks.setWealthchartsAccountStatusExact,
  deactivateWealthchartsSeatIfIdle:
    mocks.deactivateWealthchartsSeatIfIdle,
  logWebhook: mocks.logWebhook,

  resolveActivationStatusForRow: mocks.resolveActivationStatusForRow,
}))

vi.mock('@/lib/volumetrica', () => ({
  enableAccount: mocks.enableAccount,
  reactivateUserSubscription: mocks.reactivateUserSubscription,
  disableAccount: mocks.disableAccount,
  changeAccountStatus: mocks.changeAccountStatus,
  numericToSizeKey: mocks.numericToSizeKey,
  getAccountConfig: mocks.getAccountConfig,
  normalizeAccountStyle: mocks.normalizeAccountStyle,
  createTradingAccount: mocks.createTradingAccount,
}))

vi.mock('@/lib/wealthcharts', () => ({
  modifyWcAccount: mocks.modifyWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccount,
  getWcAccount: mocks.getWcAccount,
}))

vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease:
    mocks.withWealthchartsAccountMutationLease,
}))

vi.mock('@/lib/wealthcharts-seat-state', () => ({
  wealthchartsProviderAccountStatusForLocalWinner:
    mocks.wealthchartsProviderAccountStatusForLocalWinner,
}))

vi.mock('@/lib/email', () => ({
  sendEvaluationPassedEmail: mocks.sendEvaluationPassedEmail,
  sendEvaluationFailedEmail: mocks.sendEvaluationFailedEmail,
  sendFundedAccountActivatedEmail:
    mocks.sendFundedAccountActivatedEmail,
  sendActivationFeeEmail: mocks.sendActivationFeeEmail,
}))

vi.mock('@/lib/activation', () => ({
  generateActivationToken: mocks.generateActivationToken,
}))

vi.mock('@/lib/whop', () => ({
  ACTIVATION_FEE: 149,
}))

vi.mock('@/lib/accountRules', () => ({
  isActivationBilling: mocks.isActivationBilling,
  isLiveFundedAccount: mocks.isLiveFundedAccount,
  classifyAccountGeneration: mocks.classifyAccountGeneration,
}))

vi.mock('@/lib/db-errors', () => ({
  isUniqueViolation: mocks.isUniqueViolation,
}))

vi.mock('@/lib/admin-reactivation', () => ({
  stampAdminReactivated: mocks.stampAdminReactivated,
}))

vi.mock('@/lib/admin-legacy-account-admission', () => ({
  admitLegacyAdminAccountStrict:
    mocks.admitLegacyAdminAccountStrict,
}))

import { POST } from '@/app/api/admin/accounts/volumetrica/route'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  name: 'Admin',
  isAdmin: true,
}

const OWNER = {
  id: 'trader-1',
  email: 'trader@pilot.test',
  name: 'Trader',
  isAdmin: false,
  volumetricaUserId: 'vol-user-1',
}

function storedVolAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'local-account-1',
    userId: OWNER.id,
    provider: 'volumetrica',
    volumetricaAccountId: 'vol-account-1',
    externalAccountId: null,
    externalUserId: null,
    accountType: 'evaluation',
    accountSize: 50_000,
    status: 'active',
    billingStyle: 'standard',
    accountStyle: 'track',
    splitBasisAt: null,
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    ...overrides,
  }
}

function frozenIdentity(account: ReturnType<typeof storedVolAccount>) {
  return {
    accountId: String(account.id),
    expectedUserId: String(account.userId),
    expectedProvider:
      account.provider == null ? null : String(account.provider),
    expectedVolumetricaAccountId:
      account.volumetricaAccountId == null
        ? null
        : String(account.volumetricaAccountId),
    expectedExternalAccountId:
      account.externalAccountId == null
        ? null
        : String(account.externalAccountId),
    expectedExternalUserId:
      account.externalUserId == null
        ? null
        : String(account.externalUserId),
  }
}

function admittedVol(account = storedVolAccount()) {
  return {
    ok: true as const,
    account,
    identity: frozenIdentity(account),
    provider: 'volumetrica' as const,
    vendorAccountId: String(account.volumetricaAccountId),
  }
}

function storedWcAccount(
  attribution: 'explicit' | 'sentinel',
  overrides: Record<string, unknown> = {},
) {
  return storedVolAccount({
    provider: attribution === 'explicit' ? 'wealthcharts' : null,
    volumetricaAccountId: 'wealthcharts:WC-100',
    externalAccountId: 'WC-100',
    externalUserId: 'WC-USER-100',
    ...overrides,
  })
}

function admittedWc(account: ReturnType<typeof storedVolAccount>) {
  return {
    ok: true as const,
    account,
    identity: frozenIdentity(account),
    provider: 'wealthcharts' as const,
    vendorAccountId: String(account.externalAccountId),
  }
}

function request(body: Record<string, unknown>) {
  return new NextRequest(
    'https://pilot.test/api/admin/accounts/volumetrica',
    {
      method: 'POST',
      headers: {
        cookie: 'token=valid-admin-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  )
}

const ACTION_SHAPES = [
  { label: 'enable', body: { action: 'enable', accountId: 'target-1' } },
  {
    label: 'disable',
    body: {
      action: 'disable',
      accountId: 'target-1',
      reason: 'support action',
    },
  },
  {
    label: 'pass',
    body: {
      action: 'pass',
      accountId: 'target-1',
      reason: 'evaluation passed',
    },
  },
  {
    label: 'changeStatus',
    body: {
      action: 'changeStatus',
      accountId: 'target-1',
      status: 1,
      reason: 'support action',
    },
  },
  {
    label: 'fail',
    body: {
      action: 'fail',
      accountId: 'target-1',
      reason: 'evaluation failed',
    },
  },
  {
    label: 'unlockActivation',
    body: {
      action: 'unlockActivation',
      accountId: 'target-1',
    },
  },
  {
    label: 'resendActivation',
    body: {
      action: 'resendActivation',
      accountId: 'target-1',
    },
  },
  {
    label: 'invalid',
    body: {
      action: 'not-a-real-action',
      accountId: 'target-1',
    },
  },
] as const

const TRADESEA_DENIAL = {
  ok: false as const,
  status: 409 as const,
  body: {
    error:
      'Legacy admin account status action does not support TradeSea accounts; use the dedicated TradeSea admin controls',
    code: 'admin_account_provider_not_supported',
    provider: 'tradesea' as const,
  },
}

const CORRUPT_DENIAL = {
  ok: false as const,
  status: 409 as const,
  body: {
    error:
      'Legacy admin account status action refused because the account provider attribution is invalid',
    code: 'account_provider_attribution_invalid',
  },
}

function expectNoPostAdmissionWork() {
  expect(mocks.getUserById).toHaveBeenCalledTimes(1)
  expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)

  expect(mocks.enableAccount).not.toHaveBeenCalled()
  expect(mocks.reactivateUserSubscription).not.toHaveBeenCalled()
  expect(mocks.disableAccount).not.toHaveBeenCalled()
  expect(mocks.changeAccountStatus).not.toHaveBeenCalled()
  expect(mocks.numericToSizeKey).not.toHaveBeenCalled()
  expect(mocks.getAccountConfig).not.toHaveBeenCalled()
  expect(mocks.normalizeAccountStyle).not.toHaveBeenCalled()
  expect(mocks.createTradingAccount).not.toHaveBeenCalled()
  expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  expect(
    mocks.withWealthchartsAccountMutationLease,
  ).not.toHaveBeenCalled()

  expect(mocks.sendEvaluationPassedEmail).not.toHaveBeenCalled()
  expect(mocks.sendEvaluationFailedEmail).not.toHaveBeenCalled()
  expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
  expect(mocks.sendActivationFeeEmail).not.toHaveBeenCalled()

  expect(mocks.createActivationInvoice).not.toHaveBeenCalled()
  expect(
    mocks.getActivationInvoiceByEvalAccount,
  ).not.toHaveBeenCalled()
  expect(mocks.updateActivationInvoice).not.toHaveBeenCalled()
  expect(mocks.generateActivationToken).not.toHaveBeenCalled()

  expect(mocks.getAccountsByUserId).not.toHaveBeenCalled()
  expect(mocks.updateAccount).not.toHaveBeenCalled()
  expect(mocks.getAccountByIdStrict).not.toHaveBeenCalled()
  expect(
    mocks.setWealthchartsAccountStatusExact,
  ).not.toHaveBeenCalled()
  expect(mocks.createAccount).not.toHaveBeenCalled()
  expect(mocks.setAccountFailedWithResetWindow).not.toHaveBeenCalled()
  expect(mocks.logWebhook).not.toHaveBeenCalled()

  expect(mocks.stampAdminReactivated).not.toHaveBeenCalled()
  expect(mocks.refreshUserBillingState).not.toHaveBeenCalled()
  expect(mocks.deactivateWealthchartsSeatIfIdle).not.toHaveBeenCalled()
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()

  mocks.resolveActivationStatusForRow.mockImplementation(
    async (_id: string, intended: string) => intended,
  )

  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockImplementation(async (userId: string) =>
    userId === ADMIN.id ? ADMIN : OWNER,
  )
  mocks.admitLegacyAdminAccountStrict.mockResolvedValue(admittedVol())

  mocks.enableAccount.mockResolvedValue({
    success: true,
    message: 'enabled',
  })
  mocks.reactivateUserSubscription.mockResolvedValue(true)
  mocks.disableAccount.mockResolvedValue({
    success: true,
    message: 'disabled',
  })
  mocks.changeAccountStatus.mockResolvedValue({
    success: true,
    message: 'changed',
  })
  mocks.numericToSizeKey.mockReturnValue('50k')
  mocks.getAccountConfig.mockReturnValue({
    size: 50_000,
    maxDrawdown: 2_000,
    fundedRuleId: 123,
  })
  mocks.normalizeAccountStyle.mockReturnValue('track')
  mocks.createTradingAccount.mockResolvedValue({
    success: true,
    data: { accountId: 'funded-vol-1' },
  })
  mocks.modifyWcAccount.mockResolvedValue({
    success: true,
    message: 'modified',
  })
  mocks.getWcAccount.mockResolvedValue({
    success: true,
    data: { account_id: 'WC-100', status: 'disabled' },
  })
  mocks.withWealthchartsAccountMutationLease.mockImplementation(
    async (_externalAccountId: string, work: () => Promise<unknown>) =>
      work(),
  )
  mocks.setWealthchartsAccountStatusExact.mockResolvedValue(true)
  mocks.wealthchartsProviderAccountStatusForLocalWinner.mockImplementation(
    (status: string) =>
      status === 'active' || status === 'awaiting_agreement'
        ? 'enabled'
        : 'disabled',
  )

  mocks.getAccountsByUserId.mockResolvedValue([])
  mocks.updateAccount.mockResolvedValue(storedVolAccount())
  mocks.createAccount.mockResolvedValue(storedVolAccount({
    id: 'funded-local-1',
    accountType: 'funded',
  }))
  mocks.createActivationInvoice.mockResolvedValue({ id: 'invoice-1' })
  mocks.getActivationInvoiceByEvalAccount.mockResolvedValue(null)
  mocks.updateActivationInvoice.mockResolvedValue(undefined)
  mocks.refreshUserBillingState.mockResolvedValue(undefined)
  mocks.setAccountFailedWithResetWindow.mockResolvedValue({
    resetEligibleUntil: null,
  })
  mocks.deactivateWealthchartsSeatIfIdle.mockResolvedValue(undefined)
  mocks.logWebhook.mockResolvedValue(undefined)

  mocks.sendEvaluationPassedEmail.mockResolvedValue(undefined)
  mocks.sendEvaluationFailedEmail.mockResolvedValue(undefined)
  mocks.sendFundedAccountActivatedEmail.mockResolvedValue(undefined)
  mocks.sendActivationFeeEmail.mockResolvedValue(undefined)
  mocks.generateActivationToken.mockReturnValue('activation-token')
  mocks.isActivationBilling.mockReturnValue(false)
  mocks.isLiveFundedAccount.mockReturnValue(true)
  mocks.classifyAccountGeneration.mockReturnValue('current')
  mocks.isUniqueViolation.mockReturnValue(false)
  mocks.stampAdminReactivated.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('main Volumetrica admin route provider admission fence', () => {
  it.each(ACTION_SHAPES)(
    'rejects TradeSea for the $label action before every downstream call',
    async ({ body }) => {
      mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
        TRADESEA_DENIAL,
      )

      const response = await POST(request(body))

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toEqual(
        TRADESEA_DENIAL.body,
      )
      expect(
        mocks.admitLegacyAdminAccountStrict,
      ).toHaveBeenCalledTimes(1)
      expect(
        mocks.admitLegacyAdminAccountStrict,
      ).toHaveBeenCalledWith({
        lookup: { kind: 'volumetrica_id', id: 'target-1' },
        operation: 'Legacy admin account status action',
        supportedProviders: ['volumetrica', 'wealthcharts'],
        requireVendorTarget: true,
      })
      expectNoPostAdmissionWork()
    },
  )

  it.each(ACTION_SHAPES)(
    'rejects corrupt attribution for the $label action before every downstream call',
    async ({ body }) => {
      mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
        CORRUPT_DENIAL,
      )

      const response = await POST(request(body))

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toEqual(
        CORRUPT_DENIAL.body,
      )
      expect(
        mocks.admitLegacyAdminAccountStrict,
      ).toHaveBeenCalledTimes(1)
      expectNoPostAdmissionWork()
    },
  )

  it.each([
    {
      label: 'a missing account',
      outcome: {
        ok: false as const,
        status: 404 as const,
        body: { error: 'Account target-1 not found' },
      },
    },
    {
      label: 'duplicate vendor identity',
      outcome: {
        ok: false as const,
        status: 409 as const,
        body: {
          error:
            'Legacy admin account status action refused because the account provider attribution is invalid',
          code: 'account_provider_attribution_invalid',
        },
      },
    },
  ])(
    'returns the admission result for $label without arming billing cleanup',
    async ({ outcome }) => {
      mocks.admitLegacyAdminAccountStrict.mockResolvedValue(outcome)

      const response = await POST(request({
        action: 'enable',
        accountId: 'target-1',
      }))

      expect(response.status).toBe(outcome.status)
      await expect(response.json()).resolves.toEqual(outcome.body)
      expectNoPostAdmissionWork()
    },
  )

  it('fails closed on a strict admission DB error without arming billing cleanup', async () => {
    mocks.admitLegacyAdminAccountStrict.mockRejectedValue(
      new Error('strict account lookup unavailable'),
    )

    const response = await POST(request({
      action: 'enable',
      accountId: 'target-1',
    }))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      error: 'Failed: strict account lookup unavailable',
    })
    expectNoPostAdmissionWork()
  })

  it('preserves clean Volumetrica enable behavior and arms billing only after admission', async () => {
    const account = storedVolAccount()
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )

    const response = await POST(request({
      action: 'enable',
      accountId: 'vol-account-1',
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      success: true,
      message: 'Account enable successful',
      newStatus: 'active',
    })
    expect(mocks.enableAccount).toHaveBeenCalledTimes(1)
    expect(mocks.enableAccount).toHaveBeenCalledWith('vol-account-1')
    expect(mocks.reactivateUserSubscription).toHaveBeenCalledTimes(1)
    expect(
      mocks.reactivateUserSubscription,
    ).toHaveBeenCalledWith(OWNER.volumetricaUserId)
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      account.id,
      { status: 'active' },
    )
    expect(mocks.stampAdminReactivated).toHaveBeenCalledWith(account.id)
    expect(mocks.refreshUserBillingState).toHaveBeenCalledTimes(1)
    expect(mocks.refreshUserBillingState).toHaveBeenCalledWith(OWNER.id)
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.deactivateWealthchartsSeatIfIdle).not.toHaveBeenCalled()
  })

  it.each([
    { attribution: 'explicit' as const, action: 'disable' as const },
    { attribution: 'explicit' as const, action: 'fail' as const },
    { attribution: 'sentinel' as const, action: 'disable' as const },
    { attribution: 'sentinel' as const, action: 'fail' as const },
  ])(
    'preserves $attribution WealthCharts $action dispatch without touching Volumetrica',
    async ({ attribution, action }) => {
      const account = storedWcAccount(attribution)
      mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
        admittedWc(account),
      )
      mocks.getAccountByIdStrict.mockResolvedValue(account)

      const response = await POST(request({
        action,
        accountId: 'wealthcharts:WC-100',
        reason: 'support action',
      }))

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        success: true,
        provider: 'wealthcharts',
        action,
      })
      expect(mocks.modifyWcAccount).toHaveBeenCalledTimes(1)
      expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
        'WC-100',
        { accountStatus: 'disabled' },
      )
      expect(
        mocks.withWealthchartsAccountMutationLease,
      ).toHaveBeenCalledTimes(1)
      expect(
        mocks.withWealthchartsAccountMutationLease,
      ).toHaveBeenCalledWith('WC-100', expect.any(Function))
      expect(mocks.getAccountByIdStrict).toHaveBeenCalledTimes(1)
      expect(mocks.getAccountByIdStrict).toHaveBeenCalledWith(account.id)
      expect(
        mocks.setWealthchartsAccountStatusExact,
      ).toHaveBeenCalledTimes(1)
      expect(
        mocks.setWealthchartsAccountStatusExact,
      ).toHaveBeenCalledWith({
        accountId: account.id,
        userId: account.userId,
        externalAccountId: 'WC-100',
        externalUserId: 'WC-USER-100',
        expectedStatus: 'active',
        nextStatus: action === 'fail' ? 'failed' : 'disabled',
      })
      expect(mocks.updateAccount).not.toHaveBeenCalled()
      expect(
        mocks.deactivateWealthchartsSeatIfIdle,
      ).toHaveBeenCalledTimes(1)
      expect(
        mocks.deactivateWealthchartsSeatIfIdle,
      ).toHaveBeenCalledWith(OWNER.id)
      expect(mocks.refreshUserBillingState).toHaveBeenCalledTimes(2)
      expect(mocks.refreshUserBillingState).toHaveBeenNthCalledWith(
        1,
        OWNER.id,
      )
      expect(mocks.refreshUserBillingState).toHaveBeenNthCalledWith(
        2,
        OWNER.id,
      )

      expect(mocks.enableAccount).not.toHaveBeenCalled()
      expect(mocks.disableAccount).not.toHaveBeenCalled()
      expect(mocks.changeAccountStatus).not.toHaveBeenCalled()
      expect(mocks.reactivateUserSubscription).not.toHaveBeenCalled()
      expect(mocks.sendEvaluationFailedEmail).not.toHaveBeenCalled()
      expect(mocks.stampAdminReactivated).not.toHaveBeenCalled()
    },
  )

  it.each(['explicit', 'sentinel'] as const)(
    'refuses $s WealthCharts enable without vendor or local mutation',
    async (attribution) => {
      const account = storedWcAccount(attribution)
      mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
        admittedWc(account),
      )

      const response = await POST(request({
        action: 'enable',
        accountId: 'wealthcharts:WC-100',
      }))

      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toMatchObject({
        error: 'wc_enable_needs_reset',
      })
      expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
      expect(mocks.enableAccount).not.toHaveBeenCalled()
      expect(mocks.reactivateUserSubscription).not.toHaveBeenCalled()
      expect(mocks.updateAccount).not.toHaveBeenCalled()
      expect(mocks.deactivateWealthchartsSeatIfIdle).not.toHaveBeenCalled()
      expect(mocks.stampAdminReactivated).not.toHaveBeenCalled()
      expect(mocks.refreshUserBillingState).toHaveBeenCalledTimes(1)
      expect(mocks.refreshUserBillingState).toHaveBeenCalledWith(OWNER.id)
    },
  )
})
