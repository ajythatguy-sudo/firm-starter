import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  ensureSchema: vi.fn(),
  getAccountById: vi.fn(),
  setWealthchartsAccountStatusExact: vi.fn(),
  deactivateWealthchartsSeatIfIdle: vi.fn(),
  reactivateWealthchartsSeatIfActive: vi.fn(),
  refreshUserBillingState: vi.fn(),
  clearWealthchartsBlowupLatch: vi.fn(),
  markWealthchartsEnableReconciled: vi.fn(),
  markWealthchartsAccountVendorDisabledLocally: vi.fn(),
  logWebhook: vi.fn(),
  setAccountCycleStartedAt: vi.fn(),
  modifyWcAccountWithLeaseHeld: vi.fn(),
  applyWcAccountChangesWithLeaseHeld: vi.fn(),
  withLease: vi.fn(),
}))

vi.mock('@/lib/admin-auth', () => ({ requireAdmin: mocks.requireAdmin }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getAccountById: mocks.getAccountById,
  setWealthchartsAccountStatusExact: mocks.setWealthchartsAccountStatusExact,
  deactivateWealthchartsSeatIfIdle: mocks.deactivateWealthchartsSeatIfIdle,
  reactivateWealthchartsSeatIfActive: mocks.reactivateWealthchartsSeatIfActive,
  refreshUserBillingState: mocks.refreshUserBillingState,
  clearWealthchartsBlowupLatch: mocks.clearWealthchartsBlowupLatch,
  markWealthchartsEnableReconciled: mocks.markWealthchartsEnableReconciled,
  markWealthchartsAccountVendorDisabledLocally: mocks.markWealthchartsAccountVendorDisabledLocally,
  logWebhook: mocks.logWebhook,
  setAccountCycleStartedAt: mocks.setAccountCycleStartedAt,
}))
vi.mock('@/lib/wealthcharts', () => ({
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccountWithLeaseHeld,
  applyWcAccountChangesWithLeaseHeld: mocks.applyWcAccountChangesWithLeaseHeld,
  liquidateWcAccount: vi.fn(),
  setWcLiquidateOnly: vi.fn(),
  wcEquityRun: vi.fn(),
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withLease,
}))
vi.mock('@/lib/wealthcharts-seat-state', () => ({
  wealthchartsProviderAccountStatusForLocalWinner: () => 'enabled',
}))

import { POST } from '@/app/api/admin/wealthcharts/account-op/route'

function account(accountType: 'evaluation' | 'funded', status = 'disabled') {
  return {
    id: `acc_${accountType}`,
    userId: 'user-1',
    provider: 'wealthcharts',
    accountType,
    externalAccountId: 'WC-1',
    externalUserId: 'pf-user-1',
    status,
  }
}

async function post(body: Record<string, unknown>) {
  return POST(
    new NextRequest('https://pilot.test/api/admin/wealthcharts/account-op', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAdmin.mockResolvedValue({ user: { id: 'admin-1', email: 'admin@pilot.test' } })
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.withLease.mockImplementation(async (_id: string, work: () => Promise<unknown>) => work())
  mocks.modifyWcAccountWithLeaseHeld.mockResolvedValue({ success: true, status: 200, message: 'ok' })
  mocks.setWealthchartsAccountStatusExact.mockResolvedValue(true)
  mocks.clearWealthchartsBlowupLatch.mockResolvedValue(undefined)
  mocks.markWealthchartsEnableReconciled.mockResolvedValue(undefined)
  mocks.markWealthchartsAccountVendorDisabledLocally.mockResolvedValue(undefined)
  mocks.reactivateWealthchartsSeatIfActive.mockResolvedValue(true)
  mocks.deactivateWealthchartsSeatIfIdle.mockResolvedValue(true)
  mocks.refreshUserBillingState.mockResolvedValue(undefined)
  mocks.setAccountCycleStartedAt.mockResolvedValue(undefined)
  mocks.logWebhook.mockResolvedValue(undefined)
})

describe('admin wealthcharts/account-op status=enabled', () => {
  it('restarts the 25-day clock when an EVALUATION is re-enabled', async () => {
    mocks.getAccountById.mockResolvedValue(account('evaluation'))

    const res = await post({ accountId: 'acc_evaluation', op: 'status', accountStatus: 'enabled' })

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, op: 'status', evalClockRestarted: true })
    expect(mocks.setWealthchartsAccountStatusExact).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acc_evaluation', expectedStatus: 'disabled', nextStatus: 'active' }),
    )
    expect(mocks.setAccountCycleStartedAt).toHaveBeenCalledTimes(1)
    expect(mocks.setAccountCycleStartedAt).toHaveBeenCalledWith('acc_evaluation')

    const cas = mocks.setWealthchartsAccountStatusExact.mock.invocationCallOrder[0]
    const stamp = mocks.setAccountCycleStartedAt.mock.invocationCallOrder[0]
    expect(stamp).toBeGreaterThan(cas)
  })

  it('leaves a FUNDED account\'s payout-cycle anchor alone', async () => {
    mocks.getAccountById.mockResolvedValue(account('funded'))

    const res = await post({ accountId: 'acc_funded', op: 'status', accountStatus: 'enabled' })

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, evalClockRestarted: false })
    expect(mocks.setAccountCycleStartedAt).not.toHaveBeenCalled()
  })

  it('does not stamp when the local CAS to active loses', async () => {
    mocks.getAccountById.mockResolvedValue(account('evaluation'))
    mocks.setWealthchartsAccountStatusExact.mockResolvedValue(false)
    mocks.applyWcAccountChangesWithLeaseHeld.mockResolvedValue({ ok: true })

    const res = await post({ accountId: 'acc_evaluation', op: 'status', accountStatus: 'enabled' })

    expect(res.status).not.toBe(200)
    expect(mocks.setAccountCycleStartedAt).not.toHaveBeenCalled()
  })

  it('never stamps on a disable', async () => {
    mocks.getAccountById.mockResolvedValue(account('evaluation', 'active'))

    const res = await post({ accountId: 'acc_evaluation', op: 'status', accountStatus: 'disabled' })

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, evalClockRestarted: false })
    expect(mocks.setAccountCycleStartedAt).not.toHaveBeenCalled()
  })
})
