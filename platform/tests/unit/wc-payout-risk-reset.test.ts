import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ensureSchema: vi.fn(),
  assertV2Schema: vi.fn(),
  armV2Execution: vi.fn(),
  getAccountById: vi.fn(),
  getWcAccount: vi.fn(),
  modifyWcAccountWithLeaseHeld: vi.fn(),
  withAccountLease: vi.fn(),
  loadBotConfig: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertWcPayoutRiskResetV2SchemaReady: mocks.assertV2Schema,
  armWcPayoutRiskResetV2Execution: mocks.armV2Execution,
  getAccountById: mocks.getAccountById,
}))
vi.mock('@/lib/wealthcharts', async (importOriginal) => ({
  ...(await importOriginal() as any),
  getWcAccount: mocks.getWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccountWithLeaseHeld,
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withAccountLease,
}))
vi.mock('@/lib/claude-config', () => ({ loadBotConfig: mocks.loadBotConfig }))

import {
  ensureWealthchartsPaidRiskReset,
  wcPaidRiskResetChanges,
} from '@/lib/wealthcharts-payout-risk-reset'
import { wcAccountRiskFields } from '@/lib/wealthcharts'

const claimRow = {
  payout_id: 'payout-wc-1',
  account_id: 'account-wc-1',
  external_account_id: 'wcf-123',
  reset_generation: 3,
  reset_balance: '52340.50',
  reset_claimed_at: '2026-08-13T00:00:01.000Z',
  equity_status: 'v2_pending',
}

const gasAccount = {
  id: 'account-wc-1',
  userId: 'user-1',
  provider: 'wealthcharts',
  externalAccountId: 'wcf-123',
  accountType: 'funded',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'monthly',
  createdAt: '2026-06-01T00:00:00.000Z',
}

const electricAccount = {
  ...gasAccount,
  accountStyle: 'street',
  billingStyle: 'standard',
}

const gasRisk = wcAccountRiskFields(50_000, 'track', 'funded', {
  billingStyle: 'monthly', createdAt: gasAccount.createdAt,
})
const electricRisk = wcAccountRiskFields(50_000, 'street', 'funded', {
  billingStyle: 'standard', createdAt: electricAccount.createdAt,
})

const routeQueries = (impl: {
  claim?: any[]
  submitted?: any[]
  preExecutionReason?: string | null
  boundaryReason?: string | null
}) => {
  mocks.query.mockImplementation(async (text: string) => {
    if (text.includes('Phase-A WealthCharts reset predates')) {
      const reason = impl.preExecutionReason ?? null
      return {
        rows: reason == null ? [] : [{ reason }],
        rowCount: reason == null ? 0 : 1,
      }
    }
    if (text.includes('WITH candidate AS')) {
      return { rows: impl.claim ?? [] }
    }
    if (text.includes('END AS reason')) {
      return { rows: [{ reason: impl.boundaryReason ?? null }], rowCount: 1 }
    }
    if (text.includes('INSERT INTO wc_payout_risk_reset_attempts')) {
      return { rows: [{ id: 1 }], rowCount: 1 }
    }
    if (text.includes("state = 'v2_call_started'")) {
      return { rows: [{ id: 1 }], rowCount: 1 }
    }
    if (text.includes('UPDATE wc_payout_risk_reset_attempts')) {
      return { rows: [{ id: 1 }], rowCount: 1 }
    }
    if (text.includes("wc_risk_reset_status = 'v2_retryable'")) {
      return { rows: [{ id: 'payout-wc-1' }], rowCount: 1 }
    }

    if (text.includes('wc_risk_reset_status = $3::text')) {
      return { rows: impl.submitted ?? [] }
    }
    if (text.includes("wc_risk_reset_status = 'v2_needs_review'")) {
      return { rows: [{ id: 'payout-wc-1' }], rowCount: 1 }
    }
    if (text.includes("wc_risk_reset_status = 'submitted'")) {
      return { rows: impl.submitted ?? [] }
    }
    return { rows: [] }
  })
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.assertV2Schema.mockResolvedValue(undefined)
  mocks.armV2Execution.mockResolvedValue('2026-08-13T00:00:00.000Z')
  mocks.getWcAccount.mockResolvedValue({
    success: true,
    status: 200,
    data: { account_id: 'wcf-123', current_balance: 52_340.5, status: 'enabled' },
  })
  mocks.modifyWcAccountWithLeaseHeld.mockResolvedValue({ success: true, status: 200, message: 'ok' })
  mocks.withAccountLease.mockImplementation(async (_id: string, work: () => Promise<unknown>) => work())
  mocks.loadBotConfig.mockReturnValue({ botPolicy: {
    wc_payout_risk_reset_v2_enabled: true,
    wc_request_balance_reset_enabled: true,
  } })
})

