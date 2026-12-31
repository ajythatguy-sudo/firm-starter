import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  assertV2Schema: vi.fn(),
  loadBotConfig: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  assertWcPayoutRiskResetV2SchemaReady: mocks.assertV2Schema,
}))
vi.mock('@/lib/claude-config', () => ({ loadBotConfig: mocks.loadBotConfig }))

import { reconcileWealthchartsRiskResetConfirmations } from '@/lib/wealthcharts-risk-reset-confirmation'

const base = {
  attempt_id: 1,
  contract_version: 2,
  payout_request_id: 'payout-1',
  generation: 1,
  state: 'v2_awaiting',
  confirmation_status: 'v2_pending',
  external_account_id: 'wc-1',
  confirmation_requirement: 'required',
  expected_floor: '48000.00',
  response_at: new Date('2026-08-13T12:00:00.000Z'),
  call_started_at: new Date('2026-08-13T11:59:59.000Z'),
  threshold: '48000.00',
  threshold_at: new Date('2026-08-13T12:00:02.000Z'),
  threshold_redis_message_id: '1000-1',
  first_fill_at: new Date('2026-08-13T12:00:01.000Z'),
}

beforeEach(() => {
  vi.useRealTimers()
  mocks.query.mockReset()
  mocks.ensureSchemaStrict.mockReset()
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.assertV2Schema.mockReset()
  mocks.assertV2Schema.mockResolvedValue(undefined)
  mocks.loadBotConfig.mockReturnValue({ botPolicy: { wc_payout_risk_reset_v2_enabled: true } })
})

