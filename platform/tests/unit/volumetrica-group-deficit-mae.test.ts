import { describe, expect, it } from 'vitest'

import type { ReconstructionBar } from '@/lib/mae-reconstruction'
import type { VolTradeRow } from '@/lib/mae-reconstruction-adapter'
import {
  reconstructVolumetricaGroupDeficitMae,
  type VolGroupDeficitMaeInput,
} from '@/lib/volumetrica-group-deficit-mae'

const T = Date.parse('2026-03-03T16:00:00.000Z')
const at = (sec: number) => T + sec * 1000

const POINT_VALUE = 2
const TICK = 0.25

const mkRow = (o: Partial<VolTradeRow>): VolTradeRow => ({
  tradeId: 'row',
  contractId: 'C1',
  symbolName: 'MNQ 06-2026',
  isCloseTrade: false,
  maxQuantity: null,
  maxDrawdown: null,
  ...o,
})

interface Band { from: number; to: number; low: number; high: number }

const mkBars = (from: number, to: number, bands: Band[], omit?: (sec: number) => boolean): ReconstructionBar[] => {
  const out: ReconstructionBar[] = []
  for (let sec = from; sec < to; sec++) {
    if (omit?.(sec)) continue
    const band = bands.find(b => sec >= b.from && sec < b.to)
    if (!band) continue
    out.push({
      timeIso: new Date(at(sec)).toISOString(),
      open: (band.low + band.high) / 2,
      high: band.high,
      low: band.low,
      close: (band.low + band.high) / 2,
    })
  }
  return out
}

const run = (rows: VolTradeRow[], bars: VolGroupDeficitMaeInput['bars']) =>
  reconstructVolumetricaGroupDeficitMae({ rows, bars, pointValue: POINT_VALUE, tickSize: TICK })

const scalpRows = (): VolTradeRow[] => [
  mkRow({
    tradeId: 'solo', entryDate: at(0), exitDate: at(60),
    entryPrice: 20000, exitPrice: 20010, quantity: 1, maxQuantity: 1,
    grossPl: 20, isCloseTrade: true,
  }),
]
const scalpBars = () => mkBars(-30, 90, [{ from: -30, to: 90, low: 19995, high: 20012 }])

const closerLateRows = (): VolTradeRow[] => [
  mkRow({
    tradeId: 'S', entryDate: at(0), exitDate: at(60),
    entryPrice: 20005, exitPrice: 20020, quantity: 1, grossPl: 30,
  }),
  mkRow({
    tradeId: 'K', entryDate: at(30), exitDate: at(60),
    entryPrice: 20005, exitPrice: 20020, quantity: 1, grossPl: 30,
    isCloseTrade: true, maxQuantity: 2,
  }),
]
const closerLateBars = (omit?: (sec: number) => boolean) => mkBars(-30, 90, [
  { from: 45, to: 46, low: 19990, high: 20021 },
  { from: -30, to: 30, low: 19998, high: 20002 },
  { from: 30, to: 60, low: 19995, high: 20021 },
  { from: 60, to: 90, low: 20015, high: 20021 },
], omit)

describe('invariant 1 — peak-quantity conservation', () => {
  it('refuses when the closer carries no maxQuantity', () => {
    const rows = closerLateRows()
    ;(rows[1] as any).maxQuantity = null
    const res = run(rows, () => null)
    expect(res.status).toBe('refused')
    expect(res.reason).toBe('closer_max_quantity_missing')
    expect(res.maeLowerBoundUsd).toBeNull()
    expect(res.maeUpperBoundUsd).toBeNull()
  })

  it('refuses when maxQuantity disagrees with the walked peak — never a warning', () => {
    const rows = closerLateRows()
    ;(rows[1] as any).maxQuantity = 3
    const res = run(rows, () => null)
    expect(res.status).toBe('refused')
    expect(res.reason).toBe('peak_quantity_mismatch')
  })
})