describe('wcPaidRiskResetChanges field mapping', () => {
  it('trailing (Gas) funded: DELTA + never-lock only — no EOD value, no status, no equity', () => {
    const changes = wcPaidRiskResetChanges(gasAccount, 52340.5)
    expect(changes).toEqual({
      eodTrailingStatus: 'disabled',
      autoLiquidateValue: gasRisk.autoLiquidateValue,
      targetBalance: 9999999999.99,
    })
  })

  it('EOD (Electric) funded: ABSOLUTE floor re-anchored to the frozen balance minus the delta', () => {
    const changes = wcPaidRiskResetChanges(electricAccount, 52340.5)
    expect(changes).toEqual({
      eodTrailingStatus: 'enabled',
      autoLiquidateValue: electricRisk.autoLiquidateValue,
      targetBalance: 9999999999.99,
      endOfDayTrailingValue: Number((52340.5 - electricRisk.autoLiquidateValue).toFixed(2)),
    })

    expect(changes.endOfDayTrailingValue).toBeGreaterThan(40_000)
  })

  it('never carries accountStatus, initialBalance, or contract caps', () => {
    for (const account of [gasAccount, electricAccount]) {
      const changes = wcPaidRiskResetChanges(account, 51_000) as Record<string, unknown>
      for (const forbidden of ['accountStatus', 'initialBalance', 'buyLimit', 'sellLimit', 'totalLimit']) {
        expect(changes, forbidden).not.toHaveProperty(forbidden)
      }
    }
  })
})

