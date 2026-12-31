import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ sqlQuery: vi.fn() }))
vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))

import { reconstructPositionMae, reconstructPositionMaeConsideringOrder, isExpectedBarGap } from '@/lib/mae-reconstruction'
import { positionsFromWealthcharts } from '@/lib/mae-reconstruction-adapter'
import { getBars, BarsBudget } from '@/lib/mae-bars-adapter'

const T = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function mv(o: Partial<any> = {}): any {
  return {
    providerTradeId: 'uuid-1',
    movementType: 'EnterLong',
    movementQuantity: 5,
    executionTimeVerified: true,
    fillTime: iso(T),
    symbol: 'CM.MESU6',
    price: 5000,
    netPnl: 0,
    commission: 0,
    ...o,
  }
}

describe('M1 — an entry and an exit at the SAME instant have no provable order', () => {

  const sameInstantGroup = (dir: 'LONG' | 'SHORT') => {
    const enter = dir === 'LONG' ? 'EnterLong' : 'EnterShort'
    const exit = dir === 'LONG' ? 'ExitLong' : 'ExitShort'
    return [
      mv({ movementType: enter, movementQuantity: 10, price: 5000, fillTime: iso(T) }),
      mv({ movementType: exit, movementQuantity: 5, price: 5010, fillTime: iso(T + 60_000) }),

      mv({ movementType: exit, movementQuantity: 2, price: 5030, fillTime: iso(T + 120_000) }),
      mv({ movementType: enter, movementQuantity: 2, price: 5020, fillTime: iso(T + 120_000) }),
      mv({ movementType: exit, movementQuantity: 5, price: 5008, fillTime: iso(T + 240_000),
           netPnl: 550, commission: 0, isClosing: true }),
    ]
  }

  it('EMITS the group with its ambiguous instant (was: refuse) — LONG', () => {

    const { positions, skipped } = positionsFromWealthcharts(sameInstantGroup('LONG'))
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].orderAmbiguousInstantsMs).toEqual([T + 120_000])
  })

  it('THE ENVELOPE COVERS THE EXIT-FIRST BASIS — the exact fixture that forced the old refusal', () => {

    const { positions } = positionsFromWealthcharts(sameInstantGroup('LONG'))
    const bars = [
      { timeIso: iso(T), open: 5000, high: 5011, low: 4999, close: 5010 },
      { timeIso: iso(T + 60_000), open: 5010, high: 5011, low: 4999, close: 5010 },
      { timeIso: iso(T + 120_000), open: 5020, high: 5031, low: 5015, close: 5020 },
      { timeIso: iso(T + 180_000), open: 5020, high: 5031, low: 4980, close: 5008 },
    ]
    const r = reconstructPositionMaeConsideringOrder({
      position: positions[0], bars, barResolutionSeconds: 60, denyLineUsd: 675,
    })
    expect(r.maeUpperBoundUsd).toBeGreaterThanOrEqual(700)
    expect(r.status).not.toBe('clean_proven')

    const wide = reconstructPositionMaeConsideringOrder({
      position: positions[0], bars, barResolutionSeconds: 60, denyLineUsd: 2000,
    })
    expect(wide.status).toBe('clean_proven')
  })

  it('EMITS the mirror case (SHORT)', () => {
    const { positions, skipped } = positionsFromWealthcharts(sameInstantGroup('SHORT'))
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].orderAmbiguousInstantsMs).toEqual([T + 120_000])
  })

  it('still builds a normal scale-in/scale-out group when no instant is shared', () => {
    const rows = [
      mv({ movementType: 'EnterLong', movementQuantity: 10, price: 5000, fillTime: iso(T) }),
      mv({ movementType: 'ExitLong', movementQuantity: 5, price: 5010, fillTime: iso(T + 60_000) }),
      mv({ movementType: 'EnterLong', movementQuantity: 2, price: 5020, fillTime: iso(T + 120_000) }),
      mv({ movementType: 'ExitLong', movementQuantity: 7, price: 5008, fillTime: iso(T + 240_000),
           netPnl: 550, commission: 0, isClosing: true }),
    ]
    const { positions, skipped } = positionsFromWealthcharts(rows)
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
  })
})

