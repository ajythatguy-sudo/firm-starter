import 'server-only'
import { type FreeAccountCouponCfg, WC_SUMMIT_FREE_CFG, isWcSummitGiveawayCode } from './promo'

export const freeAccountCouponConfig = (code: string): FreeAccountCouponCfg | null =>
  isWcSummitGiveawayCode(code) ? WC_SUMMIT_FREE_CFG : null

export const isFreeAccountCoupon = (code: string): boolean =>
  freeAccountCouponConfig(code) != null
