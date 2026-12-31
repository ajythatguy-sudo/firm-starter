import { describe, expect, it, vi } from 'vitest'

import {
  normalizeHistoricalTradesResponse,
  normalizeTradeRow,
} from '@/lib/volumetrica'

const symbolMap = new Map<number, string>()

describe('normalizeTradeRow DeepCharts timestamp provenance', () => {
  it('marks provider entryDate/exitDate epochs as exact execution instants', () => {
    const row = normalizeTradeRow({
      tradeId: 'exact',
      symbolName: 'MESU6',
      quantity: 1,
      entryDate: Date.parse('2026-07-20T14:00:00.000Z'),
      exitDate: Date.parse('2026-07-20T14:01:00.000Z'),
      entrySessionDate: '2026-07-20',
      exitSessionDate: '2026-07-20',
      entryPrice: 6000,
      exitPrice: 6001,
      grossPl: 10,
      netPl: 8.5,
    }, symbolMap)

    expect(row).toMatchObject({
      openedAt: '2026-07-20T14:00:00.000Z',
      closedAt: '2026-07-20T14:01:00.000Z',
      openedAtPrecision: 'exact',
      closedAtPrecision: 'exact',
      openedAtSource: 'provider_epoch',
      closedAtSource: 'provider_epoch',
      side: 'BUY',
      quantity: 1,
    })
  })

  it('keeps date-only session labels explicitly inexact', () => {
    const row = normalizeTradeRow({
      tradeId: 'session-only',
      symbolName: 'MESU6',
      quantity: -1,
      entrySessionDate: '2026-07-20',
      exitSessionDate: '2026-07-21',
      entryPrice: 6000,
      exitPrice: 5999,
      grossPl: 10,
      netPl: 8.5,
    }, symbolMap)

    expect(row).toMatchObject({
      openedAtPrecision: 'session_date',
      closedAtPrecision: 'session_date',
      openedAtSource: 'provider_session_date',
      closedAtSource: 'provider_session_date',
      side: 'SELL',
    })
  })

  it('prefers a full provider timestamp over a date-only session fallback', () => {
    const row = normalizeTradeRow({
      tradeId: 'timestamp-fallback',
      symbolName: 'MESU6',
      quantity: 1,
      openedAt: '2026-07-20T14:00:00.000Z',
      closedAt: '2026-07-20T14:01:00.000Z',
      entrySessionDate: '2026-07-20',
      exitSessionDate: '2026-07-20',
    }, symbolMap)

    expect(row).toMatchObject({
      openedAtPrecision: 'exact',
      closedAtPrecision: 'exact',
      openedAtSource: 'provider_timestamp',
      closedAtSource: 'provider_timestamp',
    })
  })

  it('does not coerce malformed numeric or side fields into canonical zero values', () => {
    const row = normalizeTradeRow({
      tradeId: 'bad-fields',
      symbolName: 'MESU6',
      side: 'SIDEWAYS',
      quantity: 'bad',
      entryPrice: '',
      exitPrice: 'not-a-price',
      grossPl: null,
      netPl: Number.NaN,
    }, symbolMap)

    expect(row).toMatchObject({
      side: null,
      quantity: null,
      entryPrice: null,
      exitPrice: null,
      grossPnl: null,
      netPnl: null,
    })
  })
})

describe('normalizeHistoricalTradesResponse', () => {
  it('accepts the flat and observed wrapped trade arrays', () => {
    const flat = [{ tradeId: 'flat' }]
    expect(normalizeHistoricalTradesResponse({ success: true, data: flat }).data).toBe(flat)

    const wrapped = [{ tradeId: 'wrapped' }]
    expect(normalizeHistoricalTradesResponse({
      success: true,
      data: { trades: wrapped, netProfit: [] },
    })).toMatchObject({ success: true, data: wrapped })
  })

  it('turns an unknown successful envelope into an explicit fetch failure', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = normalizeHistoricalTradesResponse({
      success: true,
      data: { rows: [], summary: {} },
    })

    expect(result).toMatchObject({
      success: false,
      message: 'HistoricalTrades returned an unsupported response shape.',
    })
    expect(result.data).toBeUndefined()
    warning.mockRestore()
  })
})
