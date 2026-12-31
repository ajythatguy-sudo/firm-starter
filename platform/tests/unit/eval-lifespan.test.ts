import { describe, expect, it } from 'vitest'
import {
  EVAL_LIFESPAN_DAYS,
  evalDaysRemaining,
  evalLifespanAnchorIso,
  evalLifespanAnchorSql,
  evalLifespanDeadlineIso,
  toIsoTimestamp,
} from '@/lib/eval-lifespan'

const PURCHASED = '2026-07-28T02:22:35.537Z'
const RESET = '2026-08-20T18:05:49.655Z'

describe('evalLifespanAnchorSql', () => {
  it('prefers the cycle anchor and floors it at created_at', () => {
    expect(evalLifespanAnchorSql()).toBe(
      'GREATEST(COALESCE(cycle_started_at, created_at), created_at)',
    )
    expect(evalLifespanAnchorSql('a.')).toBe(
      'GREATEST(COALESCE(a.cycle_started_at, a.created_at), a.created_at)',
    )
  })
})

describe('evalLifespanAnchorIso — the paid reset restarts the window', () => {
  it('anchors on the reset, not the purchase, once a reset has been paid', () => {
    expect(evalLifespanAnchorIso({ createdAt: PURCHASED, cycleStartedAt: RESET })).toBe(RESET)
  })

  it('falls back to the purchase when no cycle anchor was ever persisted', () => {
    expect(evalLifespanAnchorIso({ createdAt: PURCHASED, cycleStartedAt: null })).toBe(PURCHASED)
    expect(evalLifespanAnchorIso({ createdAt: PURCHASED })).toBe(PURCHASED)
  })

  it('never lets an anchor written BEHIND the purchase shorten the window', () => {
    const earlier = '2026-07-01T00:00:00.000Z'
    expect(evalLifespanAnchorIso({ createdAt: PURCHASED, cycleStartedAt: earlier })).toBe(PURCHASED)
  })

  it('ignores an unparseable anchor', () => {
    expect(evalLifespanAnchorIso({ createdAt: PURCHASED, cycleStartedAt: 'garbage' })).toBe(PURCHASED)
  })
})

describe('evalLifespanDeadlineIso / evalDaysRemaining', () => {
  it('Joshua Barnes acc_ms416c5t: the reset on 8/20 buys a window to 9/14, not 8/22', () => {
    const deadline = evalLifespanDeadlineIso({ createdAt: PURCHASED, cycleStartedAt: RESET })
    expect(deadline).toBe('2026-09-14T18:05:49.655Z')

    const killedAt = Date.parse('2026-08-22T06:00:58.217Z')
    expect(evalDaysRemaining({ createdAt: PURCHASED, cycleStartedAt: RESET }, killedAt)).toBe(24)

    expect(evalDaysRemaining({ createdAt: PURCHASED, cycleStartedAt: null }, killedAt)).toBe(0)
  })

  it('counts whole days remaining (ceil) and clamps at zero', () => {
    const anchor = '2026-09-01T00:00:00.000Z'
    const dayOne = Date.parse('2026-09-01T12:00:00.000Z')
    expect(evalDaysRemaining({ createdAt: anchor }, dayOne)).toBe(EVAL_LIFESPAN_DAYS)
    const lastHour = Date.parse('2026-09-25T23:00:00.000Z')
    expect(evalDaysRemaining({ createdAt: anchor }, lastHour)).toBe(1)
    const after = Date.parse('2026-10-05T00:00:00.000Z')
    expect(evalDaysRemaining({ createdAt: anchor }, after)).toBe(0)
  })

  it('honours a custom lifespan', () => {
    expect(evalLifespanDeadlineIso({ createdAt: '2026-09-01T00:00:00.000Z' }, 10)).toBe(
      '2026-09-11T00:00:00.000Z',
    )
  })
})

describe('toIsoTimestamp', () => {
  it('normalises pg Date objects and strings, and rejects junk', () => {
    expect(toIsoTimestamp(new Date(RESET))).toBe(RESET)
    expect(toIsoTimestamp(RESET)).toBe(RESET)
    expect(toIsoTimestamp('2026-08-20 18:05:49.655+00')).toBe(RESET)
    expect(toIsoTimestamp(null)).toBeNull()
    expect(toIsoTimestamp(undefined)).toBeNull()
    expect(toIsoTimestamp('nope')).toBeNull()
    expect(toIsoTimestamp(new Date('nope'))).toBeNull()
  })
})
