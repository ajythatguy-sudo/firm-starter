import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sqlQuery: vi.fn(), sqlTag: vi.fn() }))
vi.mock('@vercel/postgres', () => {
  const tag: any = (...a: any[]) => mocks.sqlTag(...a)
  tag.query = mocks.sqlQuery
  return { sql: tag }
})

import {
  consumeResetEligibilityAndReactivate,
  getCycleAnchorIso,
  getCycleAnchorIsoBefore,
} from '@/lib/db'

const RESET_AT = '2026-07-28T16:06:52.498Z'

beforeEach(() => {
  mocks.sqlQuery.mockReset()
  mocks.sqlTag.mockReset()
})

describe('consumeResetEligibilityAndReactivate — stamps the cycle anchor', () => {
  it('sets cycle_started_at inside the SAME atomic UPDATE that reactivates', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: 'acc_1', status: 'active', reset_count: 1, cycle_started_at: RESET_AT }],
      rowCount: 1,
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })

    const out = await consumeResetEligibilityAndReactivate('acc_1')

    expect(out?.cycleStartedAt).toBe(RESET_AT)
    const sqlText = String(mocks.sqlQuery.mock.calls[0][0])

    expect(sqlText).toContain('cycle_started_at')
    expect(sqlText).toContain('reset_count = COALESCE(reset_count, 0) + 1')
    expect(sqlText).toMatch(/UPDATE accounts/)
  })

  it('never regresses an anchor that a later payout already advanced', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: 'acc_1', status: 'active', reset_count: 1, cycle_started_at: RESET_AT }],
      rowCount: 1,
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })

    await consumeResetEligibilityAndReactivate('acc_1')

    expect(String(mocks.sqlQuery.mock.calls[0][0])).toContain('GREATEST')
  })

  it('invalidates snapshots at/after the new anchor so pre-reset balance cannot leak', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: 'acc_1', status: 'active', reset_count: 1, cycle_started_at: RESET_AT }],
      rowCount: 1,
    })
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })

    await consumeResetEligibilityAndReactivate('acc_1')

    const deleteCall = mocks.sqlTag.mock.calls.find(c =>
      String(c[0]?.join?.('') ?? '').includes('daily_snapshots'),
    )
    expect(deleteCall).toBeTruthy()
    expect(String(deleteCall![0].join(''))).toContain('DELETE FROM daily_snapshots')
  })

  it('returns null without touching snapshots when the row is not eligible', async () => {
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })

    const out = await consumeResetEligibilityAndReactivate('acc_1')

    expect(out).toBeNull()
    expect(mocks.sqlTag).not.toHaveBeenCalled()
  })
})

describe('getCycleAnchorIso — the reset anchor wins over account creation', () => {
  it('returns the stamped reset instant, not the account creation date', async () => {
    const anchor = await getCycleAnchorIso({
      id: 'acc_1',
      cycleStartedAt: RESET_AT,
      createdAt: '2026-07-26T22:27:53.316Z',
    })
    expect(anchor).toBe(RESET_AT)
  })

  it('still falls back to account creation when no cycle has started', async () => {
    mocks.sqlTag.mockResolvedValue({ rows: [], rowCount: 0 })
    mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })

    const anchor = await getCycleAnchorIso({
      id: 'acc_1',
      cycleStartedAt: null,
      createdAt: '2026-07-26T22:27:53.316Z',
    })
    expect(anchor).toBe('2026-07-26T22:27:53.316Z')
  })
})

describe('getCycleAnchorIsoBefore — reconstructs a window across a paid reset', () => {

  it('uses the paid reset when the account has no payout history', async () => {

    mocks.sqlTag
      .mockResolvedValueOnce({ rows: [{ ts: RESET_AT }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })

    const anchor = await getCycleAnchorIsoBefore(
      { id: 'acc_1', createdAt: '2026-07-26T22:27:53.316Z' },
      '2026-07-29T00:00:00.000Z',
    )

    expect(anchor).toBe(RESET_AT)
  })

  it('prefers the LATER of a prior payout reset and a paid reset', async () => {
    const olderPayout = '2026-07-01T00:00:00.000Z'
    mocks.sqlTag
      .mockResolvedValueOnce({ rows: [{ ts: RESET_AT }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ created_at: olderPayout }], rowCount: 1 })

    const anchor = await getCycleAnchorIsoBefore(
      { id: 'acc_1', createdAt: '2026-06-01T00:00:00.000Z' },
      '2026-07-29T00:00:00.000Z',
    )

    expect(anchor).toBe(RESET_AT)
  })

  it('keeps a payout anchor that is newer than the reset', async () => {
    const newerPayout = '2026-07-29T12:00:00.000Z'
    mocks.sqlTag
      .mockResolvedValueOnce({ rows: [{ ts: RESET_AT }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ created_at: newerPayout }], rowCount: 1 })

    const anchor = await getCycleAnchorIsoBefore(
      { id: 'acc_1', createdAt: '2026-06-01T00:00:00.000Z' },
      '2026-07-30T00:00:00.000Z',
    )

    expect(anchor).toBe(newerPayout)
  })

  it('anchors at a MID-CYCLE reset, not the prior payout', async () => {

    const T1 = '2026-06-01T00:00:00.000Z'
    const T1_5 = '2026-06-15T00:00:00.000Z'
    const T2 = '2026-07-01T00:00:00.000Z'
    mocks.sqlTag
      .mockResolvedValueOnce({ rows: [{ ts: T1_5 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ created_at: T1 }], rowCount: 1 })

    const anchor = await getCycleAnchorIsoBefore(
      { id: 'acc_1', createdAt: '2026-01-01T00:00:00.000Z' },
      T2,
    )

    expect(anchor).toBe(T1_5)
  })

  it('ignores a reset that happened AFTER the payout being evaluated', async () => {

    const submitted = '2026-07-26T23:49:05.270Z'
    const priorPayout = '2026-07-01T00:00:00.000Z'
    mocks.sqlTag
      .mockResolvedValueOnce({ rows: [{ ts: null }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ created_at: priorPayout }], rowCount: 1 })

    const anchor = await getCycleAnchorIsoBefore(
      { id: 'acc_1', createdAt: '2026-01-01T00:00:00.000Z' },
      submitted,
    )

    expect(anchor).toBe(priorPayout)
  })

  it('labels the naive payments timestamp as UTC', async () => {
    mocks.sqlTag
      .mockResolvedValueOnce({ rows: [{ ts: RESET_AT }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })

    await getCycleAnchorIsoBefore(
      { id: 'acc_1', createdAt: '2026-06-01T00:00:00.000Z' },
      '2026-07-29T00:00:00.000Z',
    )

    const resetQuery = String(mocks.sqlTag.mock.calls[0][0].join(''))
    expect(resetQuery).toContain("AT TIME ZONE 'UTC'")
    expect(resetQuery).toContain("payment_type = ")
  })
})
