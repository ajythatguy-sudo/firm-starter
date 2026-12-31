import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ensureSchema: vi.fn(),
  assertV2Schema: vi.fn(),
  armV2Execution: vi.fn(),
  getAccountById: vi.fn(),
  getWcAccount: vi.fn(),
  modifyWcAccountWithLeaseHeld: vi.fn(),
  wcEquityRunWithLeaseHeld: vi.fn(),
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
  wcEquityRunWithLeaseHeld: mocks.wcEquityRunWithLeaseHeld,
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withAccountLease,
}))
vi.mock('@/lib/claude-config', () => ({ loadBotConfig: mocks.loadBotConfig }))

import {
  decideWcEquityReset,
  ensureWealthchartsPaidRiskReset,
} from '@/lib/wealthcharts-payout-risk-reset'
import { wcAccountRiskFields } from '@/lib/wealthcharts'

const electricAccount = {
  id: 'account-wc-1',
  userId: 'user-1',
  provider: 'wealthcharts',
  externalAccountId: 'wcf-123',
  accountType: 'funded',
  status: 'active',
  accountSize: 50_000,
  accountStyle: 'street',
  billingStyle: 'standard',
  createdAt: '2026-06-01T00:00:00.000Z',
}
const gasAccount = {
  ...electricAccount,
  accountStyle: 'track',
  billingStyle: 'monthly',
}
const electricRisk = wcAccountRiskFields(50_000, 'street', 'funded', {
  billingStyle: 'standard', createdAt: electricAccount.createdAt,
})

const FROZEN = 52_892.5
const claimRow = (equityStatus: string | null) => ({
  payout_id: 'payout-wc-1',
  account_id: 'account-wc-1',
  external_account_id: 'wcf-123',
  reset_generation: 2,
  reset_balance: String(FROZEN),
  reset_claimed_at: '2026-08-13T00:00:01.000Z',
  equity_status: equityStatus,
})

