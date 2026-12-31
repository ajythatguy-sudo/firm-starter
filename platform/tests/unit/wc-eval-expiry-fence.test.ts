import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  sqlQuery: vi.fn(),
  ensureSchema: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  setWealthchartsAccountStatusExact: vi.fn(),
  getLatestWealthchartsSnapshot: vi.fn(),
  recordLifecycleEventForCycle: vi.fn(),
  getUserById: vi.fn(),
  deactivateSeat: vi.fn(),
  refreshBilling: vi.fn(),
  withAccountLease: vi.fn(),
  getWcAccount: vi.fn(),
  modifyWcAccountWithLeaseHeld: vi.fn(),
  sendEvaluationExpiredEmail: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))
vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.verifyCronAuth }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  setWealthchartsAccountStatusExact: mocks.setWealthchartsAccountStatusExact,
  getLatestWealthchartsSnapshot: mocks.getLatestWealthchartsSnapshot,
  recordLifecycleEventForCycle: mocks.recordLifecycleEventForCycle,
  getUserById: mocks.getUserById,
  deactivateWealthchartsSeatIfIdle: mocks.deactivateSeat,
  refreshUserBillingState: mocks.refreshBilling,
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withAccountLease,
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
    const applied = await mocks.modifyWcAccountWithLeaseHeld(id, changes)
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
  getWcAccount: mocks.getWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccountWithLeaseHeld,
}))
vi.mock('@/lib/email', () => ({
  sendEvaluationExpiredEmail: mocks.sendEvaluationExpiredEmail,
}))

import { GET } from '@/app/api/cron/wc-eval-expiry/route'

const candidate = {
  id: 'eval-1',
  external_account_id: 'WC-EVAL-1',
  external_user_id: 'pf-user-1',
  volumetrica_account_id: 'wealthcharts:WC-EVAL-1',
  user_id: 'user-1',
  account_size: 50_000,
  account_style: 'track',
  billing_style: 'monthly',
  status: 'active',

  lifespan_anchor: new Date('2026-08-20T18:05:49.655Z'),
}

const current = {
  id: 'eval-1',
  userId: 'user-1',
  provider: 'wealthcharts',
  accountType: 'evaluation',
  externalAccountId: 'WC-EVAL-1',
  externalUserId: 'pf-user-1',
  volumetricaAccountId: 'wealthcharts:WC-EVAL-1',
  accountSize: 50_000,
  accountStyle: 'track',
  status: 'active',
  createdAt: '2026-07-28T18:05:49.655Z',
  cycleStartedAt: candidate.lifespan_anchor.toISOString(),
}

function wcRead(status: string) {
  return {
    success: true,
    status: 200,
    message: 'found',
    data: {
      account_id: 'WC-EVAL-1',
      current_balance: 50_000,
      status,
    },
  }
}

async function runCron() {
  return GET(new NextRequest('https://pilot.test/api/cron/wc-eval-expiry'))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.sqlQuery.mockResolvedValue({ rows: [{ ...candidate }] })
  mocks.getLatestWealthchartsSnapshot.mockResolvedValue({
    externalAccountId: 'WC-EVAL-1',
    balance: 50_000,
    peakBalance: 50_000,
  })
  mocks.getAccountByIdStrict.mockResolvedValue({ ...current })
  mocks.withAccountLease.mockImplementation(async (
    _vendorAccountId: string,
    work: () => Promise<unknown>,
  ) => work())
  mocks.getWcAccount
    .mockResolvedValueOnce(wcRead('enabled'))
    .mockResolvedValueOnce(wcRead('disabled'))
  mocks.modifyWcAccountWithLeaseHeld.mockResolvedValue({
    success: true,
    status: 200,
    message: 'updated',
  })
  mocks.setWealthchartsAccountStatusExact.mockResolvedValue(true)
  mocks.recordLifecycleEventForCycle.mockResolvedValue({ fired: false })
  mocks.deactivateSeat.mockResolvedValue(true)
  mocks.refreshBilling.mockResolvedValue(undefined)
})

