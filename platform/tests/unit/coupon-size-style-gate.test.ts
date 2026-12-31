import { describe, it, expect } from 'vitest'
import {
  WC_SUMMIT_FREE_CFG,
  freeCouponSlotMatches,
  FREE_ACCOUNT_SIZE_STYLE_MSG,
  accountSizeToNumeric,
} from '@/lib/promo'

const SUMMIT = WC_SUMMIT_FREE_CFG

describe('WC_SUMMIT_FREE_CFG config', () => {
  it('is single-use, electricOnly, requiredSize 25000, WealthCharts', () => {
    expect(SUMMIT.maxUses).toBe(1)
    expect(SUMMIT.electricOnly).toBe(true)
    expect(SUMMIT.requiredSize).toBe(25000)
    expect(SUMMIT.requiredProvider).toBe('wealthcharts')
  })

  it('rejection message is the owner-specified string exactly', () => {
    expect(FREE_ACCOUNT_SIZE_STYLE_MSG).toBe('This code is only available on the specified Electric account.')
  })
})

describe('accountSizeToNumeric', () => {
  it('maps size slugs to numeric USD', () => {
    expect(accountSizeToNumeric('25k')).toBe(25000)
    expect(accountSizeToNumeric('50k')).toBe(50000)
    expect(accountSizeToNumeric('100k')).toBe(100000)
    expect(accountSizeToNumeric('150k')).toBe(150000)
  })
  it('unknown → null', () => {
    expect(accountSizeToNumeric('75k')).toBeNull()
    expect(accountSizeToNumeric('')).toBeNull()
  })
})

describe('freeCouponSlotMatches — WC Summit 25K Electric gate', () => {
  it('ACCEPTS a 25K Electric (street, standard) slot', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '25k', billingStyle: 'standard', accountStyle: 'street' }),
    ).toBe(true)
  })

  it('ACCEPTS a 25K Electric (street, activation) slot — activation is not instant', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '25k', billingStyle: 'activation', accountStyle: 'street' }),
    ).toBe(true)
  })

  it('REJECTS 25K Diesel (street + instant)', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '25k', billingStyle: 'instant', accountStyle: 'street' }),
    ).toBe(false)
  })

  it('REJECTS 25K Gas (track)', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '25k', billingStyle: 'standard', accountStyle: 'track' }),
    ).toBe(false)
  })

  it('REJECTS a missing style (defaults are not Electric)', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '25k', billingStyle: 'standard' }),
    ).toBe(false)
  })

  it('REJECTS 50K Electric — wrong size', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '50k', billingStyle: 'standard', accountStyle: 'street' }),
    ).toBe(false)
  })

  it('REJECTS 100K Electric — wrong size', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '100k', billingStyle: 'standard', accountStyle: 'street' }),
    ).toBe(false)
  })

  it('REJECTS 150K Electric — wrong size', () => {
    expect(
      freeCouponSlotMatches(SUMMIT, { accountSize: '150k', billingStyle: 'standard', accountStyle: 'street' }),
    ).toBe(false)
  })
})
