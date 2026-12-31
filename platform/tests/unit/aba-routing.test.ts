import { describe, expect, it } from 'vitest'

import {
  ABA_ROUTING_NUMBER_REGEX,
  ACH_ACCOUNT_NUMBER_REGEX,
  isValidAbaRoutingNumber,
  isValidAchAccountNumber,
} from '@/lib/aba-routing'

const KNOWN_GOOD_ROUTING_NUMBERS = [
  '021000021',
  '026009593',
  '111000025',
  '121000248',
  '121042882',
  '011401533',
  '071000013',
  '322271627',
  '031101279',
  '061000104',
]

describe('isValidAbaRoutingNumber', () => {
  it('accepts every known-good real routing number', () => {
    for (const rn of KNOWN_GOOD_ROUTING_NUMBERS) {
      expect(isValidAbaRoutingNumber(rn), `${rn} must be accepted`).toBe(true)
    }
  })

  it('accepts a routing number with surrounding whitespace', () => {
    expect(isValidAbaRoutingNumber('  021000021  ')).toBe(true)
  })

  it('rejects a transposed pair — the defect this check exists for', () => {

    expect(ABA_ROUTING_NUMBER_REGEX.test('201000021')).toBe(true)
    expect(isValidAbaRoutingNumber('201000021')).toBe(false)

    expect(isValidAbaRoutingNumber('121000284')).toBe(false)

    expect(isValidAbaRoutingNumber('026009539')).toBe(false)
  })

  it('rejects a single mistyped digit', () => {
    expect(isValidAbaRoutingNumber('021000022')).toBe(false)
    expect(isValidAbaRoutingNumber('121000249')).toBe(false)
    expect(isValidAbaRoutingNumber('111000026')).toBe(false)
  })

  it('rejects all-zeros even though it satisfies the congruence', () => {
    expect(isValidAbaRoutingNumber('000000000')).toBe(false)
  })

  it('rejects wrong shapes and non-strings', () => {
    for (const bad of ['', '12345678', '1210002488', '12100024a', '021-000-021', ' ', null, undefined, 21000021]) {
      expect(isValidAbaRoutingNumber(bad as unknown), `${String(bad)} must be rejected`).toBe(false)
    }
  })
})

describe('isValidAchAccountNumber', () => {
  it('accepts 4 through 17 digits', () => {
    expect(isValidAchAccountNumber('1234')).toBe(true)
    expect(isValidAchAccountNumber('12345678901234567')).toBe(true)
    expect(isValidAchAccountNumber(' 000123456789 ')).toBe(true)
  })

  it('rejects too short, too long, and non-digits', () => {
    expect(isValidAchAccountNumber('123')).toBe(false)
    expect(isValidAchAccountNumber('123456789012345678')).toBe(false)

    expect(isValidAchAccountNumber('GB33BUKB20201555555555')).toBe(false)
    expect(isValidAchAccountNumber('1234-5678')).toBe(false)
    expect(isValidAchAccountNumber('')).toBe(false)
    expect(isValidAchAccountNumber(null)).toBe(false)
  })

  it('keeps the exported bound in sync with the helper', () => {
    expect(ACH_ACCOUNT_NUMBER_REGEX.test('1234')).toBe(true)
    expect(ACH_ACCOUNT_NUMBER_REGEX.test('123')).toBe(false)
  })
})
