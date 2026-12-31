import { describe, it, expect } from 'vitest'
import {
  streetAccountUsesEodDrawdown,
  DIESEL_TRAILING_EFFECTIVE_ISO,
} from '@/lib/accountRules'

describe('streetAccountUsesEodDrawdown — Diesel grandfather cutoff', () => {
  const cutoffMs = new Date(DIESEL_TRAILING_EFFECTIVE_ISO).getTime()
  const before = new Date(cutoffMs - 86_400_000).toISOString()
  const after = new Date(cutoffMs + 86_400_000).toISOString()

  it('Gas (track) always trails, regardless of billing/date', () => {
    expect(streetAccountUsesEodDrawdown('track', { billingStyle: 'instant', createdAt: after })).toBe(false)
    expect(streetAccountUsesEodDrawdown('track', { billingStyle: 'standard', createdAt: before })).toBe(false)
  })

  it('Electric (street, non-instant) is always EOD', () => {
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'standard', createdAt: after })).toBe(true)
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'activation', createdAt: before })).toBe(true)

    expect(streetAccountUsesEodDrawdown('street')).toBe(true)
  })

  it('Diesel created BEFORE the cutoff is grandfathered EOD', () => {
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant', createdAt: before })).toBe(true)
  })

  it('Diesel created ON/AFTER the cutoff trails intraday', () => {
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant', createdAt: after })).toBe(false)

    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant', createdAt: new Date(cutoffMs).toISOString() })).toBe(false)
  })

  it('Diesel with a missing/unparseable createdAt fails to EOD (safe: never tightens a live account)', () => {
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant' })).toBe(true)
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant', createdAt: 'not-a-date' })).toBe(true)
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant', createdAt: null })).toBe(true)
  })

  it('accepts a Date object as well as an ISO string', () => {
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant', createdAt: new Date(cutoffMs - 1000) })).toBe(true)
    expect(streetAccountUsesEodDrawdown('street', { billingStyle: 'instant', createdAt: new Date(cutoffMs + 1000) })).toBe(false)
  })
})
