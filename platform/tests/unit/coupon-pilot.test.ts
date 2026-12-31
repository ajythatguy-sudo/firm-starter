import { describe, it, expect } from 'vitest'
import {
  RESTRICTED_DISCOUNT_COUPONS,
  restrictedDiscountCouponConfig,
  restrictedFreeItemCount,
  freeCouponSlotMatches,
} from '@/lib/promo'
import { computeCartTotal, getOneTimePrice, type CartItem } from '@/lib/crypto-payments'

const PILOT = RESTRICTED_DISCOUNT_COUPONS.PILOT

describe('PILOT config', () => {
  it('is 50% off, Electric+Gas (excludeDiesel), buy-2-get-1-free, expiring', () => {
    expect(PILOT.discountRate).toBe(0.5)
    expect(PILOT.excludeDiesel).toBe(true)
    expect(PILOT.electricOnly).toBe(false)
    expect(PILOT.oncePerPerson).toBe(false)
    expect(PILOT.requiredSize).toBeUndefined()
    expect(PILOT.buyNGetFree).toEqual({ buy: 2, free: 1 })
  })

  it('ends Sunday 2026-07-19 23:59 Pacific', () => {
    expect(PILOT.endsAt).toBe('2026-07-19T23:59:00-07:00')

    expect(Date.parse('2026-07-18T12:00:00-07:00')).toBeLessThan(Date.parse(PILOT.endsAt!))
    expect(Date.parse('2026-07-20T00:00:00-07:00')).toBeGreaterThan(Date.parse(PILOT.endsAt!))
  })

  it('is resolvable case-insensitively', () => {
    expect(restrictedDiscountCouponConfig('pilot')).toBe(PILOT)
    expect(restrictedDiscountCouponConfig('  pilot ')).toBe(PILOT)
  })
})

describe('restrictedFreeItemCount (buy 2 get 1 free)', () => {
  it('gives one free per complete group of 3; none below 3', () => {
    expect(restrictedFreeItemCount(PILOT, 1)).toBe(0)
    expect(restrictedFreeItemCount(PILOT, 2)).toBe(0)
    expect(restrictedFreeItemCount(PILOT, 3)).toBe(1)
    expect(restrictedFreeItemCount(PILOT, 4)).toBe(1)
    expect(restrictedFreeItemCount(PILOT, 5)).toBe(1)
    expect(restrictedFreeItemCount(PILOT, 6)).toBe(2)
  })

  it('is 0 for a code with no buyNGetFree (e.g. WEALTH) and for null', () => {
    expect(restrictedFreeItemCount(RESTRICTED_DISCOUNT_COUPONS.WEALTH, 3)).toBe(0)
    expect(restrictedFreeItemCount(null, 3)).toBe(0)
    expect(restrictedFreeItemCount(PILOT, 0)).toBe(0)
  })
})

describe('PILOT scope predicate (freeCouponSlotMatches)', () => {
  const slot = (accountSize: string, billingStyle: string, accountStyle?: string) =>
    ({ accountSize, billingStyle, accountStyle } as any)

  it('accepts Electric (street/standard) and Gas (track standard + activation)', () => {
    expect(freeCouponSlotMatches(PILOT, slot('50k', 'standard', 'street'))).toBe(true)
    expect(freeCouponSlotMatches(PILOT, slot('50k', 'standard', 'track'))).toBe(true)
    expect(freeCouponSlotMatches(PILOT, slot('50k', 'activation', 'track'))).toBe(true)
  })

  it('rejects Diesel (instant billing) — no 50% and never the free account', () => {
    expect(freeCouponSlotMatches(PILOT, slot('50k', 'instant', 'street'))).toBe(false)
    expect(freeCouponSlotMatches(PILOT, slot('100k', 'instant', 'street'))).toBe(false)
  })
})

describe('computeCartTotal — PILOT stacked charge (server-authoritative)', () => {

  const unit = getOneTimePrice('50k', 'standard', true, 0.5, 'street')
  const items3: CartItem[] = Array.from({ length: 3 }, () => ({
    accountSize: '50k',
    billingStyle: 'standard',
    accountStyle: 'street',
  }))

  it('3 identical Electric accounts: 50% off + 1 free = pay for 2', () => {
    const { totalUsd, perItemUsd } = computeCartTotal(items3, true, 0.5, 1)
    expect(totalUsd).toBeCloseTo(2 * unit, 2)
    expect(perItemUsd.filter((p) => p === 0)).toHaveLength(1)
    expect(perItemUsd.filter((p) => p > 0)).toHaveLength(2)
  })

  it('default freeCheapestCount=0 is byte-identical (no free item) — back-compat', () => {
    const { totalUsd } = computeCartTotal(items3, true, 0.5)
    expect(totalUsd).toBeCloseTo(3 * unit, 2)
  })

  it('charge scales exactly with qty: 2→pay2, 3→pay2, 4→pay3, 5→pay4', () => {
    const mk = (n: number) => Array.from({ length: n }, () => ({ accountSize: '50k', billingStyle: 'standard', accountStyle: 'street' } as CartItem))
    const total = (n: number) => computeCartTotal(mk(n), true, 0.5, restrictedFreeItemCount(PILOT, n)).totalUsd
    expect(total(2)).toBeCloseTo(2 * unit, 2)
    expect(total(3)).toBeCloseTo(2 * unit, 2)
    expect(total(4)).toBeCloseTo(3 * unit, 2)
    expect(total(5)).toBeCloseTo(4 * unit, 2)
  })

  it('zeroes the CHEAPEST slot when sizes differ (keeps the priciest paid)', () => {
    const mixed: CartItem[] = [
      { accountSize: '100k', billingStyle: 'standard', accountStyle: 'street' },
      { accountSize: '25k', billingStyle: 'standard', accountStyle: 'street' },
      { accountSize: '50k', billingStyle: 'standard', accountStyle: 'street' },
    ]
    const cheapest = getOneTimePrice('25k', 'standard', true, 0.5, 'street')
    const full = computeCartTotal(mixed, true, 0.5, 0).totalUsd
    const withFree = computeCartTotal(mixed, true, 0.5, 1).totalUsd
    expect(full - withFree).toBeCloseTo(cheapest, 2)
  })
})
