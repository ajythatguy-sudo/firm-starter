import { describe, expect, it } from 'vitest'
import { reconstructPositionMae, isExpectedBarGap } from '@/lib/mae-reconstruction'

const T0 = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function position(overrides: Record<string, any> = {}) {
  return {
    positionId: 'p1',
    symbol: 'MNQU6',
    side: 'LONG' as const,
    entries: [{ timeIso: iso(T0), price: 29455, quantity: 5 }],
    exits: [{ timeIso: iso(T0 + 300_000), price: 29475, quantity: 5 }],
    realizedGrossPnl: 200,
    ...overrides,
  }
}
const bar = (ms: number, low: number, high: number) => ({
  timeIso: iso(ms), open: (low + high) / 2, high, low, close: (low + high) / 2,
})

describe('WS-0: zero-observation fail-open', () => {
  it('NEVER returns clean_proven with no bars at all (was: upper bound $0 = clean)', () => {
    const r = reconstructPositionMae({
      position: position(), bars: [], barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.status).toBe('unresolved')
    expect(r.reason).toBe('bars_incomplete')
    expect(r.maeUpperBoundUsd).toBeNull()
    expect(r.barsUsed).toBe(0)
  })

  it.each([
    ['20:05Z', '2026-07-14T20:05:00.000Z'],
    ['21:15Z', '2026-07-14T21:15:00.000Z'],
    ['22:10Z', '2026-07-14T22:10:00.000Z'],
  ])('no bars starting %s is still unresolved (was: excused as a maintenance gap)', (_l, startIso) => {
    const s = Date.parse(startIso)
    const r = reconstructPositionMae({
      position: position({
        entries: [{ timeIso: iso(s), price: 29455, quantity: 5 }],
        exits: [{ timeIso: iso(s + 300_000), price: 29475, quantity: 5 }],
      }),
      bars: [], barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.status).toBe('unresolved')
  })
})

describe('WS-0: expected-gap classifier is Chicago-derived, one hour', () => {
  it('excuses the real 16:00 CT maintenance break', () => {

    expect(isExpectedBarGap('2026-07-14T21:05:00Z', '2026-07-14T21:55:00Z')).toBe(true)
  })

  it('does NOT excuse a 70-minute hole in the middle of the US session', () => {

    expect(isExpectedBarGap('2026-07-14T20:05:00Z', '2026-07-14T21:15:00Z')).toBe(false)
  })

  it('excuses the weekend closure from Friday 16:00 CT, up to the reopen INSTANT', () => {

    expect(isExpectedBarGap('2026-07-17T21:30:00Z', '2026-07-19T22:00:00Z')).toBe(true)

    expect(isExpectedBarGap('2026-07-17T21:30:00Z', '2026-07-19T22:30:00Z')).toBe(false)
  })

  it('does not excuse a gap starting on Saturday', () => {
    expect(isExpectedBarGap('2026-07-18T12:00:00Z', '2026-07-18T14:00:00Z')).toBe(false)
  })
})

describe('WS-0: leg-in-bar containment', () => {
  it('refuses a verdict when bars are on a different price scale (was: breach_proven $22,505)', () => {

    const bars = Array.from({ length: 300 }, (_, i) => bar(T0 + i * 1000, 2944, 2948))
    const r = reconstructPositionMae({
      position: position(), bars, barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.status).toBe('unresolved')
    expect(r.reason).toBe('bars_do_not_contain_fills')
  })

  it('refuses when bars are the wrong contract month (constant spread offset)', () => {

    const bars = Array.from({ length: 300 }, (_, i) => bar(T0 + i * 1000, 29650, 29680))
    const r = reconstructPositionMae({
      position: position(), bars, barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.reason).toBe('bars_do_not_contain_fills')
  })

  it('tolerates ordinary fill-averaging noise just outside the bar', () => {

    const bars = [
      bar(T0, 29450, 29454.5),
      ...Array.from({ length: 299 }, (_, i) => bar(T0 + (i + 1) * 1000, 29450, 29480)),
    ]
    const r = reconstructPositionMae({
      position: position(), bars, barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.reason).not.toBe('bars_do_not_contain_fills')
  })
})

describe('WS-0: single-bar continuity hole', () => {
  it('a hole of exactly one bar invalidates the upper bound (was: clean_proven)', () => {
    const all = Array.from({ length: 300 }, (_, i) => bar(T0 + i * 1000, 29450, 29480))
    const withHole = all.filter((_, i) => i !== 120)
    const r = reconstructPositionMae({
      position: position(), bars: withHole, barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.status).not.toBe('clean_proven')
    expect(r.reason).toBe('bars_incomplete')
  })

  it('proves clean when coverage is genuinely complete', () => {
    const all = Array.from({ length: 301 }, (_, i) => bar(T0 + i * 1000, 29450, 29480))
    const r = reconstructPositionMae({
      position: position(), bars: all, barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.status).toBe('clean_proven')

    expect(r.maeUpperBoundUsd).toBe(50)
  })

  it('a proven breach stands on the lower bound even with incomplete coverage', () => {
    const all = Array.from({ length: 300 }, (_, i) => bar(T0 + i * 1000, i === 150 ? 29400 : 29450, 29480))
    const withHole = all.filter((_, i) => i !== 200)
    const r = reconstructPositionMae({
      position: position(), bars: withHole, barResolutionSeconds: 1, denyLineUsd: 300,
    })

    expect(r.status).toBe('breach_proven')
    expect(r.maeLowerBoundUsd).toBe(550)
  })
})

describe('WS-0: unordered / duplicated vendor input', () => {
  it('descending bars no longer trip a spurious bars_incomplete', () => {
    const asc = Array.from({ length: 301 }, (_, i) => bar(T0 + i * 1000, 29450, 29480))
    const r = reconstructPositionMae({
      position: position(), bars: [...asc].reverse(), barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.status).toBe('clean_proven')
  })

  it('duplicate bars are de-duped', () => {
    const asc = Array.from({ length: 301 }, (_, i) => bar(T0 + i * 1000, 29450, 29480))
    const r = reconstructPositionMae({
      position: position(), bars: [...asc, ...asc], barResolutionSeconds: 1, denyLineUsd: 300,
    })
    expect(r.status).toBe('clean_proven')

    expect(r.barsUsed).toBe(300)
  })
})
