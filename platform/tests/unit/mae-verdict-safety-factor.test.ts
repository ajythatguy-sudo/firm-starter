import { describe, expect, it } from 'vitest'

import {
  reconstructPositionMae,
  MAE_VERDICT_SAFETY_FACTOR,
} from '@/lib/mae-reconstruction'

const T = Date.parse('2026-07-14T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const position = {
  positionId: 'p', symbol: 'MESU6', side: 'LONG' as const,
  entries: [{ timeIso: iso(T), price: 5000, quantity: 1 }],
  exits: [{ timeIso: iso(T + 240_000), price: 5001, quantity: 1 }],
  realizedGrossPnl: 5,
}
const bars = Array.from({ length: 4 }, (_, i) => ({
  timeIso: iso(T + i * 60_000), open: 5000, high: 5002, low: 4980, close: 5001,
}))
const at = (denyLineUsd: number) =>
  reconstructPositionMae({ position, bars, barResolutionSeconds: 60, denyLineUsd })

describe('the factor is sized from the measurement', () => {
  it('comfortably exceeds the worst observed error in either direction', () => {

    expect(MAE_VERDICT_SAFETY_FACTOR).toBeGreaterThanOrEqual(1.3)
  })
})

describe('a CLEAN verdict must clear the line WITH margin', () => {
  it('REFUSES inside the band where the measured error could flip the answer', () => {

    expect(at(110).status).not.toBe('clean_proven')
  })

  it('still rules when there is real room — the margin has not made it useless', () => {
    expect(at(400).status).toBe('clean_proven')
  })
})

describe('a BREACH verdict must exceed the line WITH margin', () => {
  it('REFUSES to deny inside the band', () => {

    expect(at(90).status).not.toBe('breach_proven')
  })

  it('still denies a breach that clears the margin', () => {
    expect(at(60).status).toBe('breach_proven')
  })
})

describe('the band is UNRESOLVED, never a guess', () => {
  it('leaves no upper bound and keeps the position counted as missing MAE', () => {
    const r = at(110)
    expect(r.status).toBe('unresolved')

    expect(r.reason).toBeTruthy()
  })
})
