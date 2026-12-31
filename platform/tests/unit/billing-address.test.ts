import { describe, it, expect, afterEach } from 'vitest'
import {
  buildBillTo,
  normalizeBillingZip,
  normalizeBillingCountry,
  normalizeBillingStreet,
  normalizeBillingCity,
  normalizeBillingState,
} from '@/lib/billing-address'

describe('normalizeBillingZip', () => {
  it('keeps a plain US ZIP and ZIP+4', () => {
    expect(normalizeBillingZip('90210')).toBe('90210')
    expect(normalizeBillingZip('12345-6789')).toBe('12345-6789')
  })

  it('preserves international postcodes (spaces + letters)', () => {
    expect(normalizeBillingZip('SW1A 1AA')).toBe('SW1A 1AA')
    expect(normalizeBillingZip('K1A 0B1')).toBe('K1A 0B1')
  })

  it('trims surrounding whitespace', () => {
    expect(normalizeBillingZip('  90210  ')).toBe('90210')
  })

  it('strips characters Authnet has no business receiving', () => {
    expect(normalizeBillingZip('90210<script>')).toBe('90210script')
    expect(normalizeBillingZip('90#2$1%0')).toBe('90210')
  })

  it('caps at the Authnet 20-char zip limit', () => {
    expect(normalizeBillingZip('1'.repeat(40))).toHaveLength(20)
  })

  it('returns undefined for empty / whitespace / punctuation-only input', () => {
    expect(normalizeBillingZip('')).toBeUndefined()
    expect(normalizeBillingZip('   ')).toBeUndefined()
    expect(normalizeBillingZip('!!!')).toBeUndefined()
  })

  it('rejects separator-only input that survives sanitization', () => {
    expect(normalizeBillingZip('---')).toBeUndefined()
    expect(normalizeBillingZip('- - -')).toBeUndefined()
    expect(normalizeBillingZip('-')).toBeUndefined()
    expect(normalizeBillingZip('   -   ')).toBeUndefined()
  })

  it('returns undefined for non-string input', () => {
    expect(normalizeBillingZip(undefined)).toBeUndefined()
    expect(normalizeBillingZip(null)).toBeUndefined()
    expect(normalizeBillingZip(90210)).toBeUndefined()
    expect(normalizeBillingZip({ zip: '90210' })).toBeUndefined()
  })
})

describe('normalizeBillingCountry', () => {
  it('accepts a valid ISO alpha-2 and upper-cases it', () => {
    expect(normalizeBillingCountry('US')).toBe('US')
    expect(normalizeBillingCountry('gb')).toBe('GB')
    expect(normalizeBillingCountry(' ca ')).toBe('CA')
  })

  it('DROPS anything that is not a real alpha-2 — never defaults to US', () => {
    expect(normalizeBillingCountry('USA')).toBeUndefined()
    expect(normalizeBillingCountry('United States')).toBeUndefined()
    expect(normalizeBillingCountry('ZZ')).toBeUndefined()
    expect(normalizeBillingCountry('')).toBeUndefined()
    expect(normalizeBillingCountry('   ')).toBeUndefined()
    expect(normalizeBillingCountry(undefined)).toBeUndefined()
    expect(normalizeBillingCountry(null)).toBeUndefined()
    expect(normalizeBillingCountry(42)).toBeUndefined()
  })
})

describe('normalizeBillingStreet / City / State (free text)', () => {
  it('keeps ordinary values', () => {
    expect(normalizeBillingStreet('123 Main St, Apt 4B')).toBe('123 Main St, Apt 4B')
    expect(normalizeBillingCity('Beverly Hills')).toBe('Beverly Hills')
    expect(normalizeBillingState('CA')).toBe('CA')
    expect(normalizeBillingState('British Columbia')).toBe('British Columbia')
  })

  it('preserves non-ASCII international addresses', () => {
    expect(normalizeBillingStreet('Müller Straße 12')).toBe('Müller Straße 12')
    expect(normalizeBillingCity('São Paulo')).toBe('São Paulo')
    expect(normalizeBillingCity('Kraków')).toBe('Kraków')
    expect(normalizeBillingCity('東京')).toBe('東京')
  })

  it('strips control characters and collapses whitespace', () => {
    expect(normalizeBillingStreet('123\x00 Main\t\tSt\n')).toBe('123 Main St')
    expect(normalizeBillingCity('  New    York  ')).toBe('New York')
  })

  it('caps at the Authnet field limits (address 60 / city 40 / state 40)', () => {
    expect(normalizeBillingStreet('a'.repeat(100))).toHaveLength(60)
    expect(normalizeBillingCity('a'.repeat(100))).toHaveLength(40)
    expect(normalizeBillingState('a'.repeat(100))).toHaveLength(40)
  })

  it('returns undefined for empty / punctuation-only / non-string input', () => {
    expect(normalizeBillingStreet('')).toBeUndefined()
    expect(normalizeBillingStreet('   ')).toBeUndefined()
    expect(normalizeBillingStreet('---')).toBeUndefined()
    expect(normalizeBillingCity('...')).toBeUndefined()
    expect(normalizeBillingState(undefined)).toBeUndefined()
    expect(normalizeBillingStreet(123)).toBeUndefined()
  })
})

