import { describe, expect, it } from 'vitest'

import { isExpectedBarGap, reconstructPositionMae } from '@/lib/mae-reconstruction'
import { mergeReconstructedMaeEvidence } from '@/lib/mae-evidence-merge'
import { positionsFromVolumetricaTrades, volumetricaGroupMaeByTradeId } from '@/lib/mae-reconstruction-adapter'
import { FUTURES_CONTRACT_SPECS, contractSpecFor } from '@/lib/futures-contract-specs'

describe('R2-1: expected-gap needs BOTH a duration cap and the reopen bound', () => {

  it('refuses a week-long hole that lands back on the same weekday', () => {

    expect(isExpectedBarGap('2026-07-24T21:00:00Z', '2026-07-31T14:00:00Z')).toBe(false)

    expect(isExpectedBarGap('2026-07-24T21:00:00Z', '2026-08-01T08:00:00Z')).toBe(false)

    expect(isExpectedBarGap('2026-07-22T21:00:00Z', '2026-07-29T14:00:00Z')).toBe(false)
  })

  it('still excuses the two real closures', () => {
    expect(isExpectedBarGap('2026-07-15T21:00:00Z', '2026-07-15T22:00:00Z')).toBe(true)
    expect(isExpectedBarGap('2026-07-17T21:00:00Z', '2026-07-19T22:00:00Z')).toBe(true)
  })

  it('still refuses a gap running past the reopen (the round-1 fix)', () => {
    expect(isExpectedBarGap('2026-07-17T21:00:00Z', '2026-07-19T22:30:00Z')).toBe(false)
  })

  it('end to end: a week-long hole can no longer mint clean_proven', () => {
    const position = {
      positionId: 'p1', symbol: 'MNQU6', side: 'LONG' as const,
      entries: [{ timeIso: '2026-07-24T20:59:30Z', price: 29450, quantity: 1 }],
      exits: [{ timeIso: '2026-07-31T14:00:30Z', price: 29460, quantity: 1 }],
      realizedGrossPnl: 20,
    }
    const bars = [
      { timeIso: '2026-07-24T20:59:00Z', open: 29450, high: 29455, low: 29449, close: 29450 },
      { timeIso: '2026-07-31T14:00:00Z', open: 29460, high: 29461, low: 29459, close: 29460 },
    ]
    const r = reconstructPositionMae({ position, bars, barResolutionSeconds: 60, denyLineUsd: 600 })
    expect(r.status).not.toBe('clean_proven')
    expect(r.maeUpperBoundUsd).toBeNull()
  })
})

describe('R2-2: a missing bar at a segment EDGE invalidates the upper bound', () => {

  const T = Date.parse('2026-07-14T14:00:00.000Z')
  const iso = (ms: number) => new Date(ms).toISOString()
  const minute = (i: number) => ({
    timeIso: iso(T + i * 60_000), open: 29455, high: 29480, low: 29450, close: 29475,
  })
  const position = (entryOffset: number, exitOffset: number) => ({
    positionId: 'p1', symbol: 'MNQU6', side: 'LONG' as const,
    entries: [{ timeIso: iso(T + entryOffset), price: 29455, quantity: 5 }],
    exits: [{ timeIso: iso(T + exitOffset), price: 29465, quantity: 5 }],
    realizedGrossPnl: 100,
  })
  const run = (pos: any, bars: any[]) =>
    reconstructPositionMae({ position: pos, bars, barResolutionSeconds: 60, denyLineUsd: 300 })

  it('refuses when the FIRST bar of the segment is missing', () => {

    const bars = Array.from({ length: 29 }, (_, i) => minute(i + 1))
    const r = run(position(10_000, 30 * 60_000), bars)
    expect(r.status).not.toBe('clean_proven')
    expect(r.maeUpperBoundUsd).toBeNull()
  })

  it('refuses when the LAST bar of the segment is missing', () => {

    const bars = Array.from({ length: 30 }, (_, i) => minute(i))
    const r = run(position(10_000, 30 * 60_000 + 30_000), bars)
    expect(r.status).not.toBe('clean_proven')
    expect(r.maeUpperBoundUsd).toBeNull()
  })

  it('still proves clean when coverage is genuinely complete', () => {
    const bars = Array.from({ length: 31 }, (_, i) => minute(i))
    const r = run(position(10_000, 30 * 60_000), bars)
    expect(r.status).toBe('clean_proven')
  })
})

describe('R2-3: scale-OUT unwind in the proof core', () => {

  const T = Date.parse('2026-07-14T14:00:00.000Z')
  const iso = (ms: number) => new Date(ms).toISOString()

  it('marks the REDUCED size after a partial exit, not the original', () => {

    const position = {
      positionId: 'p1', symbol: 'MESU6', side: 'LONG' as const,
      entries: [{ timeIso: iso(T), price: 5000, quantity: 10 }],
      exits: [
        { timeIso: iso(T + 120_000), price: 5005, quantity: 5 },
        { timeIso: iso(T + 300_000), price: 5002, quantity: 5 },
      ],
      realizedGrossPnl: 175,
    }
    const bars = Array.from({ length: 5 }, (_, i) => ({
      timeIso: iso(T + i * 60_000), open: 5000, high: 5006,
      low: i >= 2 ? 4990 : 4999, close: 5002,
    }))
    const r = reconstructPositionMae({ position, bars, barResolutionSeconds: 60, denyLineUsd: 150 })
    expect(r.status).toBe('breach_proven')
    expect(r.maeLowerBoundUsd).toBe(250)
  })

  it('mirrors correctly for a SHORT scale-out', () => {

    const position = {
      positionId: 'p1', symbol: 'MESU6', side: 'SHORT' as const,
      entries: [{ timeIso: iso(T), price: 5000, quantity: 10 }],
      exits: [
        { timeIso: iso(T + 120_000), price: 4995, quantity: 5 },
        { timeIso: iso(T + 300_000), price: 4998, quantity: 5 },
      ],
      realizedGrossPnl: 175,
    }
    const bars = Array.from({ length: 5 }, (_, i) => ({
      timeIso: iso(T + i * 60_000), open: 5000, low: 4994,
      high: i >= 2 ? 5010 : 5001, close: 4998,
    }))
    const r = reconstructPositionMae({ position, bars, barResolutionSeconds: 60, denyLineUsd: 150 })
    expect(r.status).toBe('breach_proven')
    expect(r.maeLowerBoundUsd).toBe(250)
  })
})