describe('invariant 2 — shared-sweep refusals (mirror the honesty gate, never re-cluster)', () => {
  it('refuses a cluster with two closers', () => {
    const rows = closerLateRows()
    ;(rows[0] as any).isCloseTrade = true
    expect(run(rows, () => null)).toMatchObject({ status: 'refused', reason: 'ambiguous_closer_count' })
  })

  it('refuses a cluster with zero closers', () => {
    const rows = closerLateRows()
    ;(rows[1] as any).isCloseTrade = false
    expect(run(rows, () => null)).toMatchObject({ status: 'refused', reason: 'ambiguous_closer_count' })
  })

  it('refuses a member exiting after the closer + 1s (bridged neighbour group)', () => {
    const rows = closerLateRows()
    ;(rows[0] as any).exitDate = at(62)
    expect(run(rows, () => null)).toMatchObject({ status: 'refused', reason: 'member_outlives_closer' })
  })

  it('refuses null and blank grossPl (Number(null) is 0 — must never book as $0)', () => {
    const withNull = closerLateRows()
    ;(withNull[0] as any).grossPl = null
    expect(run(withNull, () => null)).toMatchObject({ status: 'refused', reason: 'gross_pl_unavailable' })
    const withBlank = closerLateRows()
    ;(withBlank[0] as any).grossPl = ''
    expect(run(withBlank, () => null)).toMatchObject({ status: 'refused', reason: 'gross_pl_unavailable' })
  })

  it('refuses mixed contract ids — the sweep clusters per contract', () => {
    const rows = closerLateRows()
    ;(rows[1] as any).contractId = 'C2'
    expect(run(rows, () => null)).toMatchObject({ status: 'refused', reason: 'mixed_contract_cluster' })
  })

  it('refuses a direction-ambiguous (all-scratch) cluster rather than coin-flipping', () => {
    const rows = [mkRow({
      tradeId: 'scratch', entryDate: at(0), exitDate: at(30),
      entryPrice: 20000, exitPrice: 20000, quantity: 1, maxQuantity: 1,
      grossPl: 0, isCloseTrade: true,
    })]
    expect(run(rows, () => null)).toMatchObject({ status: 'refused', reason: 'direction_ambiguous' })
  })

  it('refuses a cross-row entry/exit at the same instant (order unprovable)', () => {
    const rows = [
      mkRow({ tradeId: 'A', entryDate: at(0), exitDate: at(30), entryPrice: 20000, exitPrice: 20005, quantity: 1, grossPl: 10 }),
      mkRow({
        tradeId: 'K', entryDate: at(30), exitDate: at(60), entryPrice: 20002, exitPrice: 20004,
        quantity: 1, grossPl: 4, isCloseTrade: true, maxQuantity: 1,
      }),
    ]
    expect(run(rows, () => null)).toMatchObject({
      status: 'refused',
      reason: 'same_instant_entry_and_exit_order_unprovable',
    })
  })
})

describe('invariant 3 — per-row reconciliation (arithmetic only)', () => {
  it('refuses a row whose grossPl contradicts dir·qty·(exit−entry)·pointValue', () => {
    const rows = scalpRows()
    ;(rows[0] as any).grossPl = 500
    expect(run(rows, scalpBars)).toMatchObject({ status: 'refused', reason: 'row_reconciliation_failed' })
  })
})

