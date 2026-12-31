import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  updateAccount: vi.fn(),
  updateUser: vi.fn(),
  getAccountsByUserId: vi.fn(),
  acquireUserProvisioningLock: vi.fn(),
  releaseUserProvisioningLock: vi.fn(),
  resolveActivationStatusForRow: vi.fn(),
  createUser: vi.fn(),
  getAccountsByVolUserId: vi.fn(),
  getAccount: vi.fn(),
  createTradingAccount: vi.fn(),
  enableAccount: vi.fn(),
  reactivateUserSubscription: vi.fn(),
  sendAccountCreatedEmail: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  updateAccount: mocks.updateAccount,
  updateUser: mocks.updateUser,
  getAccountsByUserId: mocks.getAccountsByUserId,
  acquireUserProvisioningLock: mocks.acquireUserProvisioningLock,
  releaseUserProvisioningLock: mocks.releaseUserProvisioningLock,
  resolveActivationStatusForRow: mocks.resolveActivationStatusForRow,
}))

vi.mock('@/lib/volumetrica', () => ({
  numericToSizeKey: vi.fn(),
  normalizeAccountStyle: vi.fn(),
  getAccountConfig: vi.fn(),
  getEvalExpiryDays: vi.fn(),
  accountMatchesRuleId: vi.fn(),
  AccountStatus: {
    INITIALIZED: 0,
    ENABLED: 1,
  },
  createUser: mocks.createUser,
  getAccountsByUserId: mocks.getAccountsByVolUserId,
  getAccount: mocks.getAccount,
  createTradingAccount: mocks.createTradingAccount,
  enableAccount: mocks.enableAccount,
  reactivateUserSubscription: mocks.reactivateUserSubscription,
}))

vi.mock('@/lib/email', () => ({
  sendAccountCreatedEmail: mocks.sendAccountCreatedEmail,
  sendFundedAccountActivatedEmail: mocks.sendFundedAccountActivatedEmail,
}))

vi.mock('@/lib/accountRules', () => ({
  classifyAccountGeneration: vi.fn(),
}))

import { POST } from '@/app/api/admin/accounts/retry-provisioning/route'
import * as volumetrica from '@/lib/volumetrica'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}

function request(accountId = 'account-1'): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/accounts/retry-provisioning',
    {
      method: 'POST',
      headers: {
        cookie: 'token=valid-admin-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ accountId }),
    },
  )
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: 'account-1',
    userId: 'user-1',
    provider: 'volumetrica',
    volumetricaAccountId: 'vol-real-1',
    externalAccountId: null,
    externalUserId: null,
    accountType: 'evaluation',
    accountSize: 50_000,
    status: 'provisioning',
    provisioningStatus: 'failed',
    billingStyle: 'standard',
    accountStyle: 'track',
    createdAt: '2026-07-31T00:00:00.000Z',
    updatedAt: '2026-07-31T00:00:00.000Z',
    ...overrides,
  }
}

function expectNoProvisioningSink(): void {
  expect(mocks.getUserById).toHaveBeenCalledTimes(1)
  expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)
  expect(mocks.acquireUserProvisioningLock).not.toHaveBeenCalled()
  expect(mocks.releaseUserProvisioningLock).not.toHaveBeenCalled()
  expect(mocks.createUser).not.toHaveBeenCalled()
  expect(mocks.getAccountsByVolUserId).not.toHaveBeenCalled()
  expect(mocks.getAccount).not.toHaveBeenCalled()
  expect(mocks.createTradingAccount).not.toHaveBeenCalled()
  expect(mocks.enableAccount).not.toHaveBeenCalled()
  expect(mocks.reactivateUserSubscription).not.toHaveBeenCalled()
  expect(mocks.updateAccount).not.toHaveBeenCalled()
  expect(mocks.updateUser).not.toHaveBeenCalled()
  expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockResolvedValue(ADMIN)
  mocks.getAccountById.mockResolvedValue(account())
})

