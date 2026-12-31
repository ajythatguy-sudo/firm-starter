import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  ensureBillingColumns: vi.fn(),
  refreshStrict: vi.fn(),
  sqlTag: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({
  verifyCronAuth: mocks.verifyCronAuth,
}))
vi.mock('@/lib/db', () => ({
  ensureBillingColumns: mocks.ensureBillingColumns,
  refreshExactVolumetricaBillingStateStrict: mocks.refreshStrict,
}))
vi.mock('@vercel/postgres', () => ({
  sql: Object.assign(mocks.sqlTag, { query: vi.fn() }),
}))

import { GET } from '@/app/api/cron/expire-subscriptions/route'

const request = new Request(
  'http://localhost/api/cron/expire-subscriptions',
  { headers: { authorization: 'Bearer test-secret' } },
) as any

const originalCronSecret = process.env.CRON_SECRET

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-secret'
  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.ensureBillingColumns.mockResolvedValue(undefined)
  mocks.sqlTag.mockResolvedValue({ rows: [] })
})

afterEach(() => {
  if (originalCronSecret === undefined) delete process.env.CRON_SECRET
  else process.env.CRON_SECRET = originalCronSecret
})

describe('Vol subscription expiry provider isolation', () => {
  it('returns an empty success without calling the strict helper', async () => {
    const response = await GET(request)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      expired: 0,
      message: 'No expired subscriptions',
    })
    expect(mocks.refreshStrict).not.toHaveBeenCalled()
  })

  it('routes every selected exact owner through strict Vol-only refresh', async () => {
    mocks.sqlTag.mockResolvedValue({
      rows: [
        {
          id: 'user-expired',
          email: 'expired@example.test',
          volumetrica_user_id: 'vol-expired',
          subscription_status: 'expired',
        },
        {
          id: 'user-reactivate',
          email: 'active@example.test',
          volumetrica_user_id: 'vol-active',
          subscription_status: 'active',
        },
      ],
    })
    mocks.refreshStrict
      .mockResolvedValueOnce({
        status: 'expired',
        expiresAt: new Date('2026-07-01T00:00:00.000Z'),
        reactivated: false,
        deactivated: true,
      })
      .mockResolvedValueOnce({
        status: 'active',
        expiresAt: null,
        reactivated: true,
        deactivated: false,
      })

    const response = await GET(request)

    expect(mocks.refreshStrict).toHaveBeenNthCalledWith(
      1,
      'user-expired',
      'vol-expired',
      { verifyVendorState: 'inactive' },
    )
    expect(mocks.refreshStrict).toHaveBeenNthCalledWith(
      2,
      'user-reactivate',
      'vol-active',
      { verifyVendorState: 'active' },
    )
    await expect(response.json()).resolves.toMatchObject({
      expired: 1,
      stillActive: 1,
      failed: 0,
      total: 2,
    })
  })

  it('records strict inventory/vendor failure for retry', async () => {
    mocks.sqlTag.mockResolvedValue({
      rows: [{
        id: 'user-ambiguous',
        email: 'ambiguous@example.test',
        volumetrica_user_id: 'vol-ambiguous',
      }],
    })
    mocks.refreshStrict.mockRejectedValue(
      new Error('ambiguous billing inventory'),
    )

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      stillActive: 0,
      failed: 1,
      total: 1,
    })
  })

  it('fails a result that claims expiry without proven deactivation', async () => {
    mocks.sqlTag.mockResolvedValue({
      rows: [{
        id: 'user-unproven',
        email: 'unproven@example.test',
        volumetrica_user_id: 'vol-unproven',
      }],
    })
    mocks.refreshStrict.mockResolvedValue({
      status: 'expired',
      expiresAt: new Date('2026-07-01T00:00:00.000Z'),
      reactivated: false,
      deactivated: false,
    })

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      failed: 1,
    })
  })
})