describe('M2 — a fill inside a gap classified "market closed"', () => {

  const runMonday1630 = (side: 'LONG' | 'SHORT') => reconstructPositionMae({
    position: {
      positionId: 'p', symbol: 'MESU6', side,
      entries: [{ timeIso: '2026-07-13T21:30:00Z', price: 5000, quantity: 1 }],
      exits: [{ timeIso: '2026-07-13T22:02:00Z', price: side === 'LONG' ? 5001 : 4999, quantity: 1 }],
      realizedGrossPnl: 5,
    },
    bars: [
      { timeIso: '2026-07-13T22:00:00Z', open: 5000, high: 5001, low: 4999, close: 5001 },
      { timeIso: '2026-07-13T22:01:00Z', open: 5000, high: 5001, low: 4999, close: 5001 },
    ],
    barResolutionSeconds: 60, denyLineUsd: 300,
  })

  it('the gap really is classified as an expected closure', () => {

    expect(isExpectedBarGap('2026-07-13T21:30:00Z', '2026-07-13T22:00:00Z')).toBe(true)
  })

  it('refuses to prove clean when a fill sits inside that excused interval (LONG)', () => {
    const r = runMonday1630('LONG')
    expect(r.status).not.toBe('clean_proven')
    expect(r.maeUpperBoundUsd).toBeNull()
    expect(r.reason).toBe('leg_without_covering_bar')
  })

  it('refuses the SHORT mirror too', () => {
    const r = runMonday1630('SHORT')
    expect(r.status).not.toBe('clean_proven')
    expect(r.maeUpperBoundUsd).toBeNull()
  })

  it('a legitimate position HELD ACROSS the silent break still behaves as before', () => {

    const r = reconstructPositionMae({
      position: {
        positionId: 'p', symbol: 'MESU6', side: 'LONG',
        entries: [{ timeIso: '2026-07-13T20:30:00Z', price: 5000, quantity: 1 }],
        exits: [{ timeIso: '2026-07-13T23:30:00Z', price: 5001, quantity: 1 }],
        realizedGrossPnl: 5,
      },
      bars: [
        ...Array.from({ length: 30 }, (_, i) => ({
          timeIso: iso(Date.parse('2026-07-13T20:30:00Z') + i * 60_000),
          open: 5000, high: 5001, low: 4999, close: 5000,
        })),

        ...Array.from({ length: 90 }, (_, i) => ({
          timeIso: iso(Date.parse('2026-07-13T22:00:00Z') + i * 60_000),
          open: 5000, high: 5001, low: 4999, close: 5001,
        })),
      ],
      barResolutionSeconds: 60, denyLineUsd: 300,
    })
    expect(r.reason).not.toBe('leg_without_covering_bar')
    expect(r.status).toBe('clean_proven')
  })
})

describe('M2b — an ENTRY needs a CONTAINING bar; abutting is for EXITS only', () => {

  const entryInGap = (resSec: 60 | 1) => {
    const step = resSec * 1000
    const preStart = Date.parse('2026-07-13T21:30:00Z') - step
    return reconstructPositionMae({
      position: {
        positionId: 'p', symbol: 'MESU6', side: 'LONG',
        entries: [{ timeIso: '2026-07-13T21:30:00Z', price: 5000, quantity: 1 }],
        exits: [{ timeIso: '2026-07-13T22:02:00Z', price: 5001, quantity: 1 }],
        realizedGrossPnl: 5,
      },
      bars: [

        { timeIso: iso(preStart), open: 5000, high: 5001, low: 4999, close: 5000 },
        { timeIso: '2026-07-13T22:00:00Z', open: 5000, high: 5001, low: 4999, close: 5001 },
        { timeIso: '2026-07-13T22:01:00Z', open: 5000, high: 5001, low: 4999, close: 5001 },
      ],
      barResolutionSeconds: resSec, denyLineUsd: 300,
    })
  }

  it.each([[60], [1]] as const)(
    'refuses an entry inside the maintenance gap at %ss resolution', (resSec) => {
      const r = entryInGap(resSec as 60 | 1)
      expect(r.status).not.toBe('clean_proven')
      expect(r.maeUpperBoundUsd).toBeNull()
      expect(r.reason).toBe('leg_without_covering_bar')
    })

  it('an EXIT abutting the last bar is still accepted (the exception survives)', () => {
    const T0 = Date.parse('2026-07-14T14:00:00.000Z')
    const r = reconstructPositionMae({
      position: {
        positionId: 'p', symbol: 'MESU6', side: 'LONG',
        entries: [{ timeIso: iso(T0), price: 5000, quantity: 1 }],
        exits: [{ timeIso: iso(T0 + 300_000), price: 5001, quantity: 1 }],
        realizedGrossPnl: 5,
      },

      bars: Array.from({ length: 5 }, (_, i) => ({
        timeIso: iso(T0 + i * 60_000), open: 5000, high: 5002, low: 4999, close: 5001,
      })),
      barResolutionSeconds: 60, denyLineUsd: 300,
    })
    expect(r.status).toBe('clean_proven')
  })
})

