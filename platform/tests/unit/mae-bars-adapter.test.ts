import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sqlQuery: vi.fn() }))
vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))

import { getBars, BarsBudget, toDatabentoRawSymbol } from '@/lib/mae-bars-adapter'
import { reconstructPositionMae } from '@/lib/mae-reconstruction'
import { volumetricaGroupMaeByTradeId } from '@/lib/mae-reconstruction-adapter'

const OLD = '2026-07-14T14:00:00.000Z'
const OLD_END = '2026-07-14T15:00:00.000Z'
const req = (over: Record<string, any> = {}) => ({
  rawSymbol: 'MNQU6', startIso: OLD, endIso: OLD_END, schema: 'ohlcv-1m' as const, ...over,
})

const wire = (msOffset: number, low: number, high: number) => JSON.stringify({
  hd: { ts_event: String((Date.parse(OLD) + msOffset) * 1e6) },
  open: String(low * 1e9), high: String(high * 1e9), low: String(low * 1e9), close: String(high * 1e9),
})

describe('bars adapter — FAIL-CLOSED on every vendor failure (invariant 2)', () => {
  beforeEach(() => {
    mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [] })
    vi.unstubAllGlobals()
    process.env.DATABENTO_API_KEY = 'test-key'
  })

  it('no API key → unavailable, empty bars (never a clean claim)', async () => {
    delete process.env.DATABENTO_API_KEY
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r).toMatchObject({ source: 'unavailable', reason: 'no_api_key' })
    expect(r.bars).toEqual([])
  })

  it('T+1 guard refuses a window inside the last 24h (CME licensing)', async () => {
    const now = Date.now()
    const r = await getBars(req({
      startIso: new Date(now - 3600_000).toISOString(),
      endIso: new Date(now - 60_000).toISOString(),
    }), new BarsBudget(10_000))
    expect(r).toMatchObject({ source: 'unavailable', reason: 't_plus_one_guard' })
    expect(r.bars).toEqual([])
  })

  it('exhausted budget → unavailable, no fetch attempted', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const r = await getBars(req(), new BarsBudget(0))
    expect(r).toMatchObject({ source: 'unavailable', reason: 'budget_exhausted' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it.each([429, 500, 404])('vendor HTTP %s → unavailable', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status, text: async () => 'err' }))
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r.source).toBe('unavailable')
    expect(r.reason).toBe(`vendor_http_${status}`)
    expect(r.bars).toEqual([])
  })

  it('network throw → unavailable, and the reason NAMES the error class', async () => {

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNRESET')))
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r.source).toBe('unavailable')
    expect(r.reason).toBe('vendor_error:Error')

    expect(r.reason!.startsWith('vendor_error')).toBe(true)
  })

  it('names a TypeError distinctly from a generic Error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r.reason).toBe('vendor_error:TypeError')
  })

  it('a TIMEOUT is still budget_exhausted, not a vendor error', async () => {
    const e = new Error('aborted'); e.name = 'TimeoutError'
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(e))
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r.reason).toBe('budget_exhausted')
  })

  it('ANY unparseable record refuses the WHOLE window — a dropped row must never look like a quiet interval', async () => {
    const body = [wire(0, 100, 101), '{ this is not json', wire(120_000, 100, 101)].join('\n')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => body }))
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r).toMatchObject({ source: 'unavailable', reason: 'vendor_partial_response' })
    expect(r.bars).toEqual([])

    const inserts = mocks.sqlQuery.mock.calls.filter(c => String(c[0]).includes('INSERT INTO mae_bars_cache'))
    expect(inserts).toHaveLength(0)
  })

  it('a clean response decodes 1e-9 prices and ns timestamps, and IS cached', async () => {
    const body = [wire(0, 29450, 29480), wire(60_000, 29455, 29475)].join('\n')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => body }))
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r.source).toBe('vendor')
    expect(r.bars).toHaveLength(2)
    expect(r.bars[0]).toMatchObject({ low: 29450, high: 29480, timeIso: OLD })
    const inserts = mocks.sqlQuery.mock.calls.filter(c => String(c[0]).includes('INSERT INTO mae_bars_cache'))
    expect(inserts).toHaveLength(1)
  })

  it('a missing interval is NOT synthesised — forward-fill is gone, gaps stay gaps', async () => {

    const body = [wire(0, 100, 101), wire(120_000, 100, 101)].join('\n')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => body }))
    const r = await getBars(req(), new BarsBudget(10_000))
    expect(r.bars).toHaveLength(2)
  })
})