describe('WealthCharts evaluation-expiry mutation fence', () => {
  it('does not disable or email an evaluation restored while the batch waited for its lease', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...current,
      cycleStartedAt: new Date().toISOString(),
    })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      failed: [{ id: candidate.id, error: expect.stringContaining('evaluation cycle changed') }],
    })
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.setWealthchartsAccountStatusExact).not.toHaveBeenCalled()
    expect(mocks.recordLifecycleEventForCycle).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
  })

  it('keeps the final identity read, confirmed vendor disable, and local CAS in one lease', async () => {
    const order: string[] = []
    mocks.getLatestWealthchartsSnapshot
      .mockReset()
      .mockImplementationOnce(async () => {
        order.push('snapshot:prefilter')
        return {
          externalAccountId: 'WC-EVAL-1',
          balance: 50_000,
          peakBalance: 50_000,
        }
      })
      .mockImplementationOnce(async () => {
        order.push('snapshot:final')
        return {
          externalAccountId: 'WC-EVAL-1',
          balance: 50_000,
          peakBalance: 50_000,
        }
      })
    mocks.withAccountLease.mockImplementation(async (
      _vendorAccountId: string,
      work: () => Promise<unknown>,
    ) => {
      order.push('lease:start')
      const value = await work()
      order.push('lease:end')
      return value
    })
    mocks.getAccountByIdStrict.mockImplementation(async () => {
      order.push('local:read')
      return { ...current }
    })
    mocks.getWcAccount
      .mockReset()
      .mockImplementationOnce(async () => {
        order.push('vendor:read-before')
        return wcRead('enabled')
      })
      .mockImplementationOnce(async () => {
        order.push('vendor:read-after')
        return wcRead('disabled')
      })
    mocks.modifyWcAccountWithLeaseHeld.mockImplementation(async () => {
      order.push('vendor:disable')
      return { success: true, status: 200, message: 'updated' }
    })
    mocks.setWealthchartsAccountStatusExact.mockImplementation(async () => {
      order.push('local:cas')
      return true
    })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      scanned: 1,
      expired: 1,
      failed: [],
    })
    expect(mocks.withAccountLease).toHaveBeenCalledWith(
      'WC-EVAL-1',
      expect.any(Function),
    )
    expect(order).toEqual([
      'snapshot:prefilter',
      'lease:start',
      'local:read',
      'snapshot:final',
      'vendor:read-before',
      'vendor:disable',
      'vendor:read-after',
      'local:cas',
      'lease:end',
    ])
    expect(mocks.setWealthchartsAccountStatusExact).toHaveBeenCalledWith({
      accountId: 'eval-1',
      userId: 'user-1',
      externalAccountId: 'WC-EVAL-1',
      externalUserId: 'pf-user-1',
      expectedStatus: 'active',
      nextStatus: 'disabled',
    })
  })

  it('fails closed before provider work when the local identity or status drifts', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue({
      ...current,
      status: 'upgraded',
    })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      failed: [{ id: 'eval-1', error: expect.stringContaining('identity, status, or evaluation cycle changed') }],
    })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.setWealthchartsAccountStatusExact).not.toHaveBeenCalled()
  })

  it('rechecks the profit target under the lease and skips a newly passed eval', async () => {
    mocks.getLatestWealthchartsSnapshot
      .mockResolvedValueOnce({
        externalAccountId: 'WC-EVAL-1',
        balance: 50_000,
        peakBalance: 50_000,
      })
      .mockResolvedValueOnce({
        externalAccountId: 'WC-EVAL-1',
        balance: 53_000,
        peakBalance: 53_000,
      })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      skippedPassed: 1,
      failed: [],
    })
    expect(mocks.getAccountByIdStrict).toHaveBeenCalledOnce()
    expect(mocks.getLatestWealthchartsSnapshot).toHaveBeenCalledTimes(2)
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.setWealthchartsAccountStatusExact).not.toHaveBeenCalled()
  })

  it('fails closed when final in-lease balance evidence is unavailable', async () => {
    mocks.getLatestWealthchartsSnapshot
      .mockResolvedValueOnce({
        externalAccountId: 'WC-EVAL-1',
        balance: 50_000,
        peakBalance: 50_000,
      })
      .mockResolvedValueOnce(null)

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      failed: [{ id: 'eval-1', error: expect.stringContaining('evidence is unavailable') }],
    })
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.setWealthchartsAccountStatusExact).not.toHaveBeenCalled()
  })

  it('does not treat a generic 400 as an already-disabled result', async () => {
    mocks.getWcAccount
      .mockReset()
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('enabled'))
    mocks.modifyWcAccountWithLeaseHeld.mockResolvedValue({
      success: false,
      status: 400,
      message: 'invalid account request',
    })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      failed: [{ id: 'eval-1', error: 'WC apply 400: invalid account request' }],
    })
    expect(mocks.setWealthchartsAccountStatusExact).not.toHaveBeenCalled()
    expect(mocks.recordLifecycleEventForCycle).not.toHaveBeenCalled()
    expect(mocks.deactivateSeat).not.toHaveBeenCalled()
  })

  it('never accepts an ambiguous disable response, even when the follow-up read looks disabled', async () => {
    mocks.getWcAccount
      .mockReset()
      .mockResolvedValueOnce(wcRead('enabled'))
      .mockResolvedValueOnce(wcRead('disabled'))
    mocks.modifyWcAccountWithLeaseHeld.mockResolvedValue({
      success: false,
      status: 400,
      message: 'ambiguous request',
    })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      failed: [{ id: 'eval-1', error: expect.stringContaining('400') }],
    })
    expect(mocks.setWealthchartsAccountStatusExact).not.toHaveBeenCalled()
  })

  it('does not announce expiry or run seat cleanup after a zero-row local CAS', async () => {
    mocks.setWealthchartsAccountStatusExact.mockResolvedValue(false)

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({
      expired: 0,
      failed: [{ id: 'eval-1', error: expect.stringContaining('manual reconciliation') }],
    })
    expect(mocks.recordLifecycleEventForCycle).not.toHaveBeenCalled()
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
    expect(mocks.deactivateSeat).not.toHaveBeenCalled()
    expect(mocks.refreshBilling).not.toHaveBeenCalled()
  })
})