describe('buildBillTo', () => {
  it('builds the FULL address block when everything is real', () => {
    expect(buildBillTo({
      billingStreet: '123 Main St',
      billingCity: 'Beverly Hills',
      billingState: 'CA',
      billingZip: '90210',
      billingCountry: 'US',
    })).toEqual({
      address: '123 Main St',
      city: 'Beverly Hills',
      state: 'CA',
      zip: '90210',
      country: 'US',
    })
  })

  it('drops only the components that are not real (partial stays genuine)', () => {
    expect(buildBillTo({
      billingStreet: '   ',
      billingCity: 'Austin',
      billingState: '---',
      billingZip: '78701',
      billingCountry: 'ZZ',
    })).toEqual({ city: 'Austin', zip: '78701' })
  })

  it('builds the full block when both fields are real', () => {
    expect(buildBillTo({ billingZip: '90210', billingCountry: 'US' }))
      .toEqual({ zip: '90210', country: 'US' })
  })

  it('sends ZIP alone when country is missing (valid, high-signal AVS payload)', () => {
    expect(buildBillTo({ billingZip: '90210' })).toEqual({ zip: '90210' })
  })

  it('returns undefined for country-only input (no AVS signal without ZIP)', () => {
    expect(buildBillTo({ billingCountry: 'GB' })).toBeUndefined()
    expect(buildBillTo({ billingZip: '---', billingCountry: 'US' })).toBeUndefined()
  })

  it('returns undefined when a street is given but ZIP is missing', () => {
    expect(buildBillTo({
      billingStreet: '123 Main St',
      billingCity: 'Beverly Hills',
      billingState: 'CA',
      billingCountry: 'US',
    })).toBeUndefined()
  })

  it('returns undefined when NOTHING real was supplied', () => {
    expect(buildBillTo({})).toBeUndefined()
    expect(buildBillTo({ billingZip: '', billingCountry: '' })).toBeUndefined()
    expect(buildBillTo({ billingZip: '   ', billingCountry: 'ZZ' })).toBeUndefined()
    expect(buildBillTo({ billingZip: undefined, billingCountry: undefined })).toBeUndefined()
  })

  it('drops an invalid country instead of failing or defaulting the whole block', () => {
    expect(buildBillTo({ billingZip: '90210', billingCountry: 'USA' }))
      .toEqual({ zip: '90210' })
  })

  it('never emits empty-string members', () => {
    const out = buildBillTo({ billingZip: '90210', billingCountry: '!!' })
    expect(out).toEqual({ zip: '90210' })
    expect(Object.values(out ?? {})).not.toContain('')
  })

  describe('AUTHNET_AVS_BILLTO_ENABLED kill switch', () => {
    const prev = process.env.AUTHNET_AVS_BILLTO_ENABLED
    afterEach(() => {
      if (prev === undefined) delete process.env.AUTHNET_AVS_BILLTO_ENABLED
      else process.env.AUTHNET_AVS_BILLTO_ENABLED = prev
    })

    it.each(['false', 'False', 'FALSE', ' false ', '0', 'off', 'OFF', 'no'])(
      'sends NO billTo when set to %j',
      (val) => {
        process.env.AUTHNET_AVS_BILLTO_ENABLED = val
        expect(buildBillTo({ billingZip: '90210', billingCountry: 'US' })).toBeUndefined()
      },
    )

    it('stays ENABLED when unset or set to anything else (fail-safe default on)', () => {
      delete process.env.AUTHNET_AVS_BILLTO_ENABLED
      expect(buildBillTo({ billingZip: '90210' })).toEqual({ zip: '90210' })
      process.env.AUTHNET_AVS_BILLTO_ENABLED = 'true'
      expect(buildBillTo({ billingZip: '90210' })).toEqual({ zip: '90210' })
    })
  })
})