describe('M3 — cached bars must not bypass the parser guards', () => {
  const OLD = '2026-07-14T14:00:00.000Z'
  const OLD_END = '2026-07-14T15:00:00.000Z'
  const req = { rawSymbol: 'MNQU6', startIso: OLD, endIso: OLD_END, schema: 'ohlcv-1m' as const }

  beforeEach(() => {
    mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [] })
    vi.unstubAllGlobals()
    process.env.DATABENTO_API_KEY = 'test-key'
  })

  const serveCachedRow = (bars: any[]) => {
    mocks.sqlQuery.mockImplementation(async (q: string) =>
      String(q).includes('SELECT bars_json')
        ? { rows: [{ bars_json: JSON.stringify(bars) }] }
        : { rows: [] })
  }

  it('the cache key is PARSER-VERSIONED, so pre-fix rows cannot be found at all', async () => {

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => 'x' }))
    await getBars(req, new BarsBudget(10_000))
    const select = mocks.sqlQuery.mock.calls.find(c => String(c[0]).includes('SELECT bars_json'))
    expect(String(select?.[1]?.[0])).toMatch(/^v\d+\|/)
  })

  it('rejects a cached row carrying a NULL-decoded zero price', async () => {

    serveCachedRow([{ timeIso: OLD, open: 29455, high: 29460, low: 0, close: 29455 }])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => 'x' }))
    const r = await getBars(req, new BarsBudget(10_000))
    expect(r.source).not.toBe('cache')
  })

  it('rejects a structurally impossible cached bar (low above high)', async () => {
    serveCachedRow([{ timeIso: OLD, open: 29455, high: 29450, low: 29460, close: 29455 }])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => 'x' }))
    const r = await getBars(req, new BarsBudget(10_000))
    expect(r.source).not.toBe('cache')
  })

  it('rejects cached bars that fall outside the requested window', async () => {
    serveCachedRow([{ timeIso: '2026-01-01T00:00:00.000Z', open: 1, high: 2, low: 1, close: 2 }])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => 'x' }))
    const r = await getBars(req, new BarsBudget(10_000))
    expect(r.source).not.toBe('cache')
  })

  it('still serves a VALID cached row (the cache is not simply disabled)', async () => {
    serveCachedRow([{ timeIso: OLD, open: 29455, high: 29460, low: 29450, close: 29455 }])
    const r = await getBars(req, new BarsBudget(10_000))
    expect(r.source).toBe('cache')
    expect(r.bars).toHaveLength(1)
  })

  it('the T+1 licensing guard applies to the CACHE path too, not just the vendor path', async () => {

    const now = Date.now()
    serveCachedRow([{ timeIso: new Date(now - 3600_000).toISOString(), open: 1, high: 2, low: 1, close: 2 }])
    const r = await getBars({
      ...req,
      startIso: new Date(now - 3600_000).toISOString(),
      endIso: new Date(now - 60_000).toISOString(),
    }, new BarsBudget(10_000))
    expect(r).toMatchObject({ source: 'unavailable', reason: 't_plus_one_guard' })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })
})

