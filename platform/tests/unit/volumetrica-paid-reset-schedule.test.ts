import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getUser: vi.fn(),
  consumeReset: vi.fn(),
  createPayment: vi.fn(),
  reset: vi.fn(),
  schedule: vi.fn(),
  expiryDays: vi.fn(),
  waitUntil: vi.fn(),
  charge: vi.fn(),
}))

vi.mock('@vercel/functions', () => ({ waitUntil: mocks.waitUntil }))
vi.mock('@/lib/auth', () => ({ verifyToken: () => ({ userId: 'user-1' }) }))
vi.mock('@/lib/db', () => ({
  ensureSchema: async () => {},
  getAccountById: mocks.getAccount,
  getUserById: mocks.getUser,
  consumeResetEligibilityAndReactivate: mocks.consumeReset,
  createPayment: mocks.createPayment,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: async () => null,
  chargeCooldownActive: async () => null,
  claimChargeDup: async () => null,
}))
vi.mock('@/lib/charge-budget', () => ({ chargeBudgetGuard: async () => null }))
vi.mock('@/lib/turnstile', () => ({ clientIpFrom: () => '127.0.0.1' }))
vi.mock('@/lib/authnet', () => ({ chargeWithNonce: mocks.charge }))
vi.mock('@/lib/stripe', () => ({ getResetPriceUsd: () => 100 }))
vi.mock('@/lib/accountRules', () => ({ isLegacyAccount: () => false, MAX_RESETS_PER_ACCOUNT: 3 }))
vi.mock('@/lib/volumetrica', () => ({
  resetTradingAccount: mocks.reset,
  changeAccountSchedule: mocks.schedule,
  getEvalExpiryDays: mocks.expiryDays,
}))
vi.mock('@/lib/email', () => ({ sendAccountResetEmail: async () => {} }))
vi.mock('@/lib/cache', () => ({ cache: { del: async () => {} } }))
vi.mock('@/lib/card-fraud-screen', () => ({ screenChargeForFraud: async () => {} }))
vi.mock('@/lib/wealthcharts-seat-state', () => ({
  wealthchartsProviderAccountStatusForLocalWinner: () => null,
}))
vi.mock('@/lib/account-provider-attribution', () => ({
  resolveStoredAccountProvider: () => ({ kind: 'resolved', provider: 'volumetrica' }),
}))

import { POST } from '@/app/api/accounts/[accountId]/reset/start/route'

const account = {
  id: 'vol-reset-1',
  userId: 'user-1',
  provider: 'volumetrica',
  volumetricaAccountId: '92ac038b-9be1-4390-9493-eb530e7b6e2d',
  volumetricaUserId: 'vol-user-1',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'standard',
  status: 'failed',
  resetCount: 0,
  resetEligibleUntil: '2099-01-01T00:00:00.000Z',
  createdAt: '2026-08-01T00:00:00.000Z',
}
const cycleStartedAt = '2026-09-14T19:00:00.000Z'

async function run() {
  return POST(new NextRequest(`https://pilot.test/api/accounts/${account.id}/reset/start`, {
    method: 'POST',
    headers: { cookie: 'token=valid', 'content-type': 'application/json' },
    body: JSON.stringify({ dataDescriptor: 'COMMON.ACCEPT.INAPP.PAYMENT', dataValue: 'opaque-token' }),
  }), { params: { accountId: account.id } })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.getAccount.mockResolvedValue(account)
  mocks.getUser.mockResolvedValue({ id: 'user-1', email: 'reset@example.test', name: 'Reset' })
  mocks.charge.mockResolvedValue({ transId: 'txn-1', responseCode: '1', authCode: 'ok' })
  mocks.reset.mockResolvedValue({ success: true })
  mocks.consumeReset.mockResolvedValue({ ...account, status: 'active', resetCount: 1, cycleStartedAt })
  mocks.createPayment.mockResolvedValue(undefined)
  mocks.schedule.mockResolvedValue({ success: true })
  mocks.expiryDays.mockReturnValue(25)
})

afterEach(() => vi.restoreAllMocks())

describe('Volumetrica paid-reset schedule extension', () => {
  it('responds after durable reset completion while a slow schedule request is still pending', async () => {
    let finish!: (value: { success: boolean }) => void
    mocks.schedule.mockReturnValue(new Promise(resolve => { finish = resolve }))

    try {
      const response = await run()
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({ success: true, status: 'reset' })
      expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({ status: 'succeeded' }))
      expect(mocks.consumeReset.mock.invocationCallOrder[0]).toBeLessThan(mocks.schedule.mock.invocationCallOrder[0])
      expect(mocks.createPayment.mock.invocationCallOrder[0]).toBeLessThan(mocks.schedule.mock.invocationCallOrder[0])
      expect(mocks.schedule).toHaveBeenCalledWith(
        account.volumetricaAccountId, undefined, '2026-10-09T19:00:00.000Z', { retries: 0 },
      )
      expect(mocks.waitUntil).toHaveBeenCalledTimes(2)
    } finally {
      finish?.({ success: true })
      await Promise.all(mocks.waitUntil.mock.calls.map(([promise]) => promise))
    }
  })

  it('logs schedule failure without converting a completed paid reset into a retryable error', async () => {
    mocks.schedule.mockResolvedValue({ success: false, message: 'upstream timeout' })
    const response = await run()
    await Promise.all(mocks.waitUntil.mock.calls.map(([promise]) => promise))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ status: 'reset' })
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('admin schedule follow-up required'))
  })

  it('does not extend the vendor schedule when local reset completion failed', async () => {
    mocks.consumeReset.mockResolvedValue(null)
    const response = await run()

    expect(response.status).toBe(502)
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({ status: 'vol_pending' }))
    expect(mocks.schedule).not.toHaveBeenCalled()
  })

  it('does not extend the vendor schedule when the provider reset failed', async () => {
    mocks.reset.mockResolvedValue({ success: false, message: 'reset failed' })
    const response = await run()

    expect(response.status).toBe(502)
    expect(mocks.consumeReset).not.toHaveBeenCalled()
    expect(mocks.schedule).not.toHaveBeenCalled()
  })

  it('does not add an evaluation end date to funded accounts', async () => {
    mocks.getAccount.mockResolvedValue({ ...account, accountType: 'funded' })
    const response = await run()

    expect(response.status).toBe(200)
    expect(mocks.schedule).not.toHaveBeenCalled()
  })

  it('respects a disabled vendor expiry setting', async () => {
    mocks.expiryDays.mockReturnValue(0)
    const response = await run()

    expect(response.status).toBe(200)
    expect(mocks.schedule).not.toHaveBeenCalled()
  })
})
