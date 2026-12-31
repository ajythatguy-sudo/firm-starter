import { describe, it, expect } from 'vitest'
import {
  RESTRICTED_DISCOUNT_COUPONS,
  restrictedDiscountCouponConfig,
  isRestrictedDiscountCoupon,
  freeCouponSlotMatches,
  RESTRICTED_DISCOUNT_ELECTRIC_MSG,
  RESTRICTED_DISCOUNT_ONCE_MSG,
} from '@/lib/promo'

const ROLEX = RESTRICTED_DISCOUNT_COUPONS.ROLEX

describe('ROLEX config', () => {
  it('is 40%-off, Electric-only, one-per-person, no size lock', () => {
    expect(ROLEX.discountRate).toBe(0.40)
    expect(ROLEX.electricOnly).toBe(true)
    expect(ROLEX.oncePerPerson).toBe(true)
    expect(ROLEX.requiredSize).toBeUndefined()
  })

  it('rejection messages are the exact strings the checkout returns', () => {
    expect(RESTRICTED_DISCOUNT_ELECTRIC_MSG).toBe('This code is only valid on an Electric account.')
    expect(RESTRICTED_DISCOUNT_ONCE_MSG).toBe('You have already used this code.')
  })
})

describe('restrictedDiscountCouponConfig / isRestrictedDiscountCoupon', () => {
  it('resolves ROLEX case-insensitively and trims whitespace', () => {
    expect(restrictedDiscountCouponConfig('ROLEX')).toBe(ROLEX)
    expect(restrictedDiscountCouponConfig('rolex')).toBe(ROLEX)
    expect(restrictedDiscountCouponConfig('  Rolex  ')).toBe(ROLEX)
    expect(isRestrictedDiscountCoupon('rolex')).toBe(true)
  })

  it('returns null / false for non-restricted codes (incl. the free code)', () => {
    expect(restrictedDiscountCouponConfig('DEEPXRED')).toBeNull()
    expect(restrictedDiscountCouponConfig('WELCOME10')).toBeNull()
    expect(restrictedDiscountCouponConfig('')).toBeNull()
    expect(isRestrictedDiscountCoupon('WELCOME10')).toBe(false)
  })

  it('WEALTH is restricted: 30% off, Electric + Gas (not Diesel), reusable', () => {
    const wealth = restrictedDiscountCouponConfig('WEALTH')
    expect(wealth).not.toBeNull()
    expect(wealth!.discountRate).toBe(0.30)
    expect(wealth!.electricOnly).toBe(false)
    expect(wealth!.excludeDiesel).toBe(true)
    expect(wealth!.oncePerPerson).toBe(false)
    expect(isRestrictedDiscountCoupon('wealth')).toBe(true)
  })
})

describe('ROLEX Electric-only gate (freeCouponSlotMatches, any size)', () => {
  const electric = (accountSize: string) => ({ accountSize, billingStyle: 'standard', accountStyle: 'street' })

  it('accepts Electric (street, non-instant) at ANY size', () => {
    for (const size of ['25k', '50k', '100k', '150k']) {
      expect(freeCouponSlotMatches(ROLEX, electric(size))).toBe(true)
    }
  })

  it('rejects Gas (track)', () => {
    expect(freeCouponSlotMatches(ROLEX, { accountSize: '50k', billingStyle: 'standard', accountStyle: 'track' })).toBe(false)
  })

  it('rejects Diesel (street + instant)', () => {
    expect(freeCouponSlotMatches(ROLEX, { accountSize: '50k', billingStyle: 'instant', accountStyle: 'street' })).toBe(false)
  })
})
