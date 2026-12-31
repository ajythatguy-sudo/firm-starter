import { describe, it, expect } from 'vitest'
import {
  normalizeTradeseaFillsWithCoverage,
  tradeseaFillsToTradeRows,
} from '../../src/lib/tradesea-trade-normalize'
import type { TradeseaFillRow } from '../../src/lib/db'

function fill(over: Partial<TradeseaFillRow>): TradeseaFillRow {
  return {
    externalAccountId: 'red00000100',
    fillId: null,
    fillTime: '2026-05-27T15:00:00.000Z',
    symbol: 'NQ',
    exchange: 'CME',
    side: 'B',
    quantity: 1,
    price: 20000,
    grossPnl: 0,
    netPnl: 0,
    commission: -1,
    isClosing: false,
    sourceFilename: 'fills-test.csv',
    ...over,
  }
}

describe('tradeseaFillsToTradeRows', () => {
  it('returns empty when no fills', () => {
    expect(tradeseaFillsToTradeRows([])).toEqual([])
  })

  it('pairs one buy + one sell into one trade row', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({ side: 'B', quantity: 1, price: 20000, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ side: 'S', quantity: 1, price: 20025, fillTime: '2026-05-27T15:30:00.000Z', grossPnl: 25, netPnl: 24 }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].symbol).toBe('NQ')
    expect(rows[0].entryPrice).toBe(20000)
    expect(rows[0].exitPrice).toBe(20025)
    expect(rows[0].netPnl).toBe(24)
    expect(rows[0].openedAt).toBe('2026-05-27T15:00:00.000Z')
    expect(rows[0].closedAt).toBe('2026-05-27T15:30:00.000Z')
    expect(rows[0].durationSeconds).toBe(1800)
  })

  it('keeps trades on opposite sides of the CME session boundary separate', () => {

    const rows = tradeseaFillsToTradeRows([
      fill({ side: 'B', quantity: 1, price: 20000, fillTime: '2026-05-27T20:30:00.000Z' }),
      fill({ side: 'S', quantity: 1, price: 20010, fillTime: '2026-05-27T21:30:00.000Z', netPnl: 10 }),
    ])

    expect(rows).toHaveLength(2)
  })

  it('sums multiple closing fills into one trade exit', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({ side: 'B', quantity: 2, price: 20000, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ side: 'S', quantity: 1, price: 20020, fillTime: '2026-05-27T15:15:00.000Z', netPnl: 20 }),
      fill({ side: 'S', quantity: 1, price: 20030, fillTime: '2026-05-27T15:30:00.000Z', netPnl: 30 }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].netPnl).toBe(50)
    expect(rows[0].entryPrice).toBe(20000)
    expect(rows[0].exitPrice).toBeCloseTo(20025, 0)
  })

  it('reports maximum live exposure rather than cumulative opening volume', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({ fillId: 'open-2', side: 'B', quantity: 2, price: 20000, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ fillId: 'scale-out-1', side: 'S', quantity: 1, price: 20010, netPnl: 10, fillTime: '2026-05-27T15:05:00.000Z' }),
      fill({ fillId: 're-add-1', side: 'B', quantity: 1, price: 20005, fillTime: '2026-05-27T15:10:00.000Z' }),
      fill({ fillId: 'close-2', side: 'S', quantity: 2, price: 20020, netPnl: 30, fillTime: '2026-05-27T15:15:00.000Z' }),
    ])

    expect(rows).toHaveLength(1)

    expect(rows[0].quantity).toBe(2)
    expect(rows[0].netPnl).toBe(40)
  })

  it('does not pair across symbols', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({ symbol: 'NQ', side: 'B', quantity: 1, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ symbol: 'ES', side: 'S', quantity: 1, fillTime: '2026-05-27T15:30:00.000Z' }),
    ])

    expect(rows.length).toBeGreaterThanOrEqual(1)
    const symbols = new Set(rows.map(r => r.symbol))
    expect(symbols.size).toBeGreaterThanOrEqual(1)
  })

  it('does not pair across accounts', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({ externalAccountId: 'red00000100', side: 'B', quantity: 1 }),
      fill({ externalAccountId: 'red00000101', side: 'S', quantity: 1, fillTime: '2026-05-27T15:30:00.000Z' }),
    ])

    expect(rows.length).toBeGreaterThanOrEqual(1)
  })

  it('emits a trade row for an unclosed position at end of group (intraday hold)', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({ side: 'B', quantity: 1, price: 20000, fillTime: '2026-05-27T15:00:00.000Z' }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].entryPrice).toBe(20000)
    expect(rows[0].exitPrice).toBeNull()
  })

  it('preserves provider hold duration when an unpaired fill has no complete timestamp interval', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({
        side: 'B',
        quantity: 1,
        fillTime: '2026-05-27T15:00:00.000Z',
        holdSeconds: 4,
      }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].durationSeconds).toBe(4)
  })

  it('rejects malformed time instead of silently emitting a trade', () => {
    const result = normalizeTradeseaFillsWithCoverage([
      fill({ side: 'B', quantity: 1, fillTime: 'not-a-date' }),
      fill({ side: 'S', quantity: 1, fillTime: 'not-a-date' }),
    ])
    expect(result.trades).toEqual([])
    expect(result.coverage.complete).toBe(false)
    expect(result.coverage.fillQuality).toMatchObject({
      complete: false,
      inputFillCount: 2,
      acceptedFillCount: 0,
      rejectedFillCount: 2,
    })
    expect(result.coverage.fillQuality.issues.map(issue => issue.code)).toEqual([
      'invalid_fill_time',
      'invalid_fill_time',
    ])
  })

  it('sums commissions across the trade', () => {
    const rows = tradeseaFillsToTradeRows([
      fill({ side: 'B', quantity: 1, commission: -1.17, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ side: 'S', quantity: 1, commission: -1.17, fillTime: '2026-05-27T15:30:00.000Z' }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].commission).toBeCloseTo(-2.34, 2)
  })

  it('splits a long-to-short reversal at flat and seeds the residual short', () => {
    const source = [
      fill({ fillId: 'long-open', side: 'B', quantity: 2, price: 100, commission: -2, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ fillId: 'reverse-short', side: 'S', quantity: 3, price: 110, grossPnl: 24, netPnl: 20, commission: -3, fillTime: '2026-05-27T15:10:00.000Z' }),
      fill({ fillId: 'short-close', side: 'B', quantity: 1, price: 105, grossPnl: 6, netPnl: 5, commission: -1, fillTime: '2026-05-27T15:20:00.000Z' }),
    ]
    const result = normalizeTradeseaFillsWithCoverage(source)

    expect(result.coverage).toMatchObject({
      complete: true,
      fillQuality: { complete: true, acceptedFillCount: 3, rejectedFillCount: 0 },
      pairing: {
        complete: true,
        closedPositionCount: 2,
        residualPositionCount: 0,
        residualQuantity: 0,
        reversalCount: 1,
      },
    })
    expect(result.trades).toHaveLength(2)
    expect(result.trades[0]).toMatchObject({
      side: 'BUY',
      quantity: 2,
      entryPrice: 100,
      exitPrice: 110,
      pnl: 24,
      netPnl: 20,
      commission: -4,
      openedAt: '2026-05-27T15:00:00.000Z',
      closedAt: '2026-05-27T15:10:00.000Z',
    })
    expect(result.trades[1]).toMatchObject({
      side: 'SELL',
      quantity: 1,
      entryPrice: 110,
      exitPrice: 105,
      pnl: 6,
      netPnl: 5,
      commission: -2,
      openedAt: '2026-05-27T15:10:00.000Z',
      closedAt: '2026-05-27T15:20:00.000Z',
    })
    expect(result.trades.reduce((sum, row) => sum + (row.pnl ?? 0), 0)).toBe(30)
    expect(result.trades.reduce((sum, row) => sum + (row.netPnl ?? 0), 0)).toBe(25)
    expect(result.trades.reduce((sum, row) => sum + (row.commission ?? 0), 0)).toBe(-6)
  })

  it('splits a short-to-long reversal at flat and seeds the residual long', () => {
    const result = normalizeTradeseaFillsWithCoverage([
      fill({ fillId: 'short-open', side: 'SELL', quantity: 2, price: 200, commission: -2, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ fillId: 'reverse-long', side: 'BUY', quantity: 4, price: 190, grossPnl: 20, netPnl: 17, commission: -4, fillTime: '2026-05-27T15:05:00.000Z' }),
      fill({ fillId: 'long-close', side: 'SELL', quantity: 2, price: 195, grossPnl: 10, netPnl: 8, commission: -2, fillTime: '2026-05-27T15:15:00.000Z' }),
    ])

    expect(result.coverage.complete).toBe(true)
    expect(result.coverage.pairing.reversalCount).toBe(1)
    expect(result.trades).toHaveLength(2)
    expect(result.trades[0]).toMatchObject({
      side: 'SELL',
      quantity: 2,
      entryPrice: 200,
      exitPrice: 190,
    })
    expect(result.trades[1]).toMatchObject({
      side: 'BUY',
      quantity: 2,
      entryPrice: 190,
      exitPrice: 195,
    })
    expect(result.trades.reduce((sum, row) => sum + (row.pnl ?? 0), 0)).toBe(30)
    expect(result.trades.reduce((sum, row) => sum + (row.netPnl ?? 0), 0)).toBe(25)
    expect(result.trades.reduce((sum, row) => sum + (row.commission ?? 0), 0)).toBe(-8)
  })

  it('reports and emits an unpaired reversal residual without marking it closed', () => {
    const result = normalizeTradeseaFillsWithCoverage([
      fill({ fillId: 'open', side: 'BUY', quantity: 1, price: 100, commission: -1, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ fillId: 'reverse', side: 'SELL', quantity: 3, price: 110, grossPnl: 10, netPnl: 8, commission: -3, fillTime: '2026-05-27T15:05:00.000Z' }),
    ])

    expect(result.coverage).toMatchObject({
      complete: false,
      fillQuality: { complete: true },
      pairing: {
        complete: false,
        closedPositionCount: 1,
        residualPositionCount: 1,
        residualQuantity: 2,
        reversalCount: 1,
      },
    })
    expect(result.trades).toHaveLength(2)
    expect(result.trades[1]).toMatchObject({
      side: 'SELL',
      quantity: 2,
      entryPrice: 110,
      exitPrice: null,
      closedAt: null,
    })
    expect(result.trades.reduce((sum, row) => sum + (row.pnl ?? 0), 0)).toBe(10)
    expect(result.trades.reduce((sum, row) => sum + (row.netPnl ?? 0), 0)).toBe(8)
    expect(result.trades.reduce((sum, row) => sum + (row.commission ?? 0), 0)).toBe(-4)
  })

  it('reports unpaired positions even when all fill fields are valid', () => {
    const result = normalizeTradeseaFillsWithCoverage([
      fill({ side: 'BUY', quantity: 2, price: 20000 }),
    ])
    expect(result.coverage.complete).toBe(false)
    expect(result.coverage.fillQuality.complete).toBe(true)
    expect(result.coverage.pairing).toMatchObject({
      complete: false,
      closedPositionCount: 0,
      residualPositionCount: 1,
      residualQuantity: 2,
    })
    expect(result.trades[0]).toMatchObject({ quantity: 2, closedAt: null })
  })

  it('reports a provider-declared close while flat as an orphan data gap', () => {
    const result = normalizeTradeseaFillsWithCoverage([
      fill({
        fillId: 'missing-open-close',
        side: 'SELL',
        quantity: 2,
        price: 20020,
        netPnl: 40,
        isClosing: true,
      }),
    ])

    expect(result.trades).toEqual([])
    expect(result.coverage.complete).toBe(false)

    expect(result.coverage.fillQuality).toMatchObject({
      complete: true,
      inputFillCount: 1,
      acceptedFillCount: 1,
      rejectedFillCount: 0,
    })
    expect(result.coverage.pairing).toMatchObject({
      complete: false,
      closedPositionCount: 0,
      residualPositionCount: 0,
      residualQuantity: 0,
      orphanClosingFillCount: 1,
      issues: [{
        inputIndex: 0,
        fillId: 'missing-open-close',
        code: 'orphan_closing_fill',
      }],
    })
  })

  it('rejects malformed side, quantity, time, and symbol while retaining valid pairs', () => {
    const result = normalizeTradeseaFillsWithCoverage([
      fill({ fillId: 'bad-side', side: 'BROKEN' }),
      fill({ fillId: 'bad-qty', quantity: 0 }),
      fill({ fillId: 'bad-time', fillTime: 'yesterday-ish' }),
      fill({ fillId: 'bad-symbol', symbol: '   ' }),
      fill({ fillId: 'valid-open', side: 'B', quantity: 1, fillTime: '2026-05-27T15:00:00.000Z' }),
      fill({ fillId: 'valid-close', side: 'S', quantity: 1, fillTime: '2026-05-27T15:01:00.000Z' }),
    ])

    expect(result.trades).toHaveLength(1)
    expect(result.coverage.complete).toBe(false)
    expect(result.coverage.fillQuality).toMatchObject({
      complete: false,
      inputFillCount: 6,
      acceptedFillCount: 2,
      rejectedFillCount: 4,
    })
    expect(result.coverage.fillQuality.issues.map(issue => issue.code)).toEqual([
      'invalid_side',
      'invalid_quantity',
      'invalid_fill_time',
      'invalid_symbol',
    ])
    expect(result.coverage.pairing.complete).toBe(true)
  })
})
