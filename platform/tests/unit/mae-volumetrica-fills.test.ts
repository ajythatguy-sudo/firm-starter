import { describe, expect, it } from 'vitest'

import { positionsFromVolumetricaFills } from '@/lib/mae-reconstruction-adapter'
import { reconstructPositionMae } from '@/lib/mae-reconstruction'

const T = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const closer = (over: Record<string, any> = {}) => ({
  tradeId: 'grp-1',
  symbolName: 'MES 09-2026',
  contractId: 4242,
  entryDate: T,
  exitDate: T + 300_000,

  entryPrice: 5002.5,
  exitPrice: 5010,
  quantity: 10,
  maxQuantity: 10,
  grossPl: 375,
  isCloseTrade: true,
  ...over,
})

const fill = (offsetMs: number, price: number, quantity: number, contractId: any = 4242) => ({
  contractId: String(contractId),
  executeDtUtc: iso(T + offsetMs),
  price,
  quantity,
})

describe('scaled DeepCharts positions are reconstructed from real fill prices', () => {
  it('assembles per-leg entries and exits, not the group average', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer()] as any,
      [
        fill(0, 5000, 5),
        fill(60_000, 5005, 5),
        fill(240_000, 5008, -5),
        fill(300_000, 5012, -5),
      ],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    const p = positions[0]
    expect(p.side).toBe('LONG')
    expect(p.symbol).toBe('MESU6')

    expect(p.entries.map(e => e.price)).toEqual([5000, 5005])
    expect(p.exits.map(e => e.price)).toEqual([5008, 5012])
    expect(p.entries.map(e => e.quantity)).toEqual([5, 5])
  })

  it('mirrors correctly for a SHORT group', () => {

    const { positions } = positionsFromVolumetricaFills(
      [closer({ entryPrice: 5010, exitPrice: 5000, grossPl: 500 })] as any,
      [
        fill(0, 5012, -5),
        fill(60_000, 5008, -5),
        fill(240_000, 5002, 5),
        fill(300_000, 4998, 5),
      ],
    )
    expect(positions).toHaveLength(1)
    expect(positions[0].side).toBe('SHORT')
    expect(positions[0].entries.map(e => e.price)).toEqual([5012, 5008])
    expect(positions[0].exits.map(e => e.price)).toEqual([5002, 4998])
  })

  it('feeds the proof core end to end and marks the REDUCED size after a partial exit', () => {

    const { positions } = positionsFromVolumetricaFills(
      [closer({ grossPl: 175, exitPrice: 5005 })] as any,
      [
        fill(0, 5000, 10),
        fill(120_000, 5005, -5),
        fill(300_000, 5002, -5),
      ],
    )
    expect(positions).toHaveLength(1)
    const r = reconstructPositionMae({
      position: { ...positions[0], realizedGrossPnl: 175 },
      bars: Array.from({ length: 5 }, (_, i) => ({
        timeIso: iso(T + i * 60_000), open: 5000, high: 5006,
        low: i >= 2 ? 4990 : 4999, close: 5002,
      })),
      barResolutionSeconds: 60, denyLineUsd: 150,
    })

    expect(r.status).toBe('breach_proven')
    expect(r.maeLowerBoundUsd).toBe(250)
  })
})

