import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createAccountLocal: vi.fn(),
  getAccountByExternalAccountIdStrict: vi.fn(),
  getAccountsByUserIdStrict: vi.fn(),
  createWcUser: vi.fn(),
  setWcUserStatus: vi.fn(),
  createWcAccount: vi.fn(),
  getWcAccount: vi.fn(),
  setWcUserPermissions: vi.fn(),
  setWcAccountProductRisk: vi.fn(),
  wcEquityRunSet: vi.fn(),
  modifyWcAccount: vi.fn(),
  markSeatConfirmed: vi.fn(),
  seatConfirmed: vi.fn(),
  clearSeatConfirmed: vi.fn(),
  withAccountsLeases: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  createAccount: mocks.createAccountLocal,
  getAccountByExternalAccountIdStrict:
    mocks.getAccountByExternalAccountIdStrict,
  getAccountsByUserIdStrict: mocks.getAccountsByUserIdStrict,
  wealthchartsSeatConfirmedEnabledExact: mocks.seatConfirmed,
  markWealthchartsSeatConfirmedEnabledExact: mocks.markSeatConfirmed,
  clearWealthchartsSeatConfirmedEnabledExact: mocks.clearSeatConfirmed,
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
    const applied = await mocks.modifyWcAccount(id, changes)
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
  classifyWcReadToken: (token: any) => {
    const n = String(token ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
    if (!n) return 'unknown'
    if (n === 'inactive' || n === 'disabled') return 'parked'
    if (n === 'active' || n === 'enabled') return 'live'
    return 'unknown'
  },
  wcUserIdForLocalUser: (id: string) => `pf-${id}`.slice(0, 64),
  newWcAccountId: () => 'WC-GENERATED',
  wcAccountRiskFields: () => ({
    initialBalance: 50_000,
    accountStatus: 'enabled',
  }),
  wcContractCaps: () => ({ mini: 5 }),
  createWcUser: mocks.createWcUser,
  setWcUserStatus: mocks.setWcUserStatus,
  setWcUserStatusWithLeaseHeld: mocks.setWcUserStatus,
  isWcUserStatusAlreadyAtRequestedState: vi.fn(() => false),
  createWcAccount: mocks.createWcAccount,
  createWcAccountWithLeaseHeld: mocks.createWcAccount,
  getWcAccount: mocks.getWcAccount,
  setWcUserPermissions: mocks.setWcUserPermissions,
  setWcAccountProductRisk: mocks.setWcAccountProductRisk,
  setWcAccountProductRiskWithLeaseHeld: mocks.setWcAccountProductRisk,
  wcEquityRunSet: mocks.wcEquityRunSet,
  wcEquityRunSetWithLeaseHeld: mocks.wcEquityRunSet,
  modifyWcAccount: mocks.modifyWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccount,
}))

vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: async (
    _id: string,
    work: () => Promise<unknown>,
  ) => work(),
  withWealthchartsUserSeatMutationLease: async (
    _id: string,
    work: () => Promise<unknown>,
  ) => work(),
  withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld:
    mocks.withAccountsLeases,
}))

vi.mock('@/lib/accountRules', () => ({
  getAccountRules: () => ({ maxDrawdown: 2_000 }),
  classifyAccountGeneration: () => 3,
}))

vi.mock('@/lib/wealthcharts-seat-state', () => ({
  isWealthchartsSeatLiveStatus: (status: string) => [
    'active',
    'awaiting_agreement',
    'passed',
    'provisioning',
  ].includes(status),
}))

vi.mock('@/lib/email', () => ({
  sendWealthchartsAccountCreatedEmail: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
}))

import {
  provisionWealthchartsAccount,
  WealthChartsGrantError,
} from '@/lib/wealthcharts/grant'

const owner = {
  id: 'user-1',
  email: 'trader@example.test',
  name: 'Trader',
  surname: 'One',
  country: 'United States',
}

