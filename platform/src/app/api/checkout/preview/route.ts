import { NextRequest, NextResponse } from 'next/server'
import { getCouponByCode, getUserByAffiliateCode } from '@/lib/db'
import { getOneTimePrice, getEffectiveDiscountRate } from '@/lib/crypto-payments'
import { restrictedDiscountCouponConfig, freeCouponSlotMatches, promoBoostedAffiliateRate } from '@/lib/promo'
import { PRODUCTS } from '@/lib/stripe'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const VALID_SIZES = ['25k', '50k', '100k', '150k'] as const
const VALID_STYLES = ['standard', 'activation', 'instant'] as const

function normalizeAccountStyle(raw: unknown): 'track' | 'street' {
  return raw === 'street' ? 'street' : 'track'
}

function getStreetBasePrice(sizeKey: string): number {
  const product =
    sizeKey === '150k' ? PRODUCTS.STREET_150K
    : sizeKey === '100k' ? PRODUCTS.STREET_100K
    : sizeKey === '25k' ? PRODUCTS.STREET_25K
    : PRODUCTS.STREET_50K
  return product.priceMonthly / 100
}

export async function POST(request: NextRequest) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.API_GENERAL)
    if (rl) return rl

    const body = await request.json().catch(() => ({}))
    const accountSize = String(body.accountSize || '').toLowerCase()

    const accountStyle = normalizeAccountStyle(body.accountStyle ?? body.style)

    const rawBilling = String(body.billingStyle || 'standard').toLowerCase()
    const billingStyle = rawBilling === 'instant'
      ? 'instant'
      : (accountStyle === 'street' ? 'standard' : rawBilling)
    const promoCode = typeof body.promoCode === 'string' ? body.promoCode.trim().toUpperCase() : ''

    if (!VALID_SIZES.includes(accountSize as any)) {
      return NextResponse.json({ error: 'Invalid accountSize' }, { status: 400 })
    }
    if (!VALID_STYLES.includes(billingStyle as any)) {
      return NextResponse.json({ error: 'Invalid billingStyle' }, { status: 400 })
    }
    if (accountSize === '25k' && billingStyle === 'activation') {
      return NextResponse.json({ error: 'The $25K account is not available with Activation billing.' }, { status: 400 })
    }

    const billing = billingStyle as 'standard' | 'activation' | 'instant'

    const basePrice = billing === 'instant'
      ? getOneTimePrice(accountSize, 'instant', false)
      : accountStyle === 'street'
      ? getStreetBasePrice(accountSize)
      : getOneTimePrice(accountSize, billing, false)

    if (!promoCode) {
      return NextResponse.json({
        basePrice,
        discountedPrice: basePrice,
        discountRate: 0,
        codeType: 'none',
        codeApplied: null,
      })
    }

    let codeType: 'affiliate' | 'coupon' | 'invalid' = 'invalid'
    let customDiscountRate: number | null = null

    const affiliate = await getUserByAffiliateCode(promoCode).catch(() => null)
    if (affiliate?.isAffiliate) {
      codeType = 'affiliate'

      customDiscountRate = promoBoostedAffiliateRate((affiliate as any).affiliateDiscountRate ?? null)
    } else {
      const coupon = await getCouponByCode(promoCode).catch(() => null)
      if (coupon && (coupon as any).active && ((coupon as any).maxUses == null || ((coupon as any).useCount ?? 0) < (coupon as any).maxUses)) {
        codeType = 'coupon'
        customDiscountRate = (coupon as any).discountRate ?? null
      }
    }

    if (codeType === 'invalid') {
      return NextResponse.json({
        basePrice,
        discountedPrice: basePrice,
        discountRate: 0,
        codeType: 'invalid',
        codeApplied: promoCode,
      })
    }

    const restrictedCfg = codeType === 'coupon' ? restrictedDiscountCouponConfig(promoCode) : null
    if (restrictedCfg) {
      const expired = restrictedCfg.endsAt != null && Date.now() > Date.parse(restrictedCfg.endsAt)
      const wrongScope = !freeCouponSlotMatches(restrictedCfg, { accountSize, billingStyle: billing, accountStyle })
      if (expired || wrongScope) {
        return NextResponse.json({
          basePrice,
          discountedPrice: basePrice,
          discountRate: 0,
          codeType: 'invalid',
          codeApplied: promoCode,
        })
      }
    }

    const discountRate = getEffectiveDiscountRate(billing, customDiscountRate)
    const discountedPrice = Math.round(basePrice * (1 - discountRate) * 100) / 100

    return NextResponse.json({
      basePrice,
      discountedPrice,
      discountRate,
      codeType,
      codeApplied: promoCode,

      buyNGetFree: restrictedCfg?.buyNGetFree ?? null,
    })
  } catch (error: any) {
    console.error('[CheckoutPreview] Error:', error)
    return NextResponse.json({ error: error?.message || 'Preview failed' }, { status: 500 })
  }
}