describe('invariant 4 — B-trajectory pins and boxes', () => {
  it('refuses infeasible pin constraints (the missing-leg / wrong-model detector)', () => {

    const rows = [
      mkRow({ tradeId: 'S', entryDate: at(0), exitDate: at(60), entryPrice: 20050, exitPrice: 20020, quantity: 1, grossPl: -60 }),
      mkRow({
        tradeId: 'K', entryDate: at(30), exitDate: at(60), entryPrice: 20050, exitPrice: 20020,
        quantity: 1, grossPl: -60, isCloseTrade: true, maxQuantity: 2,
      }),
    ]
    expect(run(rows, () => closerLateBars())).toMatchObject({ status: 'refused', reason: 'pin_constraints_infeasible' })
  })

  it('refuses two exits in one entry-free stretch reporting different group averages', () => {

    const rows = [
      mkRow({ tradeId: 'A', entryDate: at(0), exitDate: at(40), entryPrice: 20009, exitPrice: 20001, quantity: 2, grossPl: -32 }),
      mkRow({
        tradeId: 'K', entryDate: at(10), exitDate: at(60), entryPrice: 20005, exitPrice: 20007,
        quantity: 2, grossPl: 8, isCloseTrade: true, maxQuantity: 4,
      }),
    ]
    expect(run(rows, () => null)).toMatchObject({ status: 'refused', reason: 'pin_constraints_infeasible' })
  })

  it('interleaved legs: an exit between two entries pins the basis mid-walk', () => {

    const rows = [
      mkRow({ tradeId: 'A', entryDate: at(0), exitDate: at(20), entryPrice: 20005, exitPrice: 20003, quantity: 1, grossPl: -4 }),
      mkRow({ tradeId: 'B', entryDate: at(10), exitDate: at(40), entryPrice: 20013, exitPrice: 20030, quantity: 1, grossPl: 34 }),
      mkRow({
        tradeId: 'C', entryDate: at(30), exitDate: at(40), entryPrice: 20013, exitPrice: 20030,
        quantity: 1, grossPl: 34, isCloseTrade: true, maxQuantity: 2,
      }),
    ]
    const bars = mkBars(-10, 50, [
      { from: 25, to: 26, low: 19990, high: 20006 },
      { from: -10, to: 10, low: 19999, high: 20001 },
      { from: 10, to: 20, low: 20003, high: 20011 },
      { from: 20, to: 30, low: 20003, high: 20006 },
      { from: 30, to: 40, low: 20015, high: 20027 },
      { from: 40, to: 50, low: 20025, high: 20031 },
    ])
    const res = run(rows, () => bars)
    expect(res.status).toBe('clean_proven')
    expect(res.reason).toBeNull()
    expect(res.maeLowerBoundUsd).toBe(34)
    expect(res.maeUpperBoundUsd).toBe(34)
  })
})

describe('bounds — clean resolutions', () => {
  it('clean 1-lot scalp resolves with tight two-sided bounds', () => {

    const res = run(scalpRows(), scalpBars)
    expect(res.status).toBe('clean_proven')
    expect(res.reason).toBeNull()
    expect(res.maeLowerBoundUsd).toBe(10)
    expect(res.maeUpperBoundUsd).toBe(10)
  })

  it('closer-entered-late group resolves; the dip in the pinned span sets both bounds', () => {
    const res = run(closerLateRows(), () => closerLateBars())
    expect(res.status).toBe('clean_proven')
    expect(res.maeLowerBoundUsd).toBe(60)
    expect(res.maeUpperBoundUsd).toBe(60)
  })

  it('requests bars over [min entryDate, max exitDate] across ALL rows, once', () => {
    const calls: Array<{ startMs: number; endMs: number }> = []
    const bars = closerLateBars()
    run(closerLateRows(), (startMs, endMs) => {
      calls.push({ startMs, endMs })
      return bars
    })
    expect(calls).toHaveLength(1)

    expect(calls[0].startMs).toBeLessThanOrEqual(at(0))
    expect(calls[0].endMs).toBeGreaterThanOrEqual(at(60))
  })
})