const routeQueries = (impl: {
  claim?: any[]
  submitted?: any[]
  equityClaimRowCount?: number
  equityStatusRowCount?: number
  equityStatusError?: Error
}) => {
  const liveBalance = Number(impl.claim?.[0]?.reset_balance ?? FROZEN)
  mocks.getWcAccount.mockResolvedValue({
    success: true,
    status: 200,
    data: { account_id: 'wcf-123', current_balance: liveBalance, status: 'enabled' },
  })
  mocks.query.mockImplementation(async (text: string, params?: any[]) => {
    if (text.includes('Phase-A WealthCharts reset predates')) {
      return { rows: [], rowCount: 0 }
    }
    if (text.includes('WITH candidate AS')) {
      return { rows: impl.claim ?? [] }
    }
    if (text.includes('END AS reason')) {
      return { rows: [{ reason: null }], rowCount: 1 }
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
    if (text.includes('wc_equity_reset_attempt_at = NOW()')) {
      return { rows: [], rowCount: impl.equityClaimRowCount ?? 1 }
    }
    if (text.includes('wc_equity_reset_status = $3')) {
      if (impl.equityStatusError) throw impl.equityStatusError
      const rowCount = impl.equityStatusRowCount ?? 1
      return {
        rows: rowCount > 0 ? [{ id: params?.[0] ?? 'payout-wc-1' }] : [],
        rowCount,
      }
    }
    if (text.includes("wc_risk_reset_status = 'failed'")) {
      return { rows: [{ id: 1 }], rowCount: 1 }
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

const flag = (on: boolean) =>
  mocks.loadBotConfig.mockReturnValue({ botPolicy: {
    wc_request_balance_reset_enabled: on,
    wc_payout_risk_reset_v2_enabled: true,
  } })

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.assertV2Schema.mockResolvedValue(undefined)
  mocks.armV2Execution.mockResolvedValue('2026-08-13T00:00:00.000Z')
  mocks.modifyWcAccountWithLeaseHeld.mockResolvedValue({ success: true, status: 200, message: 'ok' })
  mocks.wcEquityRunWithLeaseHeld.mockResolvedValue({ success: true, status: 200, message: 'ok' })
  mocks.withAccountLease.mockImplementation(async (_id: string, work: () => Promise<unknown>) => work())
  flag(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('decideWcEquityReset (the safety table)', () => {
  it('fires only for pending + EOD + flag on, and then anchors the floor to size', () => {
    expect(decideWcEquityReset({ equityStatus: 'v2_pending', eodEnabled: true, flagEnabled: true }))
      .toEqual({ fire: true, floorAnchorsToSize: true, outcome: 'submitted' })
  })
  it('legacy rows (no marker) keep risk-only behavior with the frozen anchor', () => {
    expect(decideWcEquityReset({ equityStatus: null, eodEnabled: true, flagEnabled: true }))
      .toEqual({ fire: false, floorAnchorsToSize: false, outcome: 'not_marked' })
  })

  it('trailing accounts NEVER fire the equity reset — terminal skipped_trailing', () => {
    expect(decideWcEquityReset({ equityStatus: 'v2_pending', eodEnabled: false, flagEnabled: true }))
      .toEqual({ fire: false, floorAnchorsToSize: false, outcome: 'skipped_trailing' })
  })
  it("a 'skipped_trailing' stamp is terminal — nothing revives it", () => {
    expect(decideWcEquityReset({ equityStatus: 'v2_skipped_trailing', eodEnabled: false, flagEnabled: true }))
      .toEqual({ fire: false, floorAnchorsToSize: false, outcome: 'skipped_trailing' })
  })
  it("'reversed_trailing' (debit credited back) is terminal too", () => {
    expect(decideWcEquityReset({ equityStatus: 'reversed_trailing', eodEnabled: false, flagEnabled: true }))
      .toEqual({ fire: false, floorAnchorsToSize: false, outcome: 'reversed_trailing' })
  })
  it('kill switch off → gated_off, frozen anchor, no fire', () => {
    expect(decideWcEquityReset({ equityStatus: 'v2_pending', eodEnabled: true, flagEnabled: false }))
      .toEqual({ fire: false, floorAnchorsToSize: false, outcome: 'gated_off' })
  })
  it('a prior attempt (sending/submitted) NEVER re-fires and anchors the floor to size', () => {
    for (const s of ['v2_sending', 'v2_submitted']) {
      expect(decideWcEquityReset({ equityStatus: s, eodEnabled: true, flagEnabled: true }))
        .toEqual({ fire: false, floorAnchorsToSize: true, outcome: 'already_attempted' })
    }
  })
  it('a definite refusal (failed) never re-fires and keeps the frozen anchor (balance unchanged)', () => {
    expect(decideWcEquityReset({ equityStatus: 'v2_failed', eodEnabled: true, flagEnabled: true }))
      .toEqual({ fire: false, floorAnchorsToSize: false, outcome: 'already_attempted' })
  })
  it('an unrecognized status defaults to NO-FIRE with the liquidation-safe size anchor', () => {
    expect(decideWcEquityReset({ equityStatus: 'garbage', eodEnabled: true, flagEnabled: true }))
      .toEqual({ fire: false, floorAnchorsToSize: true, outcome: 'already_attempted' })
  })
})

describe('ensureWealthchartsPaidRiskReset equity phase', () => {
  it('EOD + pending: floor anchors to SIZE, then ONE equity debit, awaiting threshold confirmation', async () => {
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('awaiting_confirm')
    expect(result.equity).toBe('submitted')

    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccountWithLeaseHeld.mock.calls[0][1].endOfDayTrailingValue)
      .toBe(Number((50_000 - electricRisk.autoLiquidateValue).toFixed(2)))
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledWith('wcf-123', 'debit', Number((FROZEN - 50_000).toFixed(2)))

    expect(mocks.modifyWcAccountWithLeaseHeld.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.wcEquityRunWithLeaseHeld.mock.invocationCallOrder[0])

    const claimCall = mocks.query.mock.calls.find(([t]: [string]) =>
      t.includes('wc_equity_reset_attempt_at = NOW()'))
    expect(claimCall?.[0]).toContain('wc_equity_reset_attempt_at IS NULL')
    expect(claimCall?.[0]).toContain("wc_equity_reset_status = 'v2_pending'")
    const markerCall = mocks.query.mock.calls.find(([t, p]: [string, any[]]) =>
      t.includes('wc_equity_reset_status = $3') && p?.[2] === 'v2_submitted')
    expect(markerCall?.[0]).toContain('wc_equity_reset_status = $3::text')
    expect(markerCall?.[0]).toContain("CASE WHEN $3::text = 'v2_submitted'")
    expect(markerCall?.[0]).toContain('wc_equity_reset_last_error = $4::text')
    expect(markerCall?.[0]).toContain('WHERE id = $1::text')
    expect(markerCall?.[0]).toContain('wc_equity_reset_status = $2::text')
    expect(markerCall?.[0]).toContain('RETURNING id')
  })

  it('positive debit + marker DB error is explicit applied_unrecorded and a later sending-state claim never re-fires', async () => {
    const dbError = new Error('marker database unavailable')
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    routeQueries({
      claim: [claimRow('v2_pending')],
      submitted: [{ id: 'payout-wc-1' }],
      equityStatusError: dbError,
    })
    mocks.getAccountById.mockResolvedValue(electricAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('applied_unrecorded')
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(errorLog.mock.calls.some(([message]) =>
      String(message).includes('db_error=marker database unavailable')
      && String(message).includes('transition=v2_sending->v2_submitted'))).toBe(true)

    routeQueries({ claim: [claimRow('v2_sending')], submitted: [{ id: 'payout-wc-1' }] })
    const retry = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(retry.equity).toBe('already_attempted')
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('positive debit + lost terminal CAS is distinguished from a database error', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    routeQueries({
      claim: [claimRow('v2_pending')],
      submitted: [{ id: 'payout-wc-1' }],
      equityStatusRowCount: 0,
    })
    mocks.getAccountById.mockResolvedValue(electricAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.equity).toBe('applied_unrecorded')
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(errorLog.mock.calls.some(([message]) =>
      String(message).includes('marker write lost CAS')
      && String(message).includes('transition=v2_sending->v2_submitted'))).toBe(true)
    expect(errorLog.mock.calls.some(([message]) =>
      String(message).includes('db_error='))).toBe(false)
  })

  it('trailing + pending: NO equity call, NO provisioning PUT, terminal skipped_trailing', async () => {
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(gasAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('not_applicable')
    expect(result.equity).toBe('skipped_trailing')

    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()

    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    const put = mocks.modifyWcAccountWithLeaseHeld.mock.calls[0][1]
    expect(put).not.toHaveProperty('initialBalance')
    expect(put).not.toHaveProperty('accountStatus')
    expect(put.eodTrailingStatus).toBe('disabled')

    const skipCall = mocks.query.mock.calls.find(([t, p]: [string, any[]]) =>
      t.includes('wc_equity_reset_status = $3') && p?.[2] === 'v2_skipped_trailing')
    expect(skipCall).toBeTruthy()
  })

  it('non-active account: unresolved intent is quarantined before either vendor mutation', async () => {
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })

    mocks.getAccountById.mockResolvedValue({ ...electricAccount, status: 'failed' })

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('skipped_inactive')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    const skipCall = mocks.query.mock.calls.find(([t, p]: [string, any[]]) =>
      t.includes('wc_equity_reset_status = $3') && p?.[2] === 'v2_skipped_inactive')
    expect(skipCall).toBeTruthy()
  })

  it('a trailing account is unreachable from the equity path even with the flag on', async () => {

    for (const status of ['v2_pending', 'v2_failed', 'v2_skipped_trailing', 'reversed_trailing', null]) {
      mocks.wcEquityRunWithLeaseHeld.mockClear()
      mocks.modifyWcAccountWithLeaseHeld.mockClear()
      routeQueries({ claim: [claimRow(status)], submitted: [{ id: 'payout-wc-1' }] })
      mocks.getAccountById.mockResolvedValue(gasAccount)
      await ensureWealthchartsPaidRiskReset('payout-wc-1')
      expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
      for (const call of mocks.modifyWcAccountWithLeaseHeld.mock.calls) {
        expect(call[1]).not.toHaveProperty('initialBalance')
        expect(call[1]).not.toHaveProperty('accountStatus')
      }
    }
  })

  it('kill switch off: freezes an unresolved gated marker, frozen-anchor floor, no vendor equity call', async () => {
    flag(false)
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('gated_off')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
    const gatedMarker = mocks.query.mock.calls.find(([t, p]: [string, any[]]) =>
      t.includes('wc_equity_reset_status = $3') && p?.[2] === 'v2_gated_off')
    expect(gatedMarker).toBeTruthy()
  })

  it('broken config read fails safe to gated_off', async () => {
    mocks.loadBotConfig
      .mockReturnValueOnce({ botPolicy: {
        wc_payout_risk_reset_v2_enabled: true,
        wc_request_balance_reset_enabled: true,
      } })
      .mockImplementation(() => { throw new Error('yaml unreadable') })
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('gated_off')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('vendor refusal: terminal failed + best-effort floor restore to the frozen anchor', async () => {
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    mocks.wcEquityRunWithLeaseHeld.mockResolvedValue({ success: false, status: 422, message: 'no' })

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('failed')

    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(2)
    expect(mocks.modifyWcAccountWithLeaseHeld.mock.calls[0][1].endOfDayTrailingValue)
      .toBe(Number((50_000 - electricRisk.autoLiquidateValue).toFixed(2)))
    expect(mocks.modifyWcAccountWithLeaseHeld.mock.calls[1][1].endOfDayTrailingValue)
      .toBe(Number((FROZEN - electricRisk.autoLiquidateValue).toFixed(2)))
    const failCall = mocks.query.mock.calls.find(([t, p]: [string, any[]]) =>
      t.includes('wc_equity_reset_status = $3') && p?.[2] === 'v2_failed')
    expect(failCall?.[1]?.[3]).toContain('refused')
  })

  it('vendor refusal + marker DB error is logged but never changes the definite no-debit outcome into a retry', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    routeQueries({
      claim: [claimRow('v2_pending')],
      submitted: [{ id: 'payout-wc-1' }],
      equityStatusError: new Error('refusal marker database unavailable'),
    })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    mocks.wcEquityRunWithLeaseHeld.mockResolvedValue({ success: false, status: 422, message: 'no' })

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('failed')
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(2)
    expect(errorLog.mock.calls.some(([message]) =>
      String(message).includes('db_error=refusal marker database unavailable')
      && String(message).includes('transition=v2_sending->v2_failed'))).toBe(true)

    routeQueries({ claim: [claimRow('v2_sending')], submitted: [{ id: 'payout-wc-1' }] })
    const retry = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(retry.equity).toBe('already_attempted')
    expect(mocks.wcEquityRunWithLeaseHeld).toHaveBeenCalledTimes(1)
  })

  it('in-flight death: outcome unknown, row left sending+attempted, no restore, no retry state', async () => {
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    mocks.wcEquityRunWithLeaseHeld.mockRejectedValue(new Error('socket hang up'))

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('unknown')

    expect(mocks.modifyWcAccountWithLeaseHeld).toHaveBeenCalledTimes(1)
    expect(mocks.query.mock.calls.some(([t]: [string]) => t.includes('wc_equity_reset_status = $3')))
      .toBe(false)
  })

  it('debit is the frozen pre-request profit — interim PnL survives a late fire', async () => {

    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(mocks.wcEquityRunWithLeaseHeld.mock.calls[0][1]).toBe('debit')
    expect(mocks.wcEquityRunWithLeaseHeld.mock.calls[0][2]).toBe(2_892.5)
  })

  it('nothing above starting size at the anchor: submitted without any vendor equity call', async () => {
    routeQueries({
      claim: [{ ...claimRow('v2_pending'), reset_balance: '50000' }],
      submitted: [{ id: 'payout-wc-1' }],
    })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(result.equity).toBe('submitted')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('zero debit + marker DB error is visible without making any vendor equity call', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    routeQueries({
      claim: [{ ...claimRow('v2_pending'), reset_balance: '50000' }],
      submitted: [{ id: 'payout-wc-1' }],
      equityStatusError: new Error('zero marker database unavailable'),
    })
    mocks.getAccountById.mockResolvedValue(electricAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('applied_unrecorded')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    expect(errorLog.mock.calls.some(([message]) =>
      String(message).includes('db_error=zero marker database unavailable')
      && String(message).includes('zero-debit marker write'))).toBe(true)
  })

  it('refusal + failed floor restore is quarantined after the vendor boundary', async () => {
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    mocks.wcEquityRunWithLeaseHeld.mockResolvedValue({ success: false, status: 422, message: 'no' })

    mocks.modifyWcAccountWithLeaseHeld
      .mockResolvedValueOnce({ success: true, status: 200, message: 'ok' })
      .mockResolvedValueOnce({ success: false, status: 503, message: 'down' })

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.error).toContain('floor restore failed')
    const eqFail = mocks.query.mock.calls.find(([t, p]: [string, any[]]) =>
      t.includes('wc_equity_reset_status = $3') && p?.[2] === 'v2_failed')
    expect(eqFail).toBeTruthy()
  })

  it('lost attempt CAS: never calls the vendor', async () => {
    routeQueries({ claim: [claimRow('v2_pending')], submitted: [{ id: 'payout-wc-1' }], equityClaimRowCount: 0 })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('already_attempted')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
  })

  it("a prior 'submitted' equity keeps the floor anchored to size on risk retries", async () => {
    routeQueries({ claim: [claimRow('v2_submitted')], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)
    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')
    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('already_attempted')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.modifyWcAccountWithLeaseHeld).not.toHaveBeenCalled()
  })

  it('a v2 EOD row without an equity marker is unresolved and cannot admit a successor', async () => {
    routeQueries({ claim: [claimRow(null)], submitted: [{ id: 'payout-wc-1' }] })
    mocks.getAccountById.mockResolvedValue(electricAccount)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe('needs_review')
    expect(result.equity).toBe('not_marked')
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    expect(mocks.query.mock.calls.some(([text]: [string]) =>
      text.includes("wc_risk_reset_status = 'v2_needs_review'"),
    )).toBe(true)
  })

  it.each([
    ['skipped_trailing', gasAccount],
    ['skipped_inactive', { ...electricAccount, status: 'failed' }],
  ])('%s marker DB errors are explicit and never call the equity vendor', async (terminal, account) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    routeQueries({
      claim: [claimRow('v2_pending')],
      submitted: [{ id: 'payout-wc-1' }],
      equityStatusError: new Error(`${terminal} marker database unavailable`),
    })
    mocks.getAccountById.mockResolvedValue(account)

    const result = await ensureWealthchartsPaidRiskReset('payout-wc-1')

    expect(result.outcome).toBe(terminal === 'skipped_trailing' ? 'not_applicable' : 'needs_review')
    expect(result.equity).toBe(terminal)
    expect(mocks.wcEquityRunWithLeaseHeld).not.toHaveBeenCalled()
    expect(errorLog.mock.calls.some(([message]) =>
      String(message).includes(`db_error=${terminal} marker database unavailable`)
      && String(message).includes(`v2_pending->v2_${terminal}`))).toBe(true)
  })
})

describe('wiring (source lockstep)', () => {
  const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

  it('the equity marker is born ONLY at the request initializer, funded-only', () => {
    const lib = source('src/lib/wealthcharts-payout-risk-reset.ts')
    expect(lib).toContain("WHEN a.account_type = 'funded' AND pr.wc_equity_reset_status IS NULL THEN 'v2_pending'")
  })

  it('retry-vol-resets excludes provider-managed accounts and posts to a real bot route', () => {
    const cron = source('src/app/api/cron/retry-vol-resets/route.ts')
    expect(cron).toContain(
      "LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'",
    )
    expect(cron).toContain('a.external_account_id IS NULL')
    expect(cron).toContain("NOT LIKE 'wealthcharts:%'")
    expect(cron).toContain("NOT LIKE 'tradesea:%'")
    expect(cron).toContain('/escalation-alert')
    expect(source('src/app/api/cron/withdrawal-failure-monitor/route.ts')).toContain('/escalation-alert')
  })

  it('security-audit paid-without-reset check is Volumetrica-only', () => {
    const audit = source('src/lib/security-audit.ts')
    const check = audit.slice(audit.indexOf('checkVolResetMissedOnPaid'))
    expect(check).toContain("LOWER(COALESCE(a.provider, 'volumetrica')) = 'volumetrica'")
    expect(audit).toContain('COUNT(*) OVER ()::int AS total_count')
    expect(audit).toContain('wc_payout_risk_reset_attempts AS attempt')
    expect(audit).toContain("attempt.state IN ('v2_ambiguous', 'v2_mismatch', 'v2_timed_out', 'v2_refused', 'v2_pre_call_failed')")
  })

  it('the eligibility display anchors provider-managed profit to the cycle start', () => {
    const route = source('src/app/api/payouts/eligibility/route.ts')

    expect(route.match(/getProviderCycleStartBalance\(\{/g)).toHaveLength(2)
    expect(route).toContain("provider: 'wealthcharts'")
    expect(route).toContain("provider: 'tradesea'")
  })

  it('bot-policy schema and yaml carry the kill switch', () => {
    expect(source('src/lib/claude-config.ts')).toContain('wc_request_balance_reset_enabled: z.boolean()')
    expect(source('src/lib/claude-config.ts')).toContain('wc_payout_risk_reset_v2_enabled: z.boolean()')
    expect(source('config/bot/bot-policy.yaml')).toMatch(/^wc_request_balance_reset_enabled: (true|false)$/m)

    expect(source('config/bot/bot-policy.yaml')).toMatch(/^wc_payout_risk_reset_v2_enabled: (true|false)$/m)
  })
})
