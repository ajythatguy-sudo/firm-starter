import { describe, it, expect } from 'vitest'
import { canonicalizeEmailForRedemption } from '@/lib/db'

describe('canonicalizeEmailForRedemption', () => {
  it('lowercases + trims', () => {
    expect(canonicalizeEmailForRedemption('  Foo@X.com ')).toBe('foo@x.com')
  })

  it('strips +tag sub-addressing (any domain)', () => {
    expect(canonicalizeEmailForRedemption('foo+promo@example.com')).toBe('foo@example.com')
    expect(canonicalizeEmailForRedemption('foo+1@example.com')).toBe('foo@example.com')
  })

  it('collapses gmail dots and normalizes googlemail → gmail', () => {
    expect(canonicalizeEmailForRedemption('f.o.o@gmail.com')).toBe('foo@gmail.com')
    expect(canonicalizeEmailForRedemption('f.o.o+x@googlemail.com')).toBe('foo@gmail.com')
  })

  it('does NOT collapse dots for non-gmail domains', () => {
    expect(canonicalizeEmailForRedemption('f.o.o@example.com')).toBe('f.o.o@example.com')
  })

  it('null / empty / malformed → null or raw', () => {
    expect(canonicalizeEmailForRedemption('')).toBeNull()
    expect(canonicalizeEmailForRedemption(null)).toBeNull()
    expect(canonicalizeEmailForRedemption(undefined)).toBeNull()
    expect(canonicalizeEmailForRedemption('notanemail')).toBe('notanemail')
  })

  it('all common farming aliases collapse to ONE identity', () => {
    const canonical = 'attacker@gmail.com'
    for (const alias of [
      'attacker+1@gmail.com',
      'attacker+anything@gmail.com',
      'att.ack.er@gmail.com',
      'ATTACKER@GMAIL.COM',
      'attacker+x@googlemail.com',
      '  Attacker@Gmail.com ',
    ]) {
      expect(canonicalizeEmailForRedemption(alias)).toBe(canonical)
    }
  })
})