const params = {
  accountSize: 50_000 as const,
  accountType: 'funded' as const,
  accountStyle: 'track',
  fundedEvalAccountId: 'eval-1',
  initiallyDisabled: true,
  deferEmail: true,
  reuseVendorAccountId: 'WC-FUNDED-eval-1',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAccountByExternalAccountIdStrict.mockResolvedValue(null)
  mocks.getAccountsByUserIdStrict.mockResolvedValue([])
  mocks.createWcUser.mockResolvedValue({ success: true, status: 200 })
  mocks.setWcUserStatus.mockResolvedValue({ success: true, status: 200 })
  mocks.createWcAccount.mockResolvedValue({ success: true, status: 200 })
  mocks.getWcAccount.mockResolvedValue({
    success: true,
    status: 200,
    data: {
      account_id: params.reuseVendorAccountId,
      status: 'disabled',
      current_balance: 50_000,
    },
  })
  mocks.setWcUserPermissions.mockResolvedValue({ success: true, status: 200 })
  mocks.setWcAccountProductRisk.mockResolvedValue({ success: true, status: 200 })
  mocks.wcEquityRunSet.mockResolvedValue({ success: true, status: 200 })
  mocks.modifyWcAccount.mockResolvedValue({ success: true, status: 200 })
  mocks.markSeatConfirmed.mockResolvedValue(true)
  mocks.seatConfirmed.mockResolvedValue(false)
  mocks.clearSeatConfirmed.mockResolvedValue(false)
  mocks.withAccountsLeases.mockImplementation(
    async (_ids: string[], work: () => Promise<unknown>) => work(),
  )
  mocks.createAccountLocal.mockResolvedValue({
    id: 'funded-1',
    userId: owner.id,
    provider: 'wealthcharts',
    externalAccountId: params.reuseVendorAccountId,
    externalUserId: `pf-${owner.id}`,
    volumetricaAccountId: `wealthcharts:${params.reuseVendorAccountId}`,
    accountType: 'funded',
    accountSize: 50_000,
    accountStyle: 'track',
    status: 'provisioning',
    provisioningStatus: 'pending',
  })
})

