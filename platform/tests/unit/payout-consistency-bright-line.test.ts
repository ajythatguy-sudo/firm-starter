import { describe, it, expect } from 'vitest'
import { analyzeConsistency, CONSISTENCY_PCT, type LogicalPosition } from '@/lib/payout-conduct-checks'

function pos(closedAt: string, netPnl: number): LogicalPosition {
  return { positionId: closedAt + ':' + netPnl, closedAt, netPnl } as unknown as LogicalPosition
}

const EFFECTIVE = '2026-07-06T00:00:00Z'

const violatingAfter = [
  pos('2026-07-10T15:00:00Z', 1000),
  pos('2026-07-11T15:00:00Z', 100),
  pos('2026-07-12T15:00:00Z', 100),
]

describe('Electric 30% consistency — non-retroactive bright line', () => {
  it('AUTO-DENIES a violating cycle that lies entirely on/after the effective date', () => {
    const r = analyzeConsistency(violatingAfter, true, EFFECTIVE)
    expect(r.severity).toBe('deny')
    expect(r.topDayPct).toBeGreaterThan(CONSISTENCY_PCT)
  })

  it('GRANDFATHERS a cycle that straddles the effective date (one trade before it)', () => {
    const straddle = [pos('2026-07-05T15:00:00Z', 50), ...violatingAfter]
    const r = analyzeConsistency(straddle, true, EFFECTIVE)
    expect(r.severity).toBe('none')
    expect(r.applies).toBe(false)
  })

  it('GRANDFATHERS a cycle entirely before the effective date', () => {
    const before = [
      pos('2026-06-20T15:00:00Z', 1000),
      pos('2026-06-21T15:00:00Z', 100),
    ]
    expect(analyzeConsistency(before, true, EFFECTIVE).severity).toBe('none')
  })

  it('fails SAFE (does not apply) when no effective date is supplied', () => {
    expect(analyzeConsistency(violatingAfter, true, null).severity).toBe('none')
    expect(analyzeConsistency(violatingAfter, true, undefined).severity).toBe('none')
  })

  it('never applies when applies=false (Gas / eval / non-funded), regardless of date', () => {
    expect(analyzeConsistency(violatingAfter, false, EFFECTIVE).severity).toBe('none')
  })

  it('does NOT deny a compliant cycle (no day over 30%) after the effective date', () => {

    const compliant = [
      pos('2026-07-13T15:00:00Z', 300),
      pos('2026-07-14T15:00:00Z', 300),
      pos('2026-07-15T15:00:00Z', 300),
      pos('2026-07-16T15:00:00Z', 100),
    ]
    expect(analyzeConsistency(compliant, true, EFFECTIVE).severity).toBe('none')
  })
})
