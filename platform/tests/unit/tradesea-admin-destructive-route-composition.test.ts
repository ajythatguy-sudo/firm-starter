import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  listAccountsByVolumetricaIdsStrict: vi.fn(),
  prepare: vi.fn(),
  record: vi.fn(),
  finalize: vi.fn(),
  classifyResult: vi.fn(),
  classifyError: vi.fn(),
  disableAccount: vi.fn(),
  disableAccountOnce: vi.fn(),
  deleteTradingAccount: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  listAccountsByVolumetricaIdsStrict:
    mocks.listAccountsByVolumetricaIdsStrict,
}))

vi.mock('@/lib/admin-account-destructive-operations', () => ({
  prepareExactAdminAccountOperationStrict: mocks.prepare,
  recordAdminAccountVendorOutcomeStrict: mocks.record,
  finalizeExactAdminAccountOperationStrict: mocks.finalize,
  classifyAdminAccountVendorResult: mocks.classifyResult,
  classifyAdminAccountVendorError: mocks.classifyError,
}))

vi.mock('@/lib/volumetrica', () => ({
  disableAccount: mocks.disableAccount,
  disableAccountOnce: mocks.disableAccountOnce,
  deleteTradingAccount: mocks.deleteTradingAccount,
}))

import {
  POST as cancelAccount,
} from '@/app/api/admin/accounts/cancel/route'
import {
  DELETE as retireAccount,
} from '@/app/api/admin/accounts/delete/route'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}

function storedTradeseaAccount() {
  return {
    id: 'account-tradesea-1',
    userId: 'trader-1',
    provider: 'tradesea',
    volumetricaAccountId: 'tradesea:red0001',
    externalAccountId: 'red0001',
    externalUserId: 'rithmic-user-1',
    accountType: 'funded',
    accountSize: 50_000,
    status: 'disabled',
    billingStyle: 'standard',
    accountStyle: 'track',
    fundedEvalAccountId: null,
    provisioningError: null,
    cycleStartedAt: null,
    splitBasisAt: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  }
}

function cancelRequest(): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/accounts/cancel',
    {
      method: 'POST',
      headers: {
        cookie: 'token=valid-admin-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        accountId: 'account-tradesea-1',
        reason: 'must remain provider fenced',
        disableInVol: true,
        force: true,
      }),
    },
  )
}

function retireRequest(): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/accounts/delete'
      + '?accountId=tradesea%3Ared0001',
    {
      method: 'DELETE',
      headers: {
        cookie: 'token=valid-admin-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        reason: 'must remain provider fenced',
        force: true,
      }),
    },
  )
}

function expectNoDestructiveSink(): void {
  expect(mocks.prepare).not.toHaveBeenCalled()
  expect(mocks.record).not.toHaveBeenCalled()
  expect(mocks.finalize).not.toHaveBeenCalled()
  expect(mocks.disableAccount).not.toHaveBeenCalled()
  expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
  expect(mocks.deleteTradingAccount).not.toHaveBeenCalled()
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockResolvedValue(ADMIN)
})

describe('real provider admission composed through destructive routes', () => {
  it('rejects a TradeSea cancellation before coordinator or Vol work', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue(
      storedTradeseaAccount(),
    )

    const response = await cancelAccount(cancelRequest())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    })
    expectNoDestructiveSink()
  })

  it('rejects a TradeSea retirement before coordinator or Vol work', async () => {
    mocks.listAccountsByVolumetricaIdsStrict.mockResolvedValue([
      storedTradeseaAccount(),
    ])

    const response = await retireAccount(retireRequest())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    })
    expectNoDestructiveSink()
  })

  it('rejects corrupt explicit-Vol attribution through the real seam', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...storedTradeseaAccount(),
      id: 'account-corrupt-1',
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-account-1',
    })

    const response = await cancelAccount(cancelRequest())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'account_provider_attribution_invalid',
    })
    expectNoDestructiveSink()
  })
})
