import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  listPending: vi.fn(),
  withLease: vi.fn(),
  reconcile: vi.fn(),
  reactivateSeat: vi.fn(),
  refreshBilling: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.verifyCronAuth }))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  reactivateWealthchartsSeatIfActive: mocks.reactivateSeat,
  refreshUserBillingState: mocks.refreshBilling,
}))
vi.mock('@/lib/support-wc-reactivation', () => ({
  listSupportWealthchartsPendingReactivationIntents: mocks.listPending,
  withSupportWealthchartsReactivationLease: mocks.withLease,
}))
vi.mock('@/lib/support-wc-reactivation-reconcile', () => ({
  reconcileSupportWealthchartsReactivationIntentUnderLease: mocks.reconcile,
}))

import { GET } from '@/app/api/cron/wc-support-reactivation-reconcile/route'

const candidate = {
  id: 'saa-recover-1',
  accountId: 'account-wc-1',
  externalAccountId: 'WC-100',
  userId: 'trader-1',
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.listPending.mockResolvedValue([candidate])
  mocks.reconcile.mockResolvedValue({ kind: 'recovered', status: 'active', bufferUsd: 1_100 })
  mocks.withLease.mockImplementation(async (_accountId: string, work: () => Promise<unknown>) => ({
    acquired: true,
    value: await work(),
  }))
  mocks.reactivateSeat.mockResolvedValue(true)
  mocks.refreshBilling.mockResolvedValue(undefined)
})

describe('WC support reactivation recovery cron', () => {
  it('requires cron authentication', async () => {
    mocks.verifyCronAuth.mockReturnValue(false)
    const response = await GET(new NextRequest('https://pilot.test/api/cron/wc-support-reactivation-reconcile'))
    expect(response.status).toBe(401)
    expect(mocks.listPending).not.toHaveBeenCalled()
  })

  it('drains each durable intent under the exact vendor-account lease', async () => {
    const response = await GET(new NextRequest('https://pilot.test/api/cron/wc-support-reactivation-reconcile'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      candidates: 1,
      outcomes: [{ id: candidate.id, accountId: candidate.accountId, kind: 'recovered' }],
    })
    expect(mocks.listPending).toHaveBeenCalledWith(25)
    expect(mocks.withLease).toHaveBeenCalledWith(
      candidate.externalAccountId,
      expect.any(Function),
    )
    expect(mocks.reconcile).toHaveBeenCalledWith(candidate)
    expect(mocks.reactivateSeat).toHaveBeenCalledWith(candidate.userId)
  })

  it('leaves a leased intent for the next tick without touching it concurrently', async () => {
    mocks.withLease.mockResolvedValue({ acquired: false })
    const response = await GET(new NextRequest('https://pilot.test/api/cron/wc-support-reactivation-reconcile'))
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      outcomes: [{ id: candidate.id, kind: 'leased_elsewhere' }],
    })
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })
})
