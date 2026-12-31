import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAccount: vi.fn(),
  clearLatch: vi.fn(),
  consume: vi.fn(),
  markConfirmed: vi.fn(),
  finalize: vi.fn(),
  getVendor: vi.fn(),
  modify: vi.fn(),
  riskFields: vi.fn(),
  equity: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getAccountByIdStrict: mocks.getAccount,
  clearWealthchartsBlowupLatch: mocks.clearLatch,
  consumeWealthchartsResetEligibilityAndReactivateExact: mocks.consume,
  markWealthchartsPaidResetProviderConfirmedExact: mocks.markConfirmed,
  finalizeWealthchartsPaidResetIntentExact: mocks.finalize,
}))
vi.mock('@/lib/wealthcharts', () => ({

  applyWcAccountChangesWithLeaseHeld: async (id: string, changes: any) => {
    const before = await mocks.getVendor(id)
    if (
      before?.success !== true
      || String(before?.data?.account_id ?? '').trim() !== id
    ) {
      return { ok: false, error: `WC state read ${before?.status}: ${before?.message}` }
    }
    const applied = await mocks.modify(id, changes)
    if (applied?.success !== true) {
      return { ok: false, error: `WC apply ${applied?.status}: ${applied?.message}` }
    }
    await Promise.resolve(mocks.getVendor(id)).catch(() => null)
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
  getWcAccount: mocks.getVendor,
  modifyWcAccountWithLeaseHeld: mocks.modify,
  wcAccountRiskFields: mocks.riskFields,
  wcEquityRunSetWithLeaseHeld: mocks.equity,
}))

import { reconcileWealthchartsPaidResetIntentWithLeaseHeld } from '@/lib/wealthcharts-paid-reset-reconcile'

const intent = {
  id: 'wcr-ref-1',
  accountId: 'acct-1',
  userId: 'user-1',
  externalAccountId: 'WC-1',
  externalUserId: 'pf-user-1',
  targetBalance: 50_000,
  resetCountBefore: 0,
  state: 'pending_provider' as const,
}
const failed = {
  id: intent.accountId,
  userId: intent.userId,
  provider: 'wealthcharts',
  externalAccountId: intent.externalAccountId,
  externalUserId: intent.externalUserId,
  volumetricaAccountId: `wealthcharts:${intent.externalAccountId}`,
  accountType: 'evaluation',
  accountSize: intent.targetBalance,
  accountStyle: 'track',
  billingStyle: 'standard',
  createdAt: '2026-08-01T00:00:00.000Z',
  status: 'failed',
  resetCount: 0,
}
const vendor = (status: string, balance = intent.targetBalance) => ({
  success: true,
  status: 200,
  data: {
    account_id: intent.externalAccountId,
    status,
    current_balance: balance,
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAccount.mockResolvedValue(failed)
  mocks.riskFields.mockReturnValue({ accountStatus: 'enabled', initialBalance: 50_000 })
  mocks.modify.mockResolvedValue({ success: true, status: 200 })
  mocks.equity.mockResolvedValue({ success: true, status: 200 })
  mocks.getVendor.mockResolvedValue(vendor('enabled'))
  mocks.markConfirmed.mockResolvedValue(true)
  mocks.clearLatch.mockResolvedValue(undefined)
  mocks.consume.mockResolvedValue({ ...failed, status: 'active', resetCount: 1 })
  mocks.finalize.mockResolvedValue(true)
})

describe('durable WealthCharts paid-reset recovery', () => {
  it('actively replays risk and equity for pending_provider before completing', async () => {
    await expect(
      reconcileWealthchartsPaidResetIntentWithLeaseHeld(intent),
    ).resolves.toEqual({ kind: 'completed' })

    expect(mocks.modify).toHaveBeenNthCalledWith(1, intent.externalAccountId, {
      accountStatus: 'enabled',
      initialBalance: 50_000,
    })
    expect(mocks.equity).toHaveBeenCalledWith(
      intent.externalAccountId,
      intent.targetBalance,
    )
    expect(mocks.markConfirmed.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.clearLatch.mock.invocationCallOrder[0])
    expect(mocks.clearLatch.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.consume.mock.invocationCallOrder[0])
    expect(mocks.finalize).toHaveBeenCalledWith(intent, 'completed')
  })

  it('contains once when the exact local CAS loses without a live winner', async () => {
    mocks.consume.mockResolvedValue(null)
    mocks.getVendor
      .mockResolvedValueOnce(vendor('enabled'))
      .mockResolvedValueOnce(vendor('enabled'))
      .mockResolvedValueOnce(vendor('disabled'))

    await expect(
      reconcileWealthchartsPaidResetIntentWithLeaseHeld({
        ...intent,
        state: 'provider_confirmed',
      }),
    ).resolves.toEqual({ kind: 'contained' })

    expect(mocks.consume).toHaveBeenCalledTimes(1)
    expect(mocks.modify).toHaveBeenCalledTimes(1)
    expect(mocks.modify).toHaveBeenCalledWith(intent.externalAccountId, {
      accountStatus: 'disabled',
    })
    expect(mocks.finalize).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: intent.id }),
      'contained',
      expect.stringContaining('local reset CAS lost'),
    )
  })

  it('does not promote coincidental enabled/balance state when risk replay is refused', async () => {

    mocks.modify
      .mockResolvedValueOnce({ success: false, status: 400, message: 'rejected' })
      .mockResolvedValueOnce({ success: true, status: 200 })
    mocks.getVendor
      .mockResolvedValueOnce(vendor('enabled'))
      .mockResolvedValueOnce(vendor('disabled'))

    await expect(
      reconcileWealthchartsPaidResetIntentWithLeaseHeld(intent),
    ).resolves.toEqual({ kind: 'contained' })

    expect(mocks.equity).not.toHaveBeenCalled()
    expect(mocks.markConfirmed).not.toHaveBeenCalled()
    expect(mocks.modify).toHaveBeenNthCalledWith(2, intent.externalAccountId, {
      accountStatus: 'disabled',
    })
  })

  it('retries instead of containing when the risk replay gets no definitive answer', async () => {

    mocks.modify.mockResolvedValueOnce({ success: false, status: 503, message: 'bad gateway' })

    await expect(
      reconcileWealthchartsPaidResetIntentWithLeaseHeld(intent),
    ).resolves.toEqual({ kind: 'retry', reason: 'vendor_write_unreadable' })

    expect(mocks.modify).toHaveBeenCalledTimes(1)
    expect(mocks.equity).not.toHaveBeenCalled()
    expect(mocks.markConfirmed).not.toHaveBeenCalled()
    expect(mocks.finalize).not.toHaveBeenCalled()
  })

  it('retries instead of containing when the equity set gets no definitive answer', async () => {
    mocks.equity.mockResolvedValueOnce({ success: false, status: 0, message: 'timed out' })

    await expect(
      reconcileWealthchartsPaidResetIntentWithLeaseHeld(intent),
    ).resolves.toEqual({ kind: 'retry', reason: 'vendor_write_unreadable' })

    expect(mocks.modify).toHaveBeenCalledTimes(1)
    expect(mocks.markConfirmed).not.toHaveBeenCalled()
    expect(mocks.finalize).not.toHaveBeenCalled()
  })

  it('requires latch clearance and disables instead of committing stale evidence', async () => {
    mocks.clearLatch.mockRejectedValue(new Error('redis unavailable'))
    mocks.getVendor
      .mockResolvedValueOnce(vendor('enabled'))
      .mockResolvedValueOnce(vendor('enabled'))
      .mockResolvedValueOnce(vendor('disabled'))

    await expect(
      reconcileWealthchartsPaidResetIntentWithLeaseHeld({
        ...intent,
        state: 'provider_confirmed',
      }),
    ).resolves.toEqual({ kind: 'contained' })

    expect(mocks.consume).not.toHaveBeenCalled()
    expect(mocks.modify).toHaveBeenCalledWith(intent.externalAccountId, {
      accountStatus: 'disabled',
    })
  })
})