describe('admin provisioning retry account-link boundary', () => {
  it('refuses a nonpending Vol identity before owner, lock, vendor, or local writes', async () => {
    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error:
        'Provisioning retry refused because this account no longer has the '
        + 'exact pending vendor placeholder. Use dry-run repair diagnostics; '
        + 'no account link was changed.',
      code: 'provisioning_retry_source_not_pending',
    })
    expect(mocks.getAccountById).toHaveBeenCalledWith('account-1')
    expectNoProvisioningSink()
  })

  it('preserves provider denial before the pending-link source guard', async () => {
    mocks.getAccountById.mockResolvedValue(account({
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:red0001',
      externalAccountId: 'red0001',
      externalUserId: 'rithmic-user-1',
    }))

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    })
    expectNoProvisioningSink()
  })

  it('refuses to resurrect a terminal account still carrying the pending placeholder', async () => {

    mocks.getAccountById.mockResolvedValue(account({
      volumetricaAccountId: 'pending',
      provisioningStatus: 'completed',
      status: 'cancelled',
    }))

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'provisioning_retry_source_terminal_status',
    })
    expectNoProvisioningSink()
  })

  it('repairs the legacy decoupled class: provisioning_status=completed with the literal pending placeholder', async () => {

    const legacyRow = account({
      volumetricaAccountId: 'pending',
      provisioningStatus: 'completed',
      status: 'active',
      createdAt: '2026-04-01T00:00:00.000Z',
    })
    const trader = {
      id: 'user-1',
      email: 'trader@pilot.test',
      name: 'Trader',
      surname: 'One',
      volumetricaUserId: 'vol-user-9',
      volumetricaPassword: 'vol-pass',
      platform: 0,
    }
    mocks.getAccountById.mockResolvedValue(legacyRow)
    mocks.getUserById.mockImplementation(async (id: string) =>
      id === ADMIN.id ? ADMIN : trader,
    )
    mocks.acquireUserProvisioningLock.mockResolvedValue(true)
    mocks.releaseUserProvisioningLock.mockResolvedValue(undefined)
    mocks.getAccountsByUserId.mockResolvedValue([])
    mocks.getAccountsByVolUserId.mockResolvedValue({ success: true, data: [] })
    mocks.createTradingAccount.mockResolvedValue({ success: true, data: { accountId: 'vol-new-7' } })
    mocks.enableAccount.mockResolvedValue({ success: true })
    mocks.reactivateUserSubscription.mockResolvedValue({ success: true })
    mocks.resolveActivationStatusForRow.mockResolvedValue('awaiting_agreement')
    mocks.sendAccountCreatedEmail.mockResolvedValue(undefined)
    vi.mocked(volumetrica.getAccountConfig).mockReturnValue({
      size: 50_000,
      maxDrawdown: 2_000,
      description: 'Evaluation - $50K',
      evalRuleId: 'rule-eval-50k',
      fundedRuleId: 'rule-funded-50k',
    } as any)
    vi.mocked(volumetrica.getEvalExpiryDays).mockReturnValue(25)

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      success: true,
      volumetricaAccountId: 'vol-new-7',
      message: 'Account provisioned successfully',
    })
    expect(mocks.acquireUserProvisioningLock).toHaveBeenCalledWith('user-1')
    expect(mocks.releaseUserProvisioningLock).toHaveBeenCalledWith('user-1')

    expect(mocks.getAccountsByVolUserId).toHaveBeenCalledWith('vol-user-9')
    expect(mocks.createTradingAccount).toHaveBeenCalledTimes(1)
    expect(mocks.updateAccount).toHaveBeenCalledWith('account-1', {
      volumetricaAccountId: 'vol-new-7',
      status: 'awaiting_agreement',
      provisioningStatus: 'completed',
      provisioningError: undefined,
    })
  })

  it('rejects a stale pending snapshot when another flow links the account before lock admission completes', async () => {
    mocks.getAccountById
      .mockResolvedValueOnce(account({
        volumetricaAccountId: 'pending',
      }))
      .mockResolvedValueOnce(account({
        volumetricaAccountId: 'vol-winner-1',
        provisioningStatus: 'completed',
        status: 'awaiting_agreement',
      }))
    mocks.acquireUserProvisioningLock.mockResolvedValue(true)
    mocks.releaseUserProvisioningLock.mockResolvedValue(undefined)

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error:
        'Provisioning retry source changed while waiting for its lock; '
        + 'refresh before retrying. No account link was changed.',
      code: 'provisioning_retry_source_changed',
    })
    expect(mocks.getAccountById).toHaveBeenCalledTimes(2)
    expect(mocks.acquireUserProvisioningLock).toHaveBeenCalledWith('user-1')
    expect(mocks.releaseUserProvisioningLock).toHaveBeenCalledWith('user-1')
    expect(mocks.getUserById).toHaveBeenCalledTimes(1)
    expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)
    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.getAccountsByVolUserId).not.toHaveBeenCalled()
    expect(mocks.createTradingAccount).not.toHaveBeenCalled()
    expect(mocks.enableAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })
})