describe('WealthCharts evaluation-expiry — the 25-day window anchors on the CURRENT cycle', () => {
  it('selects candidates by the cycle anchor (paid reset / restore), never by created_at alone', async () => {
    await runCron()

    expect(mocks.sqlQuery).toHaveBeenCalledTimes(1)
    const [text, params] = mocks.sqlQuery.mock.calls[0]
    const sqlText = String(text)
    const anchor = 'GREATEST(COALESCE(cycle_started_at, created_at), created_at)'

    expect(sqlText).toContain(`${anchor} < NOW() - ($1 || ' days')::interval`)
    expect(sqlText).toContain(`ORDER BY ${anchor} ASC`)
    expect(sqlText).toContain(`${anchor} AS lifespan_anchor`)
    expect(sqlText).not.toMatch(/created_at < NOW\(\)/)
    expect(params).toEqual(['25'])
  })

  it('records the expiry against the cycle anchor and emails once per cycle', async () => {
    mocks.recordLifecycleEventForCycle.mockResolvedValue({ fired: true })
    mocks.getUserById.mockResolvedValue({ email: 'trader@example.com', name: 'Trader' })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({ expired: 1, failed: [] })
    expect(mocks.recordLifecycleEventForCycle).toHaveBeenCalledWith({
      accountId: 'eval-1',
      eventType: 'eval_expired',
      provider: 'wealthcharts',
      cycleStartedAt: '2026-08-20T18:05:49.655Z',
      payload: {
        handler: 'wc-eval-expiry',
        lifespanDays: 25,
        lifespanAnchor: '2026-08-20T18:05:49.655Z',
      },
    })
    expect(mocks.sendEvaluationExpiredEmail).toHaveBeenCalledTimes(1)
    expect(mocks.sendEvaluationExpiredEmail).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      'WC-EVAL-1',
      expect.objectContaining({ lifespanDays: 25, provider: 'wealthcharts' }),
    )
  })

  it('stays silent when the lifecycle row already belongs to this cycle (same-cycle re-run)', async () => {
    mocks.recordLifecycleEventForCycle.mockResolvedValue({ fired: false })

    const response = await runCron()

    await expect(response.json()).resolves.toMatchObject({ expired: 1 })
    expect(mocks.recordLifecycleEventForCycle).toHaveBeenCalledTimes(1)
    expect(mocks.sendEvaluationExpiredEmail).not.toHaveBeenCalled()
  })
})