describe('reconcileWealthchartsRiskResetConfirmations', () => {
  it('confirms an exact first provider threshold without any vendor call', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [base] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results).toEqual([
      expect.objectContaining({
        payoutId: 'payout-1',
        outcome: 'confirmed',
        expectedFloor: 48000,
        observedFloor: 48000,
      }),
    ])
    const candidateSql = String(mocks.query.mock.calls[0][0])
    expect(candidateSql).toContain('snapshot.raw_payload IS NOT NULL')
    expect(candidateSql).toContain("snapshot.redis_message_id ~ '^[0-9]+-[0-9]+$'")
    expect(candidateSql).toContain('AND snapshot.balance IS NOT NULL')
    expect(candidateSql).toContain('COALESCE(attempt.call_started_at, attempt.response_at)')
    expect(candidateSql).toContain('AND evidence.observed_at >= first_fill.fill_time')
    expect(candidateSql).toContain('ABS(evidence.threshold - attempt.expected_floor) <= 0.005')
    expect(candidateSql).toContain('next_attempt.call_started_at AS boundary_at')
    expect(candidateSql).toContain('OR snapshot.observed_at < next_attempt_boundary.boundary_at')
    const updateSql = String(mocks.query.mock.calls[1][0])
    expect(updateSql).toContain('state = ANY($2::text[])')
    const aggregateSql = String(mocks.query.mock.calls[2][0])
    expect(aggregateSql).toContain("payout.wc_risk_reset_status = 'v2_needs_review'")
    expect(aggregateSql).toContain("$2::text = 'v2_confirmed'")
    expect(mocks.query.mock.calls[1][1]).toEqual([
      1,
      ['v2_awaiting', 'v2_timed_out'],
      'v2_confirmed',
      'v2_confirmed',
      48000,
      '1000-1',
      '2026-08-13T12:00:02.000Z',
      true,
      null,
      2,
    ])
  })

  it('records activity-coupled contradictory evidence as mismatch without repair', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-13T12:10:00.000Z'))
    mocks.query
      .mockResolvedValueOnce({ rows: [{ ...base, threshold: '49000.00' }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results[0]).toMatchObject({ outcome: 'mismatch', observedFloor: 49000 })
    expect(mocks.query.mock.calls[1][1][2]).toBe('v2_mismatch')
    expect(mocks.query.mock.calls[1][1][3]).toBe('v2_mismatch')
  })

  it('does not turn a pre-activity or still-propagating threshold into a mismatch', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-13T12:03:00.000Z'))
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          ...base,
          threshold: '49000.00',
          threshold_at: new Date('2026-08-13T12:00:00.500Z'),
          first_fill_at: new Date('2026-08-13T12:00:01.000Z'),
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results[0]).toMatchObject({ outcome: 'awaiting_activity' })
    expect(mocks.query.mock.calls[1][1][2]).toBe('v2_awaiting')
    expect(mocks.query.mock.calls[1][1][3]).toBe('v2_awaiting_activity')
  })

  it('lets a timed-out attempt recover when a later exact provider frame arrives', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          ...base,
          state: 'v2_timed_out',
          confirmation_status: 'v2_timed_out',
          threshold_at: new Date('2026-08-13T12:08:00.000Z'),
          threshold_redis_message_id: '1008-1',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results[0]).toMatchObject({ outcome: 'confirmed', observedFloor: 48000 })
    expect(mocks.query.mock.calls[1][1][1]).toEqual(['v2_awaiting', 'v2_timed_out'])
    expect(mocks.query.mock.calls[1][1][5]).toBe('1008-1')
  })

  it('treats idle silence as awaiting activity, never as failure', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          ...base,
          threshold: null,
          threshold_at: null,
          threshold_redis_message_id: null,
          first_fill_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results[0]).toMatchObject({ outcome: 'awaiting_activity', observedFloor: null })
    expect(mocks.query.mock.calls[1][1][2]).toBe('v2_awaiting')
    expect(mocks.query.mock.calls[1][1][3]).toBe('v2_awaiting_activity')
  })

  it('quarantines a malformed required intent with no expected floor', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ ...base, expected_floor: null }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results[0]).toMatchObject({ outcome: 'mismatch', expectedFloor: null })
    expect(mocks.query.mock.calls[1][1][3]).toBe('v2_mismatch')
  })

  it('times out only after actual post-reset activity lacks confirmable evidence', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-13T12:10:00.000Z'))
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          ...base,
          threshold: null,
          threshold_at: null,
          threshold_redis_message_id: null,
          first_fill_at: new Date('2026-08-13T12:01:00.000Z'),
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results[0]).toMatchObject({ outcome: 'timed_out' })
    expect(mocks.query.mock.calls[1][1][2]).toBe('v2_timed_out')
  })

  it('keeps draining a legacy awaiting confirmation during Phase A', async () => {
    mocks.loadBotConfig.mockReturnValue({ botPolicy: { wc_payout_risk_reset_v2_enabled: false } })
    mocks.query
      .mockResolvedValueOnce({ rows: [{
        ...base,
        contract_version: 1,
        state: 'awaiting',
        confirmation_status: 'pending',
        confirmation_requirement: null,
      }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })
    const results = await reconcileWealthchartsRiskResetConfirmations()
    expect(results[0]).toMatchObject({ outcome: 'confirmed' })
    expect(mocks.query.mock.calls[0][1]).toEqual([25, false])
    expect(mocks.query.mock.calls[1][1]).toContain(1)
    expect(mocks.query.mock.calls[1][1][2]).toBe('confirmed')
  })

  it('keeps draining legacy when Phase-B config is on but v2 certification fails', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.assertV2Schema.mockRejectedValue(new Error('ENABLE ALWAYS trigger missing'))
    mocks.query
      .mockResolvedValueOnce({ rows: [{
        ...base,
        contract_version: 1,
        state: 'awaiting',
        confirmation_status: 'pending',
        confirmation_requirement: null,
      }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results[0]).toMatchObject({ outcome: 'confirmed' })
    expect(mocks.query.mock.calls[0][1]).toEqual([25, false])
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('v2 schema certification failed'),
      expect.stringContaining('ENABLE ALWAYS trigger missing'),
    )
  })

  it('drains legacy and v2 confirmations together after Phase-B activation', async () => {
    const legacy = {
      ...base,
      attempt_id: 2,
      payout_request_id: 'legacy-payout',
      contract_version: 1,
      state: 'awaiting',
      confirmation_status: 'pending',
      confirmation_requirement: null,
    }
    mocks.query
      .mockResolvedValueOnce({ rows: [legacy, base] })
      .mockResolvedValueOnce({ rows: [{ id: 2 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'legacy-payout' }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payout-1' }] })

    const results = await reconcileWealthchartsRiskResetConfirmations()

    expect(results).toEqual([
      expect.objectContaining({ payoutId: 'legacy-payout', outcome: 'confirmed' }),
      expect.objectContaining({ payoutId: 'payout-1', outcome: 'confirmed' }),
    ])
    expect(mocks.query.mock.calls[0][1]).toEqual([25, true])
    expect(String(mocks.query.mock.calls[0][0])).toContain('attempt.contract_version = 1')
    expect(String(mocks.query.mock.calls[0][0])).toContain('attempt.contract_version = 2')
  })
})