describe('M4 — containment tolerance must be carried into the bounds', () => {

  const shifted = (interiorLow: number) => reconstructPositionMae({
    position: {
      positionId: 'p', symbol: 'ESU6', side: 'LONG',
      entries: [{ timeIso: iso(T + 30_000), price: 5000, quantity: 1 }],
      exits: [{ timeIso: iso(T + 330_000), price: 5000, quantity: 1 }],
      realizedGrossPnl: 0,
    },
    bars: Array.from({ length: 7 }, (_, i) => ({
      timeIso: iso(T + i * 60_000),
      open: 5001, high: 5001, close: 5001,
      low: i === 2 ? interiorLow : 5001,
    })),
    barResolutionSeconds: 60, denyLineUsd: 725,
  })

  it('does not certify CLEAN when the uncertainty band reaches the deny line', () => {

    const r = shifted(4986)
    expect(r.status).not.toBe('clean_proven')
    expect(r.maeLowerBoundUsd!).toBeLessThan(725)
    expect(r.maeUpperBoundUsd!).toBeGreaterThanOrEqual(725)
  })

  it('does not certify a BREACH the uncertainty could equally explain away', () => {

    const r = shifted(4985)
    expect(r.status).not.toBe('breach_proven')
  })

  it('still certifies clean when the whole band clears the line', () => {
    const r = shifted(4995)
    expect(r.status).toBe('clean_proven')
  })
})

describe('the permutation mask is only complete at ONE entry + ONE exit (2026-07-28)', () => {

  const denseInstant = () => [
    mv({ movementType: 'EnterLong', movementQuantity: 5, price: 4900, fillTime: iso(T + 60_000) }),
    mv({ movementType: 'EnterLong', movementQuantity: 5, price: 5100, fillTime: iso(T + 60_000) }),
    mv({ movementType: 'ExitLong', movementQuantity: 5, price: 5100, fillTime: iso(T + 60_000) }),
    mv({ movementType: 'ExitLong', movementQuantity: 5, price: 5050, fillTime: iso(T + 120_000),
         netPnl: 3750, commission: 0, isClosing: true }),
  ]

  it('the ADAPTER emits a 3-leg same-instant group for the quote fallback', () => {
    const { positions, skipped } = positionsFromWealthcharts(denseInstant())
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].orderAmbiguousInstantsMs).toEqual([T + 60_000])
  })

  it('the CORE refuses it too, even if an adapter ever emits it', () => {

    const r = reconstructPositionMaeConsideringOrder({
      position: {
        positionId: 'dense', symbol: 'MESU6', side: 'LONG',
        entries: [
          { timeIso: iso(T + 60_000), price: 4900, quantity: 5 },
          { timeIso: iso(T + 60_000), price: 5100, quantity: 5 },
        ],
        exits: [
          { timeIso: iso(T + 60_000), price: 5100, quantity: 5 },
          { timeIso: iso(T + 120_000), price: 5050, quantity: 5 },
        ],
        realizedGrossPnl: 3750,
        orderAmbiguousInstantsMs: [T + 60_000],
      },
      bars: [], barResolutionSeconds: 60, denyLineUsd: 300,
    })
    expect(r.status).toBe('unresolved')
    expect(r.reason).toBe('same_instant_multi_leg_order_unprovable')
  })

  it('a 1-entry + 1-exit instant is STILL enumerated — the recovery survives', () => {
    const oneOnOne = [
      mv({ movementType: 'EnterLong', movementQuantity: 10, price: 5000, fillTime: iso(T) }),
      mv({ movementType: 'ExitLong', movementQuantity: 2, price: 5030, fillTime: iso(T + 120_000) }),
      mv({ movementType: 'EnterLong', movementQuantity: 2, price: 5020, fillTime: iso(T + 120_000) }),
      mv({ movementType: 'ExitLong', movementQuantity: 10, price: 5008, fillTime: iso(T + 240_000),
           netPnl: 550, commission: 0, isClosing: true }),
    ]
    const { positions, skipped } = positionsFromWealthcharts(oneOnOne)
    expect(skipped).toEqual([])
    expect(positions[0].orderAmbiguousInstantsMs).toEqual([T + 120_000])
  })
})