describe('WealthCharts parked funded grant', () => {
  it('refuses to adopt an already-enabled deterministic orphan', async () => {
    mocks.createWcAccount.mockResolvedValue({
      success: false,
      status: 400,
      message: 'already exists',
    })
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      data: {
        account_id: params.reuseVendorAccountId,
        status: 'enabled',
      },
    })

    await expect(
      provisionWealthchartsAccount(owner as any, params),
    ).rejects.toBeInstanceOf(WealthChartsGrantError)
    expect(mocks.setWcUserPermissions).not.toHaveBeenCalled()
    expect(mocks.wcEquityRunSet).not.toHaveBeenCalled()
    expect(mocks.createAccountLocal).not.toHaveBeenCalled()
  })

  it('refuses a deterministic id already linked to any local row', async () => {
    mocks.getAccountByExternalAccountIdStrict.mockResolvedValue({ id: 'other' })

    await expect(
      provisionWealthchartsAccount(owner as any, params),
    ).rejects.toThrow(/already linked locally/)
    expect(mocks.createWcAccount).not.toHaveBeenCalled()
  })

  it('continues only after an exact disabled point read', async () => {
    const result = await provisionWealthchartsAccount(owner as any, params)

    expect(result.account.status).toBe('provisioning')
    expect(mocks.createWcAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        vendorAccountId: params.reuseVendorAccountId,
        accountStatus: 'disabled',
      }),
    )
    expect(mocks.getWcAccount).toHaveBeenCalledWith(
      params.reuseVendorAccountId,
    )
    expect(mocks.wcEquityRunSet).toHaveBeenCalledOnce()
  })

  it('adopts an exact concurrent local winner without disabling its vendor id', async () => {
    const winner = {
      id: 'funded-winner',
      userId: owner.id,
      provider: 'wealthcharts',
      externalAccountId: params.reuseVendorAccountId,
      externalUserId: `pf-${owner.id}`,
      volumetricaAccountId: `wealthcharts:${params.reuseVendorAccountId}`,
      accountType: 'funded',
      accountSize: 50_000,
      accountStyle: 'track',
      status: 'provisioning',
      provisioningStatus: 'pending',
      fundedEvalAccountId: params.fundedEvalAccountId,
    }
    mocks.getAccountByExternalAccountIdStrict
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner)
    mocks.createAccountLocal.mockRejectedValue(
      Object.assign(new Error('duplicate key'), { code: '23505' }),
    )

    const result = await provisionWealthchartsAccount(owner as any, params)

    expect(result.account.id).toBe('funded-winner')
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('stamps positive seat proof only after a normal explicit seat 2xx and local insert', async () => {
    const result = await provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
    })

    expect(result.account.id).toBe('funded-1')
    expect(mocks.createWcUser).toHaveBeenCalledWith(
      expect.objectContaining({ userStatus: 'enabled' }),
    )

    expect(mocks.setWcUserStatus.mock.calls.map((call) => call[1])).toEqual([
      'enabled',
    ])
    expect(mocks.setWcUserStatus).not.toHaveBeenCalledWith(
      expect.anything(),
      'disabled',
    )
    expect(mocks.markSeatConfirmed).toHaveBeenCalledWith(owner.id, `pf-${owner.id}`)
    expect(mocks.createAccountLocal.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.markSeatConfirmed.mock.invocationCallOrder[0],
    )
  })

  it('falls back to the disable→enable proof cycle when the bare enable is not a clean 2xx', async () => {

    mocks.setWcUserStatus
      .mockResolvedValueOnce({ success: false, status: 400, message: 'ambiguous' })
      .mockResolvedValue({ success: true, status: 200 })

    const result = await provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
    })

    expect(result.account.id).toBe('funded-1')
    expect(mocks.setWcUserStatus.mock.calls.map((call) => call[1])).toEqual([
      'enabled',
      'disabled',
      'enabled',
    ])
    expect(mocks.markSeatConfirmed).toHaveBeenCalledWith(owner.id, `pf-${owner.id}`)
  })

  it('still fails closed when neither the bare enable nor the cycle confirms the seat', async () => {
    mocks.setWcUserStatus.mockResolvedValue({ success: false, status: 400, message: 'nope' })

    await expect(provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
    })).rejects.toThrow(/seat could not be confirmed enabled/i)

    expect(mocks.markSeatConfirmed).not.toHaveBeenCalled()
  })

  it('fences stale vendor accounts BEFORE waking the shared seat, cycle or not', async () => {

    const stale = {
      id: 'old-1',
      userId: owner.id,
      provider: 'wealthcharts',
      externalAccountId: 'WC-EVAL-old',
      externalUserId: `pf-${owner.id}`,
      status: 'failed',
    }
    mocks.getAccountsByUserIdStrict.mockResolvedValue([stale])
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      data: { account_id: 'WC-EVAL-old', status: 'disabled', current_balance: 0 },
    })

    await provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
      reuseVendorAccountId: 'WC-FUNDED-new',
    })

    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      'WC-EVAL-old',
      expect.objectContaining({ accountStatus: 'disabled' }),
    )

    expect(mocks.modifyWcAccount.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setWcUserStatus.mock.invocationCallOrder[0],
    )
    expect(mocks.setWcUserStatus.mock.calls.map((call) => call[1])).toEqual([
      'enabled',
    ])
  })

  it('refuses to wake the seat when a stale vendor account cannot be disabled', async () => {
    mocks.getAccountsByUserIdStrict.mockResolvedValue([{
      id: 'old-1',
      userId: owner.id,
      provider: 'wealthcharts',
      externalAccountId: 'WC-EVAL-old',
      externalUserId: `pf-${owner.id}`,
      status: 'failed',
    }])
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      data: { account_id: 'WC-EVAL-old', status: 'enabled', current_balance: 0 },
    })
    mocks.modifyWcAccount.mockResolvedValue({ success: false, status: 400, message: 'nope' })

    await expect(provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
      reuseVendorAccountId: 'WC-FUNDED-new',
    })).rejects.toThrow(/existing vendor account could not be disabled/i)

    expect(mocks.setWcUserStatus).not.toHaveBeenCalled()
  })

  it('uses a valid existing positive marker for a returning buyer without a redundant PUT', async () => {
    const existing = {
      id: 'existing-eval',
      userId: owner.id,
      provider: 'wealthcharts',
      externalAccountId: 'WC-EXISTING',
      externalUserId: `pf-${owner.id}`,
      accountType: 'evaluation',
      status: 'active',
    }
    mocks.getAccountsByUserIdStrict.mockResolvedValue([existing])
    mocks.seatConfirmed.mockResolvedValue(true)

    await expect(provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
    })).resolves.toMatchObject({ vendorAccountId: params.reuseVendorAccountId })

    expect(mocks.withAccountsLeases).toHaveBeenCalledWith(
      ['WC-EXISTING', params.reuseVendorAccountId],
      expect.any(Function),
    )
    expect(mocks.setWcUserStatus).not.toHaveBeenCalled()
    expect(mocks.markSeatConfirmed).not.toHaveBeenCalled()
  })

  it('keeps an unmarked returning buyer moving from exact live-seat continuity', async () => {
    const existing = {
      id: 'existing-eval',
      userId: owner.id,
      provider: 'wealthcharts',
      externalAccountId: 'WC-EXISTING',
      externalUserId: `pf-${owner.id}`,
      accountType: 'evaluation',
      status: 'active',
    }
    mocks.getAccountsByUserIdStrict.mockResolvedValue([existing])
    mocks.seatConfirmed.mockResolvedValue(false)
    mocks.setWcUserStatus.mockResolvedValue({
      success: false,
      status: 400,
      message: 'ambiguous',
    })

    await expect(provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
    })).resolves.toMatchObject({ vendorAccountId: params.reuseVendorAccountId })

    expect(mocks.setWcUserStatus.mock.calls.map((call) => call[1])).toEqual(['enabled'])
    expect(mocks.createWcAccount).toHaveBeenCalled()
    expect(mocks.markSeatConfirmed).not.toHaveBeenCalled()
  })

  it('upgrades continuity to a positive marker only after an enable 2xx', async () => {
    const existing = {
      id: 'existing-eval',
      userId: owner.id,
      provider: 'wealthcharts',
      externalAccountId: 'WC-EXISTING',
      externalUserId: `pf-${owner.id}`,
      accountType: 'evaluation',
      status: 'active',
    }
    mocks.getAccountsByUserIdStrict.mockResolvedValue([existing])
    mocks.seatConfirmed.mockResolvedValue(false)

    await expect(provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
    })).resolves.toMatchObject({ vendorAccountId: params.reuseVendorAccountId })

    expect(mocks.setWcUserStatus).toHaveBeenCalledWith(
      `pf-${owner.id}`,
      'enabled',
    )
    expect(mocks.markSeatConfirmed).toHaveBeenCalledWith(
      owner.id,
      `pf-${owner.id}`,
    )
    expect(mocks.createAccountLocal.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.markSeatConfirmed.mock.invocationCallOrder[0],
    )
  })

  it('keeps direct grants fail-closed on an unclassified seat 400', async () => {
    mocks.setWcUserStatus.mockResolvedValue({
      success: false,
      status: 400,
      message: 'ambiguous',
    })

    await expect(provisionWealthchartsAccount(owner as any, {
      ...params,
      initiallyDisabled: false,
    })).rejects.toMatchObject({ stage: 'wc_user' })

    expect(mocks.createWcAccount).not.toHaveBeenCalled()
    expect(mocks.markSeatConfirmed).not.toHaveBeenCalled()
  })
})
