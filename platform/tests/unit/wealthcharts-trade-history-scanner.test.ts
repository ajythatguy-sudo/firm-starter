import { describe, expect, it } from 'vitest'
import {
  scanWealthchartsProviderTradeIntervals,
  type WealthchartsTradeMovement,
} from '@/lib/wealthcharts-trade-history-scanner'

const BASE = Date.parse('2026-07-20T14:00:00.000Z')

function movement(
  providerTradeId: string | null,
  movementType: string,
  movementQuantity: number,
  second: number,
  overrides: Partial<WealthchartsTradeMovement> = {},
): WealthchartsTradeMovement {
  return {
    providerTradeId,
    movementType,
    movementQuantity,
    orderQuantity: movementQuantity,
    fillTime: new Date(BASE + second * 1_000).toISOString(),
    executionTimeVerified: true,
    redisMessageId: `${BASE + second * 1_000}-0`,
    symbol: 'CM.MESU6',
    ...overrides,
  }
}

describe('scanWealthchartsProviderTradeIntervals', () => {
  it('aggregates partial movements within one provider UUID', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('uuid-1', 'EnterLong', 2, 0),
      movement('uuid-1', 'EnterLong', 3, 1),
      movement('uuid-1', 'ExitLong', 1, 2),
      movement('uuid-1', 'ExitLong', 4, 3),
    ])

    expect(result.complete).toBe(true)
    expect(result.intervals).toEqual([expect.objectContaining({
      providerTradeId: 'uuid-1',
      side: 'BUY',
      quantity: 5,
      openedAt: new Date(BASE).toISOString(),
      closedAt: new Date(BASE + 3_000).toISOString(),
    })])
  })

  it('uses exec_qty and records order-level qty_done disagreement without invalidating the UUID', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('uuid-1', 'EnterShort', 30, 0, { orderQuantity: 60 }),
      movement('uuid-1', 'ExitShort', 30, 1, { orderQuantity: 60 }),
    ])

    expect(result.complete).toBe(true)
    expect(result.intervals[0]).toMatchObject({ side: 'SELL', quantity: 30 })
    expect(result.orderQuantityConflicts).toHaveLength(2)
  })

  it('omits an over-closed UUID instead of reversing excess exits into phantom exposure', () => {
    const rows: WealthchartsTradeMovement[] = [
      movement('bad-uuid', 'EnterLong', 5, 0),
      movement('bad-uuid', 'EnterLong', 5, 1),
      movement('bad-uuid', 'EnterLong', 5, 2),
      movement('bad-uuid', 'ExitLong', 5, 3),
      movement('bad-uuid', 'ExitLong', 5, 4),
      movement('bad-uuid', 'ExitLong', 5, 5),
      movement('bad-uuid', 'ExitLong', 5, 6),
      movement('bad-uuid', 'ExitLong', 5, 7),
    ]
    const result = scanWealthchartsProviderTradeIntervals('acct', rows)

    expect(result.complete).toBe(false)
    expect(result.intervals).toEqual([])
    expect(result.openPositions).toEqual([])
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'over_close', providerTradeId: 'bad-uuid' }),
    ]))
  })

  it('retains a valid unmatched entry as an open position while a mixed group makes coverage incomplete', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('valid', 'EnterShort', 1, 0),
      movement('valid', 'ExitShort', 1, 1),
      movement('unmatched', 'EnterLong', 1, 2),
      movement('mixed', 'EnterLong', 1, 3),
      movement('mixed', 'ExitShort', 1, 4),
    ])

    expect(result.complete).toBe(false)
    expect(result.intervals.map(interval => interval.providerTradeId)).toEqual(['valid'])
    expect(result.openPositions).toEqual([expect.objectContaining({
      providerTradeId: 'unmatched',
      side: 'BUY',
      quantity: 1,
      openedAt: new Date(BASE + 2_000).toISOString(),
    })])
    expect(result.issues.map(issue => issue.code)).toContain('mixed_direction_group')
    expect(result.issues.map(issue => issue.code)).not.toContain('unmatched_entry')
  })

  it('reports the remaining quantity of a valid partially closed UUID as open', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('open', 'EnterLong', 5, 0),
      movement('open', 'ExitLong', 2, 1),
    ])

    expect(result.complete).toBe(true)
    expect(result.intervals).toEqual([])
    expect(result.openPositions).toEqual([expect.objectContaining({
      providerTradeId: 'open',
      quantity: 3,
      side: 'BUY',
    })])
  })

  it('rejects last_time/order_date fallbacks as position-ordering evidence', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('legacy', 'EnterLong', 1, 0, { executionTimeVerified: false }),
      movement('legacy', 'ExitLong', 1, 1, { executionTimeVerified: false }),
    ])

    expect(result.complete).toBe(false)
    expect(result.intervals).toEqual([])
    expect(result.openPositions).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('unverified_movement_timestamp')
  })

  it('infers the only feasible lifecycle order for a same-time entry and exit', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('same-time', 'EnterLong', 1, 0, { redisMessageId: `${BASE}-1` }),
      movement('same-time', 'ExitLong', 1, 0, { redisMessageId: `${BASE}-2` }),
    ])

    expect(result.complete).toBe(true)
    expect(result.intervals).toEqual([expect.objectContaining({
      providerTradeId: 'same-time',
      quantity: 1,
      openedAt: new Date(BASE).toISOString(),
      closedAt: new Date(BASE).toISOString(),
    })])
    expect(result.openPositions).toEqual([])
    expect(result.issues).toEqual([])
    expect(result.sameTimestampMixedActionGroupCount).toBe(1)
    expect(result.structurallyResolvedSameTimestampGroupCount).toBe(1)
  })

  it('accepts a same-time partial scale only when one lifecycle order is feasible', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('scale', 'EnterLong', 5, 0),
      movement('scale', 'EnterLong', 2, 1, { redisMessageId: `${BASE + 1_000}-1` }),
      movement('scale', 'ExitLong', 5, 1, { redisMessageId: `${BASE + 1_000}-2` }),
      movement('scale', 'ExitLong', 2, 2),
    ])

    expect(result.complete).toBe(true)
    expect(result.intervals).toEqual([expect.objectContaining({
      providerTradeId: 'scale',
      quantity: 7,
      closedAt: new Date(BASE + 2_000).toISOString(),
    })])
    expect(result.structurallyResolvedSameTimestampGroupCount).toBe(1)
  })

  it('rejects a same-time tie when two feasible orders imply different peak exposure', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('ambiguous', 'EnterLong', 5, 0),
      movement('ambiguous', 'EnterLong', 2, 1, { redisMessageId: `${BASE + 1_000}-1` }),
      movement('ambiguous', 'ExitLong', 2, 1, { redisMessageId: `${BASE + 1_000}-2` }),
      movement('ambiguous', 'ExitLong', 5, 2),
    ])

    expect(result.complete).toBe(false)
    expect(result.intervals).toEqual([])
    expect(result.openPositions).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('ambiguous_same_time_order')
    expect(result.sameTimestampMixedActionGroupCount).toBe(1)
    expect(result.structurallyResolvedSameTimestampGroupCount).toBe(0)
  })

  it('checks every feasible mixed-action interleaving instead of only the two aggregate extremes', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('interleaved', 'EnterLong', 2, 0),
      movement('interleaved', 'ExitLong', 1, 1, { redisMessageId: `${BASE + 1_000}-1` }),
      movement('interleaved', 'EnterLong', 2, 1, { redisMessageId: `${BASE + 1_000}-2` }),
      movement('interleaved', 'ExitLong', 3, 1, { redisMessageId: `${BASE + 1_000}-3` }),
    ])

    expect(result.complete).toBe(false)
    expect(result.intervals).toEqual([])
    expect(result.openPositions).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('ambiguous_same_time_order')
    expect(result.sameTimestampMixedActionGroupCount).toBe(1)
    expect(result.structurallyResolvedSameTimestampGroupCount).toBe(0)
  })

  it('still rejects a same-time aggregate over-close', () => {
    const result = scanWealthchartsProviderTradeIntervals('acct', [
      movement('over-close', 'EnterShort', 1, 0, { redisMessageId: `${BASE}-1` }),
      movement('over-close', 'ExitShort', 2, 0, { redisMessageId: `${BASE}-2` }),
    ])

    expect(result.complete).toBe(false)
    expect(result.intervals).toEqual([])
    expect(result.issues.map(issue => issue.code)).toContain('over_close')
  })
})
