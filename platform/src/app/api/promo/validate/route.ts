import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserByAffiliateCode, getCouponByCode } from '@/lib/db'
import { getEffectiveDiscountRate } from '@/lib/crypto-payments'
import { restrictedDiscountCouponConfig, promoBoostedAffiliateRate, RESTRICTED_DISCOUNT_EXPIRED_MSG, RESTRICTED_DISCOUNT_DIESEL_MSG, RESTRICTED_DISCOUNT_ELECTRIC_MSG } from '@/lib/promo'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitResult = await rateLimit(request, RateLimitPresets.API_GENERAL, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const body = await request.json().catch(() => ({}))
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : ''
    const billingStyle = body.billingStyle || 'standard'

    if (!code) {
      return NextResponse.json({ valid: false, error: 'No code provided' }, { status: 400 })
    }

    const affiliate = await getUserByAffiliateCode(code)
    if (affiliate && affiliate.isAffiliate) {
      if (affiliate.id === payload.userId) {
        return NextResponse.json({ valid: false, error: 'Cannot use your own code' }, { status: 400 })
      }

      const discountRate = getEffectiveDiscountRate(billingStyle, promoBoostedAffiliateRate(affiliate.affiliateDiscountRate ?? null))
      return NextResponse.json({
        valid: true,
        type: 'affiliate',
        discountRate,
        discountPercent: Math.round(discountRate * 100),
      })
    }

    const coupon = await getCouponByCode(code)
    if (coupon && coupon.active) {
      if (coupon.maxUses && coupon.useCount >= coupon.maxUses) {
        return NextResponse.json({ valid: false, error: 'This coupon has reached its usage limit' }, { status: 400 })
      }

      const restricted = restrictedDiscountCouponConfig(code)
      if (restricted) {
        if (restricted.endsAt && Date.now() > Date.parse(restricted.endsAt)) {
          return NextResponse.json({ valid: false, error: RESTRICTED_DISCOUNT_EXPIRED_MSG }, { status: 400 })
        }
        if (restricted.excludeDiesel && billingStyle === 'instant') {
          return NextResponse.json({ valid: false, error: RESTRICTED_DISCOUNT_DIESEL_MSG }, { status: 400 })
        }
        if (restricted.electricOnly && billingStyle === 'instant') {
          return NextResponse.json({ valid: false, error: RESTRICTED_DISCOUNT_ELECTRIC_MSG }, { status: 400 })
        }
      }
      return NextResponse.json({
        valid: true,
        type: 'coupon',
        discountRate: coupon.discountRate,
        discountPercent: Math.round(coupon.discountRate * 100),

        buyNGetFree: restricted?.buyNGetFree ?? null,
      })
    }

    return NextResponse.json({ valid: false, error: 'Invalid promo code' }, { status: 400 })
  } catch (error) {
    console.error('[Promo Validate] Error:', error)
    return NextResponse.json({ error: 'Validation failed' }, { status: 500 })
  }
}
