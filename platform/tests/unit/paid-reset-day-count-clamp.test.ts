import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  byVolId: vi.fn(),
  byAccountId: vi.fn(),
  historical: vi.fn(),
  symbolMap: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getTradesByVolAccountId: mocks.byVolId,
  getTradesByAccountId: mocks.byAccountId,
}))

vi.mock('@/lib/volumetrica', async () => {
  const actual = await vi.importActual<any>('@/lib/volumetrica')
  return {
    ...actual,
    getHistoricalTrades: mocks.historical,
    getSymbolMap: mocks.symbolMap,
    normalizeTradeRow: (t: any) => t,
  }
})

import { computeCycleDayCount } from '@/lib/payout-day-count'

const RESET_AT = '2026-07-28T16:06:52.498Z'
const PRE_RESET = [
  { closedAt: '2026-07-27T14:46:05.911Z', netPnl: -785.5 },
  { closedAt: '2026-07-27T17:30:00.000Z', netPnl: -2005 },
]
const POST_RESET = [{ closedAt: '2026-07-28T19:37:27.070Z', netPnl: 525 }]

const baseOpts = {
  accountId: 'acc_1',
  volAccountId: 'vol-1',
  cycleStartDt: RESET_AT.slice(0, 10),
  cycleStartIso: RESET_AT,
  winningPnlMin: 130,
}

beforeEach(() => {
  mocks.byVolId.mockReset()
  mocks.byAccountId.mockReset()
  mocks.historical.mockReset()
  mocks.symbolMap.mockReset().mockResolvedValue(new Map())
})

describe('computeCycleDayCount — cycle clamping', () => {
  it('counts only post-reset sessions', async () => {
    mocks.byVolId.mockResolvedValue([...PRE_RESET, ...POST_RESET])

    const out = await computeCycleDayCount(baseOpts)

    expect(out.tradingDays).toBe(1)
    expect(out.winningDays).toBe(1)
  })

  it('returns ONLY in-cycle trades — the breakdown UI reuses this array', async () => {
    mocks.byVolId.mockResolvedValue([...PRE_RESET, ...POST_RESET])

    const out = await computeCycleDayCount(baseOpts)

    expect(out.trades).toHaveLength(1)
    expect(out.trades[0].closedAt).toBe(POST_RESET[0].closedAt)

    expect(out.trades.some((t: any) => Number(t.netPnl) < 0)).toBe(false)
  })

  it('does NOT fire a live fetch when local rows exist but are all pre-anchor', async () => {

    mocks.byVolId.mockResolvedValue(PRE_RESET)
    mocks.byAccountId.mockResolvedValue([])
    mocks.historical.mockResolvedValue({ success: true, data: POST_RESET })

    const out = await computeCycleDayCount(baseOpts)

    expect(mocks.historical).not.toHaveBeenCalled()
    expect(out.tradingDays).toBe(0)
    expect(out.winningDays).toBe(0)
    expect(out.trades).toHaveLength(0)
  })

  it('clamps the live-fetch rows too (its start bound is date-only)', async () => {
    mocks.byVolId.mockResolvedValue([])
    mocks.byAccountId.mockResolvedValue([])

    const sameDayPreAnchor = { closedAt: '2026-07-28T02:00:00.000Z', netPnl: -400 }
    mocks.historical.mockResolvedValue({ success: true, data: [sameDayPreAnchor, ...POST_RESET] })

    const out = await computeCycleDayCount(baseOpts)

    expect(out.trades).toHaveLength(1)
    expect(out.trades[0].closedAt).toBe(POST_RESET[0].closedAt)
  })

  it('still honours the upper bound (post-request trades never count)', async () => {
    mocks.byVolId.mockResolvedValue([
      ...POST_RESET,
      { closedAt: '2026-07-30T18:00:00.000Z', netPnl: 900 },
    ])

    const out = await computeCycleDayCount({
      ...baseOpts,
      cycleEndIso: '2026-07-29T00:00:00.000Z',
    })

    expect(out.trades).toHaveLength(1)
    expect(out.tradingDays).toBe(1)
  })

  it('leaves an unanchored account on its lifetime window', async () => {
    mocks.byVolId.mockResolvedValue([...PRE_RESET, ...POST_RESET])

    const out = await computeCycleDayCount({
      ...baseOpts,
      cycleStartDt: undefined,
      cycleStartIso: undefined,
    })

    expect(out.trades).toHaveLength(3)
    expect(out.tradingDays).toBe(2)
  })
})
