import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BarsBudget } from '@/lib/mae-bars-adapter'
import {
  clearMaeQuoteWindowCacheForTests,
  reconstructPositionMaeFromQuotes,
} from '@/lib/mae-quote-reconstruction'

const T = Date.parse('2026-08-10T15:04:34.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function response(rows: any[]): Response {
  return new Response(rows.map(row => JSON.stringify(row)).join('\n') + '\n', { status: 200 })
}

function quote(at: number, bid: number, ask: number) {
  return {
    hd: { ts_event: iso(at) },
    levels: [{ bid_px: String(bid), ask_px: String(ask) }],
  }
}

describe('MBP-1 MAE quote proof', () => {
  beforeEach(() => {
    process.env.DATABENTO_API_KEY = 'test-key'
    clearMaeQuoteWindowCacheForTests()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.DATABENTO_API_KEY
  })

  it('proves clean from the executable-side quote upper bound without a calibration factor', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response([
      quote(T - 1000, 29_799, 29_799.5),
      quote(T, 29_798.75, 29_799.5),
      quote(T + 1000, 29_790, 29_822.75),
      quote(T + 2000, 29_800, 29_801),
    ])))
    const result = await reconstructPositionMaeFromQuotes({
      position: {
        positionId: 'louis',
        symbol: 'NQU6',
        side: 'SHORT',
        entries: [{ timeIso: iso(T), price: 29_799.25, quantity: 2 }],
        exits: [{ timeIso: iso(T + 2000), price: 29_800, quantity: 2 }],
        realizedGrossPnl: -30,
      },
      denyLineUsd: 1000,
      budget: new BarsBudget(5000),
    })
    expect(result).toMatchObject({
      status: 'clean_proven',
      maeUpperBoundUsd: 940,
    })
  })

  it('keeps an upper bound at or above the line unresolved, never a fabricated breach', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response([
      quote(T - 1000, 29_799, 29_799.5),
      quote(T, 29_798.75, 29_799.5),
      quote(T + 1000, 29_790, 29_830),
      quote(T + 2000, 29_800, 29_801),
    ])))
    const result = await reconstructPositionMaeFromQuotes({
      position: {
        positionId: 'near-line',
        symbol: 'NQU6',
        side: 'SHORT',
        entries: [{ timeIso: iso(T), price: 29_799.25, quantity: 2 }],
        exits: [{ timeIso: iso(T + 2000), price: 29_800, quantity: 2 }],
        realizedGrossPnl: -30,
      },
      denyLineUsd: 1000,
      budget: new BarsBudget(5000),
    })
    expect(result.status).toBe('unresolved')
    expect(result.reason).toBe('quote_upper_not_clean')
    expect(result.status).not.toBe('breach_proven')
  })

  it('enumerates feasible dense same-second entry/exit orderings', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response([
      quote(T - 1000, 4999, 5000),
      quote(T, 4980, 5020),
      quote(T + 1000, 4999, 5001),
    ])))
    const result = await reconstructPositionMaeFromQuotes({
      position: {
        positionId: 'dense',
        symbol: 'MESU6',
        side: 'LONG',
        entries: [
          { timeIso: iso(T), price: 5000, quantity: 1 },
          { timeIso: iso(T), price: 5001, quantity: 1 },
        ],
        exits: [
          { timeIso: iso(T), price: 5002, quantity: 1 },
          { timeIso: iso(T + 1000), price: 5001, quantity: 1 },
        ],
        realizedGrossPnl: 10,
        orderAmbiguousInstantsMs: [T],
      },
      denyLineUsd: 1000,
      budget: new BarsBudget(5000),
    })
    expect(result.status).toBe('clean_proven')
    expect(result.maeUpperBoundUsd).toBeLessThan(1000)
  })
})
