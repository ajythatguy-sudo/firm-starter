import { describe, expect, it } from 'vitest'
import { deepchartsRowsToPositionIntervals } from '@/lib/cross-account-positions'

describe('deepchartsRowsToPositionIntervals', () => {
  it('marks missing, invalid, and reversed timestamps incomplete instead of silently dropping them', () => {
    const rows = [
      {
        symbol: 'MESU6',
        side: 'BUY',
        quantity: 1,
        openedAt: '2026-07-20T14:00:00.000Z',
        closedAt: '2026-07-20T14:01:00.000Z',
      },
      { symbol: 'MESU6', side: 'SELL', quantity: 1, openedAt: null, closedAt: '2026-07-20T14:02:00.000Z' },
      { symbol: 'NQU6', side: 'BUY', quantity: 1, openedAt: 'bad', closedAt: '2026-07-20T14:03:00.000Z' },
      {
        symbol: 'ESU6',
        side: 'SELL',
        quantity: 1,
        openedAt: '2026-07-20T14:05:00.000Z',
        closedAt: '2026-07-20T14:04:00.000Z',
      },
    ]
    const result = deepchartsRowsToPositionIntervals(
      'sibling',
      rows.map(row => ({
        ...row,
        openedAtPrecision: 'exact',
        closedAtPrecision: 'exact',
      })),
      { requestTimeOpenPositionProofVerified: true },
    )

    expect(result.complete).toBe(false)
    expect(result.invalidRowCount).toBe(3)
    expect(result.invalidTimestampCount).toBe(3)
    expect(result.intervals).toHaveLength(1)
    expect(result.intervals[0]).toMatchObject({
      accountId: 'sibling',
      openedAt: '2026-07-20T14:00:00.000Z',
      closedAt: '2026-07-20T14:01:00.000Z',
    })
  })

  it('reports complete when every normalized row has a closed, ordered interval', () => {
    const result = deepchartsRowsToPositionIntervals('sibling', [{
      symbol: 'NQU6',
      side: 'SELL',
      quantity: 2,
      openedAt: '2026-07-20T14:00:00.000Z',
      closedAt: '2026-07-20T14:10:00.000Z',
      openedAtPrecision: 'exact',
      closedAtPrecision: 'exact',
    }], { requestTimeOpenPositionProofVerified: true })

    expect(result.complete).toBe(true)
    expect(result.invalidRowCount).toBe(0)
    expect(result.invalidTimestampCount).toBe(0)
  })

  it('rejects missing symbols, unknown sides, and non-positive or non-finite quantities', () => {
    const result = deepchartsRowsToPositionIntervals('sibling', [
      { symbol: '', side: 'BUY', quantity: 1, openedAt: '2026-07-20T14:00:00Z', closedAt: '2026-07-20T14:01:00Z' },
      { symbol: 'MESU6', side: 'SIDEWAYS', quantity: 1, openedAt: '2026-07-20T14:00:00Z', closedAt: '2026-07-20T14:01:00Z' },
      { symbol: 'MESU6', side: 'SELL', quantity: 0, openedAt: '2026-07-20T14:00:00Z', closedAt: '2026-07-20T14:01:00Z' },
      { symbol: 'MESU6', side: 'SELL', quantity: Number.NaN, openedAt: '2026-07-20T14:00:00Z', closedAt: '2026-07-20T14:01:00Z' },
    ].map(row => ({
      ...row,
      openedAtPrecision: 'exact',
      closedAtPrecision: 'exact',
    })), { requestTimeOpenPositionProofVerified: true })

    expect(result.intervals).toEqual([])
    expect(result.complete).toBe(false)
    expect(result).toMatchObject({
      invalidRowCount: 4,
      invalidSymbolCount: 1,
      invalidSideCount: 1,
      invalidQuantityCount: 2,
    })
  })

  it('keeps a closed-history-only scan incomplete without frozen request-time open-position proof', () => {
    const result = deepchartsRowsToPositionIntervals('sibling', [{
      symbol: 'MESU6',
      side: 'BUY',
      quantity: 1,
      openedAt: '2026-07-20T14:00:00.000Z',
      closedAt: '2026-07-20T14:01:00.000Z',
      openedAtPrecision: 'exact',
      closedAtPrecision: 'exact',
    }])

    expect(result.intervals).toHaveLength(1)
    expect(result.invalidRowCount).toBe(0)
    expect(result.requestTimeOpenPositionProofVerified).toBe(false)
    expect(result.complete).toBe(false)
  })

  it('rejects date-only session labels as exact hedge-overlap timestamps', () => {
    const result = deepchartsRowsToPositionIntervals('sibling', [{
      symbol: 'MESU6',
      side: 'SELL',
      quantity: 1,
      openedAt: '2026-07-20T00:00:00.000Z',
      closedAt: '2026-07-21T00:00:00.000Z',
      openedAtPrecision: 'session_date',
      closedAtPrecision: 'session_date',
    }], { requestTimeOpenPositionProofVerified: true })

    expect(result.intervals).toEqual([])
    expect(result.inexactTimestampCount).toBe(1)
    expect(result.complete).toBe(false)
  })
})