describe('invariant 5 — upper bound requires full coverage', () => {
  it('a missing-bar segment inside the open interval blocks clean (upper = null)', () => {

    const res = run(closerLateRows(), () => closerLateBars(sec => sec >= 50 && sec < 55))
    expect(res.status).toBe('breach_candidate')
    expect(res.reason).toBe('bars_incomplete')
    expect(res.maeLowerBoundUsd).toBe(60)
    expect(res.maeUpperBoundUsd).toBeNull()
  })

  it('bars unavailable (null): a winner with no marks is indeterminate, never clean', () => {
    const res = run(closerLateRows(), () => null)
    expect(res.status).toBe('indeterminate')
    expect(res.reason).toBe('bars_unavailable')
    expect(res.maeLowerBoundUsd).toBe(0)
    expect(res.maeUpperBoundUsd).toBeNull()
  })

  it('zero bars returned: no clean verdict either', () => {
    const res = run(closerLateRows(), () => [])
    expect(res.status).toBe('indeterminate')
    expect(res.reason).toBe('bars_incomplete')
    expect(res.maeUpperBoundUsd).toBeNull()
  })
})

describe('invariant 6 — lower bound: floor, exit marks, admissibility', () => {
  it('|Σ grossPl| floor dominates the bar-derived bound when bars are unavailable', () => {

    const rows = [
      mkRow({ tradeId: 'S', entryDate: at(0), exitDate: at(60), entryPrice: 20005, exitPrice: 19980, quantity: 1, grossPl: -51 }),
      mkRow({
        tradeId: 'K', entryDate: at(30), exitDate: at(60), entryPrice: 20005, exitPrice: 19980,
        quantity: 1, grossPl: -51, isCloseTrade: true, maxQuantity: 2,
      }),
    ]
    const res = run(rows, () => null)
    expect(res.status).toBe('breach_candidate')
    expect(res.reason).toBe('bars_unavailable')
    expect(res.maeLowerBoundUsd).toBe(102)
    expect(res.maeUpperBoundUsd).toBeNull()
  })

  it('exit-instant marks can exceed the floor (2 lots open at the first losing exit)', () => {

    const rows = [
      mkRow({ tradeId: 'A', entryDate: at(0), exitDate: at(20), entryPrice: 20000, exitPrice: 19970, quantity: 1, grossPl: -60 }),
      mkRow({
        tradeId: 'K', entryDate: at(0), exitDate: at(40), entryPrice: 20000, exitPrice: 19990,
        quantity: 1, grossPl: -20, isCloseTrade: true, maxQuantity: 2,
      }),
    ]
    const res = run(rows, () => null)
    expect(res.status).toBe('breach_candidate')
    expect(res.maeLowerBoundUsd).toBe(120)
  })

  it('bar marks are INADMISSIBLE for the lower bound on qty-2 staggered spans (upper only)', () => {

    const rows = [
      mkRow({ tradeId: 'A', entryDate: at(0), exitDate: at(40), entryPrice: 20005, exitPrice: 20001, quantity: 2, grossPl: -16 }),
      mkRow({
        tradeId: 'K', entryDate: at(10), exitDate: at(60), entryPrice: 20005, exitPrice: 20007,
        quantity: 2, grossPl: 8, isCloseTrade: true, maxQuantity: 4,
      }),
    ]
    const bars = mkBars(-10, 70, [
      { from: 25, to: 26, low: 19985, high: 20011 },
      { from: -10, to: 10, low: 19999, high: 20001 },
      { from: 10, to: 70, low: 20000, high: 20011 },
    ])
    const res = run(rows, () => bars)
    expect(res.status).toBe('clean_proven')
    expect(res.maeLowerBoundUsd).toBe(32)
    expect(res.maeUpperBoundUsd).toBe(160)
  })
})

describe('purity', () => {
  it('never mutates its inputs and is deterministic', () => {
    const rows = closerLateRows()
    for (const r of rows) Object.freeze(r)
    Object.freeze(rows)
    const bars = closerLateBars()
    for (const b of bars) Object.freeze(b)
    Object.freeze(bars)
    const first = run(rows, () => bars)
    const second = run(rows, () => bars)
    expect(first).toEqual(second)
    expect(first.status).toBe('clean_proven')
  })
})
