export const FLASH_PROMO_ENDS_AT = '2026-08-12T15:00:00-07:00'
export const flashPromoWindowActive = (): boolean => Date.now() < Date.parse(FLASH_PROMO_ENDS_AT)

type PromoDisplay = {
  live: boolean
  code: string
  rate: number
  label: string
  shortLabel: string
  endsAt: string
}

const FLASH_PROMO: PromoDisplay = {
  live: true,
  code: 'CPI',
  rate: 0.50,

  label: 'CPI Sale - 50% OFF Electric & Gas accounts',

  shortLabel: '50% off',
  endsAt: FLASH_PROMO_ENDS_AT,
}

const STANDING_PROMO: PromoDisplay = {
  live: true,
  code: 'WEALTH',
  rate: 0.30,

  label: '30% OFF Electric & Gas accounts',
  shortLabel: '30% off',

  endsAt: '2026-09-01T23:59:00-07:00',
}

export const ACTIVE_PROMO: PromoDisplay = {
  get live() { return (flashPromoWindowActive() ? FLASH_PROMO : STANDING_PROMO).live },
  get code() { return (flashPromoWindowActive() ? FLASH_PROMO : STANDING_PROMO).code },
  get rate() { return (flashPromoWindowActive() ? FLASH_PROMO : STANDING_PROMO).rate },
  get label() { return (flashPromoWindowActive() ? FLASH_PROMO : STANDING_PROMO).label },
  get shortLabel() { return (flashPromoWindowActive() ? FLASH_PROMO : STANDING_PROMO).shortLabel },
  get endsAt() { return (flashPromoWindowActive() ? FLASH_PROMO : STANDING_PROMO).endsAt },
}

export const promoDiscountedPrice = (full: number) =>
  +(full * (1 - ACTIVE_PROMO.rate)).toFixed(2)

export type FreeAccountCouponCfg = {
  maxUses: number
  electricOnly: boolean

  requiredSize?: 25000 | 50000 | 100000 | 150000

  requiredProvider?: 'volumetrica' | 'wealthcharts'
}

export const WC_SUMMIT_FREE_CFG: FreeAccountCouponCfg = {
  maxUses: 1, electricOnly: true, requiredSize: 25000, requiredProvider: 'wealthcharts',
}

const WC_SUMMIT_CODE_RE = /^WC[0-9A-Z]{8}$/
export const isWcSummitGiveawayCode = (code: string): boolean =>
  WC_SUMMIT_CODE_RE.test((code || '').trim().toUpperCase())

export const accountSizeToNumeric = (size: string): 25000 | 50000 | 100000 | 150000 | null => {
  switch ((size || '').trim().toLowerCase()) {
    case '25k': return 25000
    case '50k': return 50000
    case '100k': return 100000
    case '150k': return 150000
    default: return null
  }
}

export const FREE_ACCOUNT_SIZE_STYLE_MSG = 'This code is only available on the specified Electric account.'

const PROVIDER_LABEL: Record<string, string> = {
  wealthcharts: 'WealthCharts',
  volumetrica: 'DeepCharts',
}

export const freeAccountSizeStyleMsg = (
  cfg: { requiredSize?: number; requiredProvider?: string } | null | undefined,
): string => {
  if (!cfg) return FREE_ACCOUNT_SIZE_STYLE_MSG
  const size = cfg.requiredSize ? `${cfg.requiredSize / 1000}K ` : ''
  const provider = cfg.requiredProvider ? `${PROVIDER_LABEL[cfg.requiredProvider] ?? ''} ` : ''
  return `This code is only available on the ${size}${provider}Electric account.`
}

export const freeCouponSlotMatches = (
  cfg: { electricOnly: boolean; requiredSize?: number; excludeDiesel?: boolean },
  slot: { accountSize: string; billingStyle: string; accountStyle?: string },
): boolean => {
  if (cfg.electricOnly) {
    const isElectric = slot.accountStyle === 'street' && slot.billingStyle !== 'instant'
    if (!isElectric) return false
  }

  if (cfg.excludeDiesel && slot.billingStyle === 'instant') return false
  if (cfg.requiredSize != null) {
    if (accountSizeToNumeric(slot.accountSize) !== cfg.requiredSize) return false
  }
  return true
}

