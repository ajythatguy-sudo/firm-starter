import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  numericToSizeKey: vi.fn(),
  normalizeAccountStyle: vi.fn(),
  getAccountConfig: vi.fn(),
  getEvalExpiryDays: vi.fn(),
  getOrCreateUser: vi.fn(),
  createTradingAccount: vi.fn(),
  enableAccount: vi.fn(),
  createAccount: vi.fn(),
  updateUser: vi.fn(),
  refreshExactVolumetricaBillingStateStrict: vi.fn(),
  sendAccountCreatedEmail: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
  sendGrantedAccountWelcomeEmail: vi.fn(),
  setPendingAccountGrant: vi.fn(),
  createPasswordlessUser: vi.fn(),
  createAuthToken: vi.fn(),
  getUserByEmail: vi.fn(),
  classifyAccountGeneration: vi.fn(),
}))

vi.mock('@/lib/volumetrica', () => ({
  numericToSizeKey: mocks.numericToSizeKey,
  normalizeAccountStyle: mocks.normalizeAccountStyle,
  getAccountConfig: mocks.getAccountConfig,
  getEvalExpiryDays: mocks.getEvalExpiryDays,
  getOrCreateUser: mocks.getOrCreateUser,
  createTradingAccount: mocks.createTradingAccount,
  enableAccount: mocks.enableAccount,
}))
vi.mock('@/lib/db', () => ({
  createAccount: mocks.createAccount,
  updateUser: mocks.updateUser,
  refreshExactVolumetricaBillingStateStrict: mocks.refreshExactVolumetricaBillingStateStrict,
  setPendingAccountGrant: mocks.setPendingAccountGrant,
  createPasswordlessUser: mocks.createPasswordlessUser,
  createAuthToken: mocks.createAuthToken,
  getUserByEmail: mocks.getUserByEmail,
}))
vi.mock('@/lib/email', () => ({
  sendAccountCreatedEmail: mocks.sendAccountCreatedEmail,
  sendFundedAccountActivatedEmail: mocks.sendFundedAccountActivatedEmail,
  sendGrantedAccountWelcomeEmail: mocks.sendGrantedAccountWelcomeEmail,
}))
vi.mock('@/lib/accountRules', () => ({
  classifyAccountGeneration: mocks.classifyAccountGeneration,
  LEGACY_MIGRATION_BONUS_ORDER_REF: 'legacy-migration',
}))

import { provisionAccountForUser } from '@/lib/grant-account'

const USER: any = {
  id: 'user-1',
  email: 'trader@example.test',
  name: 'Test',
  surname: 'Trader',
  volumetricaUserId: 'vol-user-1',
  volumetricaPassword: 'pw',
}

const PARAMS: any = {
  accountType: 'evaluation',
  accountSize: 50000,
  billingStyle: 'standard',
  accountStyle: 'track',
}

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.numericToSizeKey.mockReturnValue('50K')
  mocks.normalizeAccountStyle.mockReturnValue('track')
  mocks.getAccountConfig.mockReturnValue({ evalRuleId: 'r-eval', fundedRuleId: 'r-funded', maxDrawdown: 2000 })
  mocks.getEvalExpiryDays.mockReturnValue(25)
  mocks.createTradingAccount.mockResolvedValue({ success: true, data: { accountId: 'VOL-ACCT-1' } })
  mocks.createAccount.mockResolvedValue({ id: 'acct-1', createdAt: '2026-08-23T00:00:00Z', splitBasisAt: null })
  mocks.refreshExactVolumetricaBillingStateStrict.mockResolvedValue(undefined)
  mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)
  mocks.classifyAccountGeneration.mockReturnValue(3)
})

describe('a vendor enable that fails', () => {
  beforeEach(() => {
    mocks.enableAccount.mockResolvedValue({ success: false, message: 'vendor said no' })
  })

  it('reports vendorEnabled=false with the vendor message', async () => {
    const result = await provisionAccountForUser(USER, PARAMS)
    expect(result.vendorEnabled).toBe(false)
    expect(result.vendorEnableError).toContain('vendor said no')
  })

  it('SUPPRESSES the welcome email — the false promise is the actual harm', async () => {
    const result = await provisionAccountForUser(USER, PARAMS)
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
    expect(result.emailSent).toBe(false)
    expect(result.emailError).toContain('SUPPRESSED')
  })

  it('still writes the local row, stamped failed so ops can find and repair it', async () => {
    await provisionAccountForUser(USER, PARAMS)

    expect(mocks.createAccount).toHaveBeenCalledTimes(1)
    expect(mocks.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        volumetricaAccountId: 'VOL-ACCT-1',
        provisioningStatus: 'failed',
      }),
    )
  })

  it('does not throw — the vendor account exists and must stay reachable', async () => {
    await expect(provisionAccountForUser(USER, PARAMS)).resolves.toBeTruthy()
  })
})

describe('a vendor enable that succeeds', () => {
  beforeEach(() => {
    mocks.enableAccount.mockResolvedValue({ success: true })
  })

  it('reports vendorEnabled=true, sends the email, and leaves provisioning unstamped', async () => {
    const result = await provisionAccountForUser(USER, PARAMS)
    expect(result.vendorEnabled).toBe(true)
    expect(result.vendorEnableError).toBeUndefined()
    expect(result.emailSent).toBe(true)
    expect(mocks.sendAccountCreatedEmail).toHaveBeenCalledTimes(1)
    const createArg = mocks.createAccount.mock.calls[0][0]
    expect(createArg).not.toHaveProperty('provisioningStatus')
  })
})

describe('an ambiguous enable result fails CLOSED', () => {
  it('treats a result with no success field as NOT enabled', async () => {

    mocks.enableAccount.mockResolvedValue({} as any)
    const result = await provisionAccountForUser(USER, PARAMS)
    expect(result.vendorEnabled).toBe(false)
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })

  it('treats a null result as NOT enabled', async () => {
    mocks.enableAccount.mockResolvedValue(null as any)
    const result = await provisionAccountForUser(USER, PARAMS)
    expect(result.vendorEnabled).toBe(false)
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })
})
