import { PRODUCTS } from './stripe'

export type TradeseaSizeKey = '25k' | '50k' | '100k' | '150k'
export type TradeseaBillingStyle = 'standard' | 'activation' | 'instant'

export interface TradeseaPricingEntry {
  sizeKey: TradeseaSizeKey
  numericSize: 25_000 | 50_000 | 100_000 | 150_000
  priceUsd: number
  label: string
}

export const TRADESEA_PLATFORM_PREMIUM_USD = 40

export const TRADESEA_PREMIUM_PEERS = 'DeepCharts / WealthCharts'

export function tradeseaPremiumNote(): string {
  return `+$${TRADESEA_PLATFORM_PREMIUM_USD} per account vs ${TRADESEA_PREMIUM_PEERS} — covers the Tradesea platform fee`
}

export function tradeseaPremiumShort(): string {
  return `+$${TRADESEA_PLATFORM_PREMIUM_USD} vs ${TRADESEA_PREMIUM_PEERS}`
}

const STANDARD_BASE_BY_SIZE = {
  '25k': PRODUCTS.STANDARD_25K,
  '50k': PRODUCTS.STANDARD_50K,
  '100k': PRODUCTS.STANDARD_100K,
  '150k': PRODUCTS.STANDARD_150K,
} as const satisfies Record<TradeseaSizeKey, { priceMonthly: number; accountSize: number }>

const SIZE_ORDER: readonly {
  sizeKey: TradeseaSizeKey
  numericSize: TradeseaPricingEntry['numericSize']
  label: string
}[] = [
  { sizeKey: '25k',  numericSize: 25_000,  label: '$25K Tradesea Eval' },
  { sizeKey: '50k',  numericSize: 50_000,  label: '$50K Tradesea Eval' },
  { sizeKey: '100k', numericSize: 100_000, label: '$100K Tradesea Eval' },
  { sizeKey: '150k', numericSize: 150_000, label: '$150K Tradesea Eval' },
]

export function standardBasePriceUsd(sizeKey: TradeseaSizeKey): number {
  return STANDARD_BASE_BY_SIZE[sizeKey].priceMonthly / 100
}

export const TRADESEA_STANDARD_EVAL_PRICING: TradeseaPricingEntry[] = SIZE_ORDER.map(
  ({ sizeKey, numericSize, label }): TradeseaPricingEntry => ({
    sizeKey,
    numericSize,
    priceUsd: standardBasePriceUsd(sizeKey) + TRADESEA_PLATFORM_PREMIUM_USD,
    label,
  }),
)

export function getTradeseaStandardEvalPrice(sizeKey: TradeseaSizeKey): TradeseaPricingEntry | null {
  return TRADESEA_STANDARD_EVAL_PRICING.find(e => e.sizeKey === sizeKey) ?? null
}

export function sizeKeyFromNumeric(size: number): TradeseaSizeKey | null {
  return TRADESEA_STANDARD_EVAL_PRICING.find(e => e.numericSize === Number(size))?.sizeKey ?? null
}