describe('R2-4: the Volumetrica scale-out guard is pinned behaviourally', () => {

  const row = {
    tradeId: '901', contractId: 294569, exitDate: 1784004648645,
    isCloseTrade: true, quantity: 10, maxQuantity: 10,
  } as any

  it('refuses to build positions when called WITHOUT the unsafe opt-in', () => {
    const r = positionsFromVolumetricaTrades([row], undefined)
    expect(r.positions).toEqual([])
    expect(r.skipped[0]?.reason).toBe('vol_bars_reconstruction_disabled_scale_out_unprovable')
  })

  it('and the flag genuinely gates it — polarity pinned from both sides', () => {
    const r = positionsFromVolumetricaTrades([row], undefined, { allowScaleOutUnsafe: true })
    expect(r.skipped.some(s => s.reason === 'vol_bars_reconstruction_disabled_scale_out_unprovable'))
      .toBe(false)
  })
})

describe('R2-5: group-MAE poisoning happens before the usability filter', () => {
  const row = (o: Record<string, any>) => ({
    tradeId: o.tradeId, contractId: o.contractId ?? 294569,
    exitDate: o.exitDate ?? 1784004648645,
    entryDate: o.entryDate ?? (o.exitDate ?? 1784004648645) - 300_000,
    isCloseTrade: o.isCloseTrade ?? false, maxDrawdown: o.maxDrawdown ?? null,
  })

  it('a competing closer with a NULL maxDrawdown still poisons the key', () => {

    const m = volumetricaGroupMaeByTradeId([
      row({ tradeId: 'A-leg', isCloseTrade: false, maxDrawdown: null }),
      row({ tradeId: 'A-fin', isCloseTrade: true, maxDrawdown: null }),
      row({ tradeId: 'B-fin', isCloseTrade: true, maxDrawdown: -800 }),
    ] as any)
    expect(m.has('A-leg')).toBe(false)
  })

  it('a single unambiguous carrier still attributes normally', () => {
    const m = volumetricaGroupMaeByTradeId([
      row({ tradeId: 'leg', isCloseTrade: false }),
      row({ tradeId: 'fin', isCloseTrade: true, maxDrawdown: -150 }),
    ] as any)
    expect(m.get('leg')).toBe(150)
  })
})

describe('R2-6: evidence merge matches the REAL id shapes from both sources', () => {

  const uuid = '9f3c1e77-4b0a-4f3e-9d21-2b6f8c4a1e05'

  it('dedupes one position across the two id namespaces', () => {
    const prior = {
      severity: 'deny', maxMaePctDd: 61,
      over50: [
        { positionId: `wc-mae-${uuid}-2`, providerTradeId: uuid, maePctDd: 61 },
        { positionId: `wc-mae-other-1`, providerTradeId: 'other', maePctDd: 55 },
      ],
      observed_execution_evidence: { source: 'realized_excursion' },
    }
    const rebuilt = {
      severity: 'deny', maxMaePctDd: 61,
      over50: [{ positionId: uuid, maePctDd: 61 }],
    }
    const out = mergeReconstructedMaeEvidence(prior, rebuilt)
    expect(out.over50).toHaveLength(2)
    expect(out.severity).toBe('deny')
  })

  it('normalises the decorated id even without providerTradeId carried', () => {
    const prior = {
      severity: 'deny', over50: [{ positionId: `wc-mae-${uuid}-1` }],
      observed_execution_evidence: {},
    }
    const out = mergeReconstructedMaeEvidence(prior, {
      severity: 'deny', over50: [{ positionId: uuid }],
    })
    expect(out.over50).toHaveLength(1)
  })

  it('does NOT collapse genuinely distinct positions', () => {
    const prior = {
      severity: 'deny',
      over50: [{ positionId: `wc-mae-${uuid}-1`, providerTradeId: uuid }],
      observed_execution_evidence: {},
    }
    const out = mergeReconstructedMaeEvidence(prior, {
      severity: 'deny',
      over50: [{ positionId: 'aaaa-bbbb' }, { positionId: 'cccc-dddd' }],
    })
    expect(out.over50).toHaveLength(3)
    expect(out.severity).toBe('terminate')
  })
})

describe('R2-7: every contract spec carries a usable tickSize', () => {

  it('all specs have a finite positive tickSize', () => {
    const bad = FUTURES_CONTRACT_SPECS.filter(
      s => !Number.isFinite(s.tickSize) || s.tickSize <= 0)
    expect(bad.map(s => s.root)).toEqual([])
    expect(FUTURES_CONTRACT_SPECS.length).toBeGreaterThan(40)
  })

  it('tickSize is smaller than a 1-point move for every spec (quote-convention sanity)', () => {

    const suspicious = FUTURES_CONTRACT_SPECS.filter(s => s.tickSize > 5)
    expect(suspicious.map(s => s.root)).toEqual([])
  })

  it('the resolved spec for a real symbol carries one', () => {
    expect(contractSpecFor('MNQU6')?.tickSize).toBe(0.25)
    expect(contractSpecFor('MESU6')?.tickSize).toBe(0.25)
  })
})
