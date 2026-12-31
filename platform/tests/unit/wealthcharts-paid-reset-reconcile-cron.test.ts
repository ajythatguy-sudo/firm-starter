import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  schema: vi.fn(),
  list: vi.fn(),
  lease: vi.fn(),
  reconcile: vi.fn(),
  seat: vi.fn(),
  billing: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.auth }))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.schema,
  listPendingWealthchartsPaidResetIntents: mocks.list,
  reactivateWealthchartsSeatIfActive: mocks.seat,
  refreshUserBillingState: mocks.billing,
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.lease,
}))
vi.mock('@/lib/wealthcharts-paid-reset-reconcile', () => ({
  reconcileWealthchartsPaidResetIntentWithLeaseHeld: mocks.reconcile,
}))

import { GET } from '@/app/api/cron/wc-paid-reset-reconcile/route'

const intent = {
  id: 'wcr-1',
  accountId: 'acct-1',
  userId: 'user-1',
  externalAccountId: 'WC-1',
  externalUserId: 'pf-user-1',
  targetBalance: 50_000,
  resetCountBefore: 0,
  state: 'provider_confirmed',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockReturnValue(true)
  mocks.schema.mockResolvedValue(undefined)
  mocks.list.mockResolvedValue([intent])
  mocks.lease.mockImplementation(async (_id, work) => work())
  mocks.reconcile.mockResolvedValue({ kind: 'completed' })
  mocks.seat.mockResolvedValue(true)
  mocks.billing.mockResolvedValue(undefined)
})

describe('WealthCharts paid-reset recovery cron', () => {
  it('requires cron authentication', async () => {
    mocks.auth.mockReturnValue(false)
    const response = await GET(new NextRequest('https://pilot.test/api/cron/wc-paid-reset-reconcile'))
    expect(response.status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('drains each intent under its exact provider-account lease', async () => {
    const response = await GET(new NextRequest('https://pilot.test/api/cron/wc-paid-reset-reconcile'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      candidates: 1,
      outcomes: [{ id: intent.id, kind: 'completed' }],
    })
    expect(mocks.list).toHaveBeenCalledWith(25)
    expect(mocks.lease).toHaveBeenCalledWith(intent.externalAccountId, expect.any(Function))
    expect(mocks.reconcile).toHaveBeenCalledWith(intent)
    expect(mocks.seat).toHaveBeenCalledWith(intent.userId)
    expect(mocks.billing).toHaveBeenCalledWith(intent.userId)
  })

  it('keeps unresolved intents retryable when reconciliation throws', async () => {
    mocks.reconcile.mockRejectedValue(new Error('lease work failed'))
    const response = await GET(new NextRequest('https://pilot.test/api/cron/wc-paid-reset-reconcile'))
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      outcomes: [{ id: intent.id, kind: 'error', reason: 'lease work failed' }],
    })
    expect(mocks.seat).not.toHaveBeenCalled()
  })
})