describe('it refuses everything it cannot prove', () => {
  it('REFUSES when fill quantities are not directional (unsigned)', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer()] as any,
      [fill(0, 5000, 5), fill(60_000, 5005, 5), fill(240_000, 5008, 5), fill(300_000, 5012, 5)],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('fill_quantities_not_directional')
  })

  it('REFUSES when the signed quantities do not net to zero (incomplete window)', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer()] as any,
      [fill(0, 5000, 10), fill(300_000, 5012, -5)],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('fill_quantities_not_directional')
  })

  it('REFUSES when the window starts mid-position — the net-walk sees exposure go the wrong way', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer()] as any,
      [fill(0, 5008, -5), fill(60_000, 5000, 5), fill(120_000, 5005, 5), fill(300_000, 5012, -5)],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('exposure_sign_flip')
  })

  it('REFUSES an INCOMPLETE fill list even though it nets to zero', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ maxQuantity: 10 })] as any,
      [fill(0, 5000, 5), fill(300_000, 5012, -5)],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('fill_lifecycle_incomplete')
  })

  it('EMITS opposite-sign same-instant fills for the permutation engine (was: refuse)', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer()] as any,
      [
        fill(0, 5000, 10),
        fill(120_000, 5030, -2),
        fill(120_000, 5020, 2),
        fill(300_000, 5008, -10),
      ],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].orderAmbiguousInstantsMs).toEqual([T + 120_000])
  })

  it('still REFUSES beyond 3 ambiguous instants — the permutation cap', () => {
    const fills = [fill(0, 5000, 10)]
    for (let i = 1; i <= 4; i++) {
      fills.push(fill(i * 30_000, 5010, -1), fill(i * 30_000, 5012, 1))
    }
    fills.push(fill(300_000, 5008, -10))
    const { positions, skipped } = positionsFromVolumetricaFills([closer()] as any, fills)
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('same_instant_entry_and_exit_order_unprovable')
  })

  it('REFUSES when the window contains TWO lifecycles', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer()] as any,
      [
        fill(0, 5000, 10), fill(100_000, 5010, -10),
        fill(200_000, 5005, 10), fill(300_000, 5012, -10),
      ],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('multiple_lifecycles_in_window')
  })

  it('POISONS a conflicting duplicate fillId rather than trusting either copy', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer()] as any,
      [
        { ...fill(0, 5000, 10), fillId: 'f1' },
        { ...fill(0, 5099, 10), fillId: 'f1' },
        { ...fill(300_000, 5012, -10), fillId: 'f2' },
      ],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('conflicting_duplicate_fill')
  })

  it('de-duplicates an IDENTICAL repeated fill (page boundary) without complaint', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ maxQuantity: 10 })] as any,
      [
        { ...fill(0, 5000, 10), fillId: 'f1' },
        { ...fill(0, 5000, 10), fillId: 'f1' },
        { ...fill(300_000, 5012, -10), fillId: 'f2' },
      ],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)

    expect(positions[0].entries.reduce((a, e) => a + e.quantity, 0)).toBe(10)
  })

  it('REFUSES a group with no fills at all', () => {
    const { positions, skipped } = positionsFromVolumetricaFills([closer()] as any, [])
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('no_fills_for_group')
  })

  it('REFUSES a scratch trade rather than coin-flipping the direction', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ grossPl: 0 })] as any,
      [fill(0, 5000, 10), fill(300_000, 5000, -10)],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('direction_ambiguous')
  })

  it('REFUSES an undated symbol rather than guessing a contract month', () => {
    const { skipped } = positionsFromVolumetricaFills(
      [closer({ symbolName: 'MES' })] as any,
      [fill(0, 5000, 10), fill(300_000, 5012, -10)],
    )
    expect(skipped[0].reason).toBe('unmapped_or_undated_symbol')
  })

  it('does NOT mix fills from a DIFFERENT contract into the group', () => {
    const { positions } = positionsFromVolumetricaFills(
      [closer()] as any,
      [
        fill(0, 5000, 5), fill(60_000, 5005, 5),
        fill(90_000, 1234, 7, 9999),
        fill(240_000, 5008, -5), fill(300_000, 5012, -5),
      ],
    )
    expect(positions).toHaveLength(1)
    const prices = [...positions[0].entries, ...positions[0].exits].map(l => l.price)
    expect(prices).not.toContain(1234)
  })

  it('does NOT include fills from OUTSIDE the group life', () => {
    const { positions } = positionsFromVolumetricaFills(
      [closer()] as any,
      [
        fill(-600_000, 4900, 3),
        fill(0, 5000, 5), fill(60_000, 5005, 5),
        fill(240_000, 5008, -5), fill(300_000, 5012, -5),
        fill(900_000, 5100, 2),
      ],
    )
    expect(positions).toHaveLength(1)
    const prices = [...positions[0].entries, ...positions[0].exits].map(l => l.price)
    expect(prices).not.toContain(4900)
    expect(prices).not.toContain(5100)
  })

  it('only builds from CLOSING rows — open groups produce nothing', () => {
    const { positions } = positionsFromVolumetricaFills(
      [closer({ isCloseTrade: false })] as any,
      [fill(0, 5000, 10), fill(300_000, 5012, -10)],
    )
    expect(positions).toEqual([])
  })
})

describe('same-instant SINGLE ROUND TRIP carve-out (2026-07-28)', () => {

  it('builds a 1-in-1-out scalp whose entry and exit share the same instant', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ quantity: 1, maxQuantity: 1, entryPrice: 5000, exitPrice: 5002, grossPl: 10, exitDate: T + 1000 })] as any,
      [fill(0, 5000, 1), fill(0, 5002, -1)],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)

    expect(positions[0].entries[0].price).toBe(5000)
    expect(positions[0].exits[0].price).toBe(5002)
  })

  it('the same pair delivered EXIT-FIRST in the array still builds correctly', () => {
    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ quantity: 1, maxQuantity: 1, entryPrice: 5000, exitPrice: 5002, grossPl: 10, exitDate: T + 1000 })] as any,
      [fill(0, 5002, -1), fill(0, 5000, 1)],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].entries[0].price).toBe(5000)
  })

  it('MULTI-LEG same-instant groups EMIT their ambiguous instants (permutation engine)', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ quantity: 4, maxQuantity: 4, grossPl: 40 })] as any,
      [
        fill(0, 5000, 2),
        fill(60_000, 5002, 2),
        fill(60_000, 5004, -2),
        fill(120_000, 5006, -2),
      ],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
    expect(positions[0].orderAmbiguousInstantsMs).toEqual([T + 60_000])
  })
})

describe('completeness oracle vs ordering (adversarial fix, 2026-07-28)', () => {

  it('REFUSES when one plausible ordering falls short of the declared peak', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ quantity: 10, maxQuantity: 12, grossPl: 80 })] as any,
      [
        fill(0, 5000, 10),
        fill(120_000, 5030, -2),
        fill(120_000, 5020, 2),
        fill(300_000, 5008, -10),
      ],
    )
    expect(positions).toEqual([])
    expect(skipped[0].reason).toBe('fill_lifecycle_incomplete')
  })

  it('ACCEPTS when the vendor peak rules out the contradicting ordering', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ quantity: 10, maxQuantity: 10, grossPl: 80 })] as any,
      [
        fill(0, 5000, 10),
        fill(120_000, 5030, -2),
        fill(120_000, 5020, 2),
        fill(300_000, 5008, -10),
      ],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
  })

  it('ACCEPTS when only the entries-first ordering is structurally possible', () => {

    const { positions, skipped } = positionsFromVolumetricaFills(
      [closer({ quantity: 4, maxQuantity: 4, grossPl: 40 })] as any,
      [fill(0, 5000, 2), fill(60_000, 5002, 2), fill(60_000, 5004, -2), fill(120_000, 5006, -2)],
    )
    expect(skipped).toEqual([])
    expect(positions).toHaveLength(1)
  })
})