export const freeAccountCouponConfig = (code: string): FreeAccountCouponCfg | null =>
  isWcSummitGiveawayCode(code) ? WC_SUMMIT_FREE_CFG : null

export const isFreeAccountCoupon = (code: string): boolean =>
  freeAccountCouponConfig(code) != null

export const RESTRICTED_DISCOUNT_COUPONS: Record<string, {
  discountRate: number
  electricOnly: boolean
  oncePerPerson: boolean

  requiredSize?: 25000 | 50000 | 100000 | 150000

  excludeDiesel?: boolean

  endsAt?: string

  buyNGetFree?: { buy: number; free: number }
}> = {
  ROLEX: { discountRate: 0.40, electricOnly: true, oncePerPerson: true },

  PILOT: {
    discountRate: 0.50,
    electricOnly: false,
    oncePerPerson: false,
    excludeDiesel: true,
    endsAt: '2026-07-19T23:59:00-07:00',
    buyNGetFree: { buy: 2, free: 1 },
  },

  WEALTH: { discountRate: 0.30, electricOnly: false, oncePerPerson: false, excludeDiesel: true },

  FALL: { discountRate: 0.30, electricOnly: false, oncePerPerson: false, excludeDiesel: true },

  CPI: { discountRate: 0.50, electricOnly: false, oncePerPerson: false, excludeDiesel: true, endsAt: FLASH_PROMO_ENDS_AT },
}

export const isRestrictedDiscountCoupon = (code: string): boolean =>
  !!RESTRICTED_DISCOUNT_COUPONS[(code || '').trim().toUpperCase()]

export const restrictedDiscountCouponConfig = (code: string) =>
  RESTRICTED_DISCOUNT_COUPONS[(code || '').trim().toUpperCase()] ?? null

export const restrictedFreeItemCount = (
  cfg: { buyNGetFree?: { buy: number; free: number } } | null | undefined,
  cartSize: number,
): number => {
  const b = cfg?.buyNGetFree
  if (!b) return 0
  const group = b.buy + b.free
  if (group <= 0 || cartSize <= 0) return 0
  return Math.floor(cartSize / group) * b.free
}

export const RESTRICTED_DISCOUNT_ELECTRIC_MSG = 'This code is only valid on an Electric account.'

export const RESTRICTED_DISCOUNT_DIESEL_MSG = 'This code is valid on Electric and Gas accounts only, not Diesel (instant-funded).'

export const RESTRICTED_DISCOUNT_ONCE_MSG = 'You have already used this code.'

export const RESTRICTED_DISCOUNT_EXPIRED_MSG = 'This code has expired.'

export const promoBoostedAffiliateRate = (rate: number | null): number | null =>
  ACTIVE_PROMO.live ? Math.max(rate ?? 0.10, ACTIVE_PROMO.rate) : rate

export const activePromoAppliesTo = (opts: { accountStyle?: string; billingStyle?: string }): boolean => {
  if (!ACTIVE_PROMO.live) return false
  const cfg = RESTRICTED_DISCOUNT_COUPONS[ACTIVE_PROMO.code as keyof typeof RESTRICTED_DISCOUNT_COUPONS]
  if (!cfg) return true
  if (cfg.electricOnly) {
    const isElectric = opts.accountStyle === 'street' && opts.billingStyle !== 'instant'
    if (!isElectric) return false
  }
  if (cfg.excludeDiesel && opts.billingStyle === 'instant') return false
  return true
}

export const walletPromoRateForTier = (_opts: { accountStyle?: string; billingStyle?: string }): number =>
  0

export const walletDiscountedPrice = (
  fullUsd: number,
  opts: { accountStyle?: string; billingStyle?: string },
): number => +(fullUsd * (1 - walletPromoRateForTier(opts))).toFixed(2)