describe('superset batching is safe (now that forward-fill is gone)', () => {
  it('a wider bar window produces byte-identical bounds', () => {
    const T = Date.parse('2026-07-14T14:00:00.000Z')
    const iso = (ms: number) => new Date(ms).toISOString()
    const bar = (ms: number, low: number, high: number) => ({
      timeIso: iso(ms), open: (low + high) / 2, high, low, close: (low + high) / 2,
    })
    const position = {
      positionId: 'p1', symbol: 'MNQU6', side: 'LONG' as const,
      entries: [{ timeIso: iso(T), price: 29455, quantity: 5 }],
      exits: [{ timeIso: iso(T + 300_000), price: 29475, quantity: 5 }],
      realizedGrossPnl: 200,
    }
    const exact = Array.from({ length: 301 }, (_, i) => bar(T + i * 1000, 29450, 29480))

    const before = Array.from({ length: 3600 }, (_, i) => bar(T - (3600 - i) * 1000, 29000, 29480))
    const after = Array.from({ length: 3600 }, (_, i) => bar(T + 301_000 + i * 1000, 29000, 29480))
    const opts = { barResolutionSeconds: 1, denyLineUsd: 300 }
    const narrow = reconstructPositionMae({ position, bars: exact, ...opts })
    const wide = reconstructPositionMae({ position, bars: [...before, ...exact, ...after], ...opts })
    expect(wide.status).toBe(narrow.status)
    expect(wide.maeLowerBoundUsd).toBe(narrow.maeLowerBoundUsd)
    expect(wide.maeUpperBoundUsd).toBe(narrow.maeUpperBoundUsd)
    expect(narrow.status).toBe('clean_proven')
  })
})

describe('volumetricaGroupMaeByTradeId', () => {

  const row = (o: Record<string, any>) => ({
    tradeId: o.tradeId, contractId: o.contractId ?? 294569,
    exitDate: o.exitDate ?? 1784004648645,
    entryDate: o.entryDate ?? (o.exitDate ?? 1784004648645) - 300_000,
    isCloseTrade: o.isCloseTrade ?? false, maxDrawdown: o.maxDrawdown ?? null,
  })

  it('attributes the group-closing row MAE to its non-closing legs', () => {
    const m = volumetricaGroupMaeByTradeId([
      row({ tradeId: '121', isCloseTrade: false, maxDrawdown: null }),
      row({ tradeId: '123', isCloseTrade: true, maxDrawdown: -150 }),
    ] as any)
    expect(m.get('121')).toBe(150)
    expect(m.has('123')).toBe(false)
  })

  it('does NOT cross-contaminate a different contract or a leg outside the window', () => {
    const m = volumetricaGroupMaeByTradeId([

      row({ tradeId: 'a', isCloseTrade: false,
            entryDate: 1784004648645 - 3_900_000, exitDate: 1784004648645 - 3_600_000 }),
      row({ tradeId: 'b', isCloseTrade: true, maxDrawdown: -999 }),
      row({ tradeId: 'c', isCloseTrade: false, contractId: 1 }),
      row({ tradeId: 'd', isCloseTrade: true, contractId: 2, maxDrawdown: -50 }),
    ] as any)
    expect(m.has('a')).toBe(false)
    expect(m.has('c')).toBe(false)
  })

  it('DOES attribute a partial exit that closed EARLIER inside the window', () => {

    const m = volumetricaGroupMaeByTradeId([
      row({ tradeId: 'partial', isCloseTrade: false,
            entryDate: 1784004648645 - 300_000, exitDate: 1784004648645 - 120_000 }),
      row({ tradeId: 'final', isCloseTrade: true, maxDrawdown: -175 }),
    ] as any)
    expect(m.get('partial')).toBe(175)
  })

  it('refuses attribution when a row carries no entryDate — window unknowable', () => {
    const m = volumetricaGroupMaeByTradeId([
      { tradeId: 'noEntry', contractId: 294569, exitDate: 1784004648645, isCloseTrade: false, maxDrawdown: null },
      row({ tradeId: 'fin', isCloseTrade: true, maxDrawdown: -150 }),
    ] as any)
    expect(m.has('noEntry')).toBe(false)
  })

  it('never overwrites a leg that already carries its own maxDrawdown', () => {
    const m = volumetricaGroupMaeByTradeId([
      row({ tradeId: 'x', isCloseTrade: false, maxDrawdown: -10 }),
      row({ tradeId: 'y', isCloseTrade: true, maxDrawdown: -900 }),
    ] as any)
    expect(m.has('x')).toBe(false)
  })

  it('ATTRIBUTES NOTHING when a key has two competing finals', () => {

    const m = volumetricaGroupMaeByTradeId([
      row({ tradeId: 'leg', isCloseTrade: false }),
      row({ tradeId: 'f1', isCloseTrade: true, maxDrawdown: -20 }),
      row({ tradeId: 'f2', isCloseTrade: true, maxDrawdown: -300 }),
    ] as any)
    expect(m.has('leg')).toBe(false)
  })

  it('drops a null maxDrawdown rather than reading it as an exact $0 MAE', () => {
    const m = volumetricaGroupMaeByTradeId([
      row({ tradeId: 'leg', isCloseTrade: false }),
      row({ tradeId: 'fin', isCloseTrade: true, maxDrawdown: null }),
    ] as any)
    expect(m.has('leg')).toBe(false)
  })
})

