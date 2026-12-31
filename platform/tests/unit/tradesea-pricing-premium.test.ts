import { describe, test, expect } from 'vitest'
import { PRODUCTS } from '../../src/lib/stripe'
import {
  TRADESEA_STANDARD_EVAL_PRICING,
  TRADESEA_PLATFORM_PREMIUM_USD,
  TRADESEA_PREMIUM_PEERS,
  getTradeseaStandardEvalPrice,
  sizeKeyFromNumeric,
  standardBasePriceUsd,
  tradeseaPremiumNote,
  tradeseaPremiumShort,
  type TradeseaSizeKey,
} from '../../src/lib/tradesea-pricing'

const EXPECTED_LADDER: Record<TradeseaSizeKey, number> = {
  '25k': 139,
  '50k': 159,
  '100k': 278,
  '150k': 338,
}

const BASE_PRODUCT = {
  '25k': PRODUCTS.STANDARD_25K,
  '50k': PRODUCTS.STANDARD_50K,
  '100k': PRODUCTS.STANDARD_100K,
  '150k': PRODUCTS.STANDARD_150K,
} as const

describe('Tradesea platform premium', () => {
  test('the premium is a single exported constant, > 0', () => {
    expect(TRADESEA_PLATFORM_PREMIUM_USD).toBe(40)
    expect(TRADESEA_PLATFORM_PREMIUM_USD).toBeGreaterThan(0)
  })

  test('customer-facing copy is BUILT from the constant, never hardcoded', () => {

    expect(tradeseaPremiumNote()).toContain(`+$${TRADESEA_PLATFORM_PREMIUM_USD}`)
    expect(tradeseaPremiumShort()).toContain(`+$${TRADESEA_PLATFORM_PREMIUM_USD}`)

    expect(tradeseaPremiumNote()).toContain(TRADESEA_PREMIUM_PEERS)
    expect(tradeseaPremiumNote().toLowerCase()).toContain('platform fee')
  })
})

describe('Tradesea standard eval ladder', () => {
  test('covers exactly the four sizes, in ascending order', () => {
    expect(TRADESEA_STANDARD_EVAL_PRICING.map((e) => e.sizeKey)).toEqual([
      '25k',
      '50k',
      '100k',
      '150k',
    ])
  })

  test('every price === the PRODUCTS standard price + the premium', () => {
    for (const entry of TRADESEA_STANDARD_EVAL_PRICING) {
      const base = BASE_PRODUCT[entry.sizeKey].priceMonthly / 100
      expect(
        entry.priceUsd,
        `${entry.sizeKey}: expected ${base} + ${TRADESEA_PLATFORM_PREMIUM_USD}`,
      ).toBe(base + TRADESEA_PLATFORM_PREMIUM_USD)
      expect(standardBasePriceUsd(entry.sizeKey)).toBe(base)
    }
  })

  test('the ladder is exactly 139 / 159 / 278 / 338 today', () => {

    for (const entry of TRADESEA_STANDARD_EVAL_PRICING) {
      expect(entry.priceUsd, entry.sizeKey).toBe(EXPECTED_LADDER[entry.sizeKey])
    }
  })

  test('numericSize matches the canonical PRODUCTS account size', () => {
    for (const entry of TRADESEA_STANDARD_EVAL_PRICING) {
      expect(entry.numericSize, entry.sizeKey).toBe(BASE_PRODUCT[entry.sizeKey].accountSize)
    }
  })

  test('labels stay the "$25K Tradesea Eval" shape used in receipts + emails', () => {
    expect(TRADESEA_STANDARD_EVAL_PRICING.map((e) => e.label)).toEqual([
      '$25K Tradesea Eval',
      '$50K Tradesea Eval',
      '$100K Tradesea Eval',
      '$150K Tradesea Eval',
    ])
  })
})

describe('lookup helpers stay exact-match (the 25K->50K fallthrough bug class)', () => {
  test('getTradeseaStandardEvalPrice resolves each size to its OWN price', () => {
    for (const [sizeKey, price] of Object.entries(EXPECTED_LADDER)) {
      expect(getTradeseaStandardEvalPrice(sizeKey as TradeseaSizeKey)?.priceUsd).toBe(price)
    }
  })

  test('unknown size keys / sizes return null, never a neighbouring tier', () => {
    expect(getTradeseaStandardEvalPrice('75k' as TradeseaSizeKey)).toBeNull()
    expect(sizeKeyFromNumeric(75_000)).toBeNull()
    expect(sizeKeyFromNumeric(25_000)).toBe('25k')
    expect(sizeKeyFromNumeric(150_000)).toBe('150k')
  })
})