describe('ensureWealthchartsPaidRiskReset', () => {
  it('keeps v2 execution dark when Phase-A flag is false', async () => {
    mocks.loadBotConfig.mockReturnValue({ botPolicy: {
      wc_payout_risk_reset_v2_enabled: false,
      wc_request_balance_reset_enabled: true,
    } })

    await expect(ensureWealthchartsPaidRiskReset('payout-wc-1'))
      .resolves.toEqual({ payoutId: 'payout-wc-1', outcome: 'skipped' })
    expect(mocks.assertV2Schema).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('fails closed before any claim or vendor call when v2 schema certification fails', async () => {
    mocks.assertV2Schema.mockRejectedValue(new Error('trigger disabled'))

    await expect(ensureWealthchartsPaidRiskReset('payout-wc-1'))
      .rejects.toThrow('trigger disabled')
    expect(mocks.query).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('never replays a Phase-A row that predates the durable execution epoch', async () => {
    routeQueries({
      preExecutionReason: 'Phase-A reset predates the v2 execution epoch',
    })

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result).toMatchObject({ outcome: 'needs_review' })
    expect(result.error).toContain('predates')
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
  })

  it.each([
    ['balance drift', { success: true, status: 200, data: { account_id: 'wcf-123', current_balance: 52_341, status: 'enabled' } }],
    ['disabled account', { success: true, status: 200, data: { account_id: 'wcf-123', current_balance: 52_340.5, status: 'disabled' } }],
    ['failed read', { success: false, status: 503, message: 'down' }],
  ])('fresh WC GET %s is quarantined before call_started or any mutation', async (_name, read) => {
    routeQueries({ claim: [claimRow] })
    mocks.getAccountById.mockResolvedValue(gasAccount)
    mocks.getWcAccount.mockResolvedValue(read)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.query.mock.calls.some(([text]: [string]) =>
      text.includes("state = 'v2_call_started'"),
    )).toBe(false)
  })

  it('retained post-boundary activity/quarantine blocks before the live GET and mutation', async () => {
    routeQueries({
      claim: [claimRow],
      boundaryReason: 'provider stream completeness is unresolved for the account',
    })
    mocks.getAccountById.mockResolvedValue(gasAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('claims, ships a trailing write, and records explicit not-applicable policy', async () => {
    routeQueries({ claim: [claimRow], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(gasAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('not_applicable')
    expect(result.generation).toBe(3)
    expect(result.balance).toBe(52340.5)
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledWith('wcf-123', {
      eodTrailingStatus: 'disabled',
      autoLiquidateValue: gasRisk.autoLiquidateValue,
      targetBalance: 9999999999.99,
    })
    const attemptInsert = mocks.query.mock.calls.find(([text]: [string]) =>
      text.includes('INSERT INTO wc_payout_risk_reset_attempts'))
    expect(attemptInsert?.[0]).toContain('equity_reset_intent')
    expect(attemptInsert?.[1]).toEqual(expect.arrayContaining([
      'not_applicable',
      'skipped_trailing',
      'not_required',
    ]))
    const leaseOrder = mocks.withAccountLease.mock.invocationCallOrder[0]
    const callStartedOrder = mocks.query.mock.calls.find(([text]: [string]) =>
      text.includes("state = 'v2_call_started'"))?.[0]
    const callStartedIndex = mocks.query.mock.calls.findIndex(([text]: [string]) =>
      text.includes("state = 'v2_call_started'"))
    expect(callStartedOrder).toBeTruthy()
    expect(leaseOrder).toBeLessThan(mocks.query.mock.invocationCallOrder[callStartedIndex])
    const submittedCall = mocks.query.mock.calls.find(([t, params]: [string, any[]]) =>
      t.includes('wc_risk_reset_status = $3::text') && params?.[2] === 'v2_not_applicable')
    expect(submittedCall?.[1]).toEqual(['payout-wc-1', 3, 'v2_not_applicable'])
    expect(submittedCall?.[0]).toContain("wc_risk_reset_status = 'v2_sending'")
  })

  it('quarantines a non-2xx vendor response instead of retrying it', async () => {
    routeQueries({ claim: [claimRow] })
    mocks.getAccountById.mockResolvedValue(gasAccount)
    mocks.modifyWcAccountWithLeaseHeld.mockResolvedValue({ success: false, status: 500, message: 'boom' })

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.error).toContain('boom')
    const reviewCall = mocks.query.mock.calls.find(([t]: [string]) =>
      t.includes("wc_risk_reset_status = 'v2_needs_review'")
      && t.includes('wc_risk_reset_generation = $2::int'))
    expect(reviewCall?.[0]).toContain('wc_risk_reset_generation = $2::int')
  })

  it('quarantines a transport exception and never offers it to a second worker', async () => {
    routeQueries({ claim: [claimRow] })
    mocks.getAccountById.mockResolvedValue(gasAccount)
    mocks.modifyWcAccountWithLeaseHeld.mockRejectedValue(new Error('socket timeout'))

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result).toMatchObject({ outcome: 'needs_review' })
    expect(result.error).toContain('socket timeout')
    const ambiguousCall = mocks.query.mock.calls.find(([text, params]: [string, any[]]) =>
      text.includes('UPDATE wc_payout_risk_reset_attempts') && params?.[2] === 'v2_ambiguous')
    expect(ambiguousCall).toBeTruthy()

    routeQueries({ claim: [] })
    await expect(ensureWealthchartsPaidRiskReset('payout-wc-1'))
      .resolves.toEqual({ payoutId: 'payout-wc-1', outcome: 'skipped' })
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('reports needs_review when the accepted aggregate loses its generation fence', async () => {
    routeQueries({ claim: [claimRow], submitted: [] })
    mocks.getAccountById.mockResolvedValue(gasAccount)
    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(result.outcome).toBe('needs_review')
  })

  it('skips when no row is claimable and never touches the vendor', async () => {
    routeQueries({})
    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(result.outcome).toBe('skipped')
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('refuses a non-funded account without a vendor write', async () => {
    routeQueries({ claim: [claimRow] })
    mocks.getAccountById.mockResolvedValue({ ...gasAccount, accountType: 'evaluation' })
    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(result.outcome).toBe('failed')
    expect(result.error).toContain('non-funded')
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
  })
})

describe('wiring (source lockstep)', () => {
  const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

  it('claims only contract-v2 states and never NULL/legacy rows', () => {
    const lib = source('src/lib/wealthcharts-payout-risk-reset.ts')
    const claimNullMatches = lib.match(/pr\.wc_risk_reset_status IS NULL/g) ?? []

    expect(claimNullMatches).toHaveLength(1)
    expect(lib).toContain('pr.wc_risk_reset_contract_version = 2')
    expect(lib).toContain("pr.wc_risk_reset_status = 'v2_pending'")
    const sweep = lib.slice(lib.indexOf('retryPendingWealthchartsPaidRiskResets'))
    expect(sweep).not.toContain('wc_risk_reset_status IS NULL')
  })

  it('hooks every paid-transition rail and the recovery cron', () => {
    for (const path of [
      'src/app/api/admin/payouts/route.ts',
      'src/app/api/admin/payouts/wise-callback/route.ts',
      'src/app/api/cron/poll-mercury-sends/route.ts',
    ]) {
      expect(source(path), path).toContain('ensureWealthchartsPaidRiskReset(')
    }
    expect(source('src/app/api/cron/poll-mercury-sends/route.ts'))
      .toContain('retryPendingWealthchartsPaidRiskResets(2)')

    for (const path of [
      'src/app/api/admin/payouts/wise-callback/route.ts',
      'src/app/api/cron/poll-mercury-sends/route.ts',
    ]) {
      expect(source(path), path).toContain('initializeWealthchartsRequestRiskReset(')
    }
  })

  it('the submit route stamps riskResetVerified from the prior payout marker', () => {
    const route = source('src/app/api/payouts/route.ts')
    expect(route).toContain('getWcRiskResetStatusForPayout(priorPayout.id)')
    expect(route).toContain('riskResetPolicySatisfied: priorPayoutRiskResetPolicySatisfied')
    expect(route).toContain("priorResetStatus === 'not_applicable_unobservable'")
    expect(route).toContain("priorResetStatus === 'legacy_transport_accepted'")
    expect(route).not.toContain('wcWindow?.riskResetPolicyVersion !== 2')
  })
})