describe('toDatabentoRawSymbol year handling', () => {
  it('maps a 4-digit year via the spaced form', () => {
    expect(toDatabentoRawSymbol('MNQ 09-2026')).toBe('MNQU6')
  })
  it('preserves digit-bearing roots', () => {
    expect(toDatabentoRawSymbol('M2KU6')).toBe('M2KU6')
    expect(toDatabentoRawSymbol('M6EU6')).toBe('M6EU6')
  })
})

describe('bounded retry on TRANSIENT vendor failures (2026-07-28)', () => {

  const okBody = () => [wire(0, 100, 101)].join('\n')

  it('recovers a window when the FIRST attempt throws and the second succeeds', async () => {
    const f = vi.fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => okBody() })
    vi.stubGlobal('fetch', f)
    const r = await getBars(req(), new BarsBudget(30_000))
    expect(r.source).toBe('vendor')
    expect(r.bars.length).toBe(1)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('retries a 429 and a 5xx', async () => {
    for (const status of [429, 503]) {
      const f = vi.fn()
        .mockResolvedValueOnce({ ok: false, status, text: async () => 'x' })
        .mockResolvedValueOnce({ ok: true, status: 200, text: async () => okBody() })
      vi.stubGlobal('fetch', f)
      const r = await getBars(req(), new BarsBudget(30_000))
      expect(r.source, String(status)).toBe('vendor')
      expect(f).toHaveBeenCalledTimes(2)
    }
  })

  it('does NOT retry a 4xx — deterministic, retrying only burns budget', async () => {
    const f = vi.fn().mockResolvedValue({ ok: false, status: 422, text: async () => 'bad symbol' })
    vi.stubGlobal('fetch', f)
    const r = await getBars(req(), new BarsBudget(30_000))
    expect(r.reason).toBe('vendor_http_422')
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('gives up after the attempt cap and reports the LAST reason', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('fetch failed'))
    vi.stubGlobal('fetch', f)
    const r = await getBars(req(), new BarsBudget(30_000))
    expect(r.reason).toBe('vendor_error:TypeError')
    expect(f).toHaveBeenCalledTimes(3)
  })

  it('a TIMEOUT never retries — the budget is already spent', async () => {
    const e = new Error('aborted'); e.name = 'TimeoutError'
    const f = vi.fn().mockRejectedValue(e)
    vi.stubGlobal('fetch', f)
    const r = await getBars(req(), new BarsBudget(30_000))
    expect(r.reason).toBe('budget_exhausted')
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('does not retry when the budget cannot absorb the backoff', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('fetch failed'))
    vi.stubGlobal('fetch', f)
    const r = await getBars(req(), new BarsBudget(2_000))
    expect(f).toHaveBeenCalledTimes(1)
    expect(r.reason).toBe('vendor_error:TypeError')
  })
})

describe('THE WC BUG: a fractional budget threw RangeError before reaching the vendor', () => {

  it('AbortSignal.timeout genuinely rejects a fractional delay (the mechanism)', () => {
    expect(() => AbortSignal.timeout(1234.5)).toThrow(RangeError)
    expect(() => AbortSignal.timeout(1234)).not.toThrow()
  })

  it('a fractionally-constructed budget still yields INTEGER milliseconds', () => {
    const b = new BarsBudget(27_000 * 0.6 + 0.7)
    expect(Number.isInteger(b.remainingMs())).toBe(true)
  })

  it('the exact production derivation (remaining - remaining*0.4) stays integer', () => {
    const parent = new BarsBudget(45_137)
    const reserve = parent.remainingMs() * 0.4
    const prefetch = new BarsBudget(Math.max(0, parent.remainingMs() - reserve))
    expect(Number.isInteger(prefetch.remainingMs())).toBe(true)
  })

  it('END TO END: a fractional budget no longer produces vendor_error:RangeError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => [wire(0, 100, 101)].join('\n'),
    }))
    const fractional = new BarsBudget(30_000 * 0.6 + 0.3)
    const r = await getBars(req(), fractional)
    expect(r.reason).not.toBe('vendor_error:RangeError')
    expect(r.source).toBe('vendor')
  })
})
