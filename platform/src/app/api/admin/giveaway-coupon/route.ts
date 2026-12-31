import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, ensureCouponCode, getAllCoupons } from '@/lib/db'
import { RESTRICTED_DISCOUNT_COUPONS, WC_SUMMIT_FREE_CFG, isWcSummitGiveawayCode } from '@/lib/promo'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Not authenticated', status: 401 as const }
  const payload = verifyToken(token)
  if (!payload) return { error: 'Invalid token', status: 401 as const }
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return { error: 'Admin only', status: 403 as const }
  return { admin }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const restrictedCodes = Object.keys(RESTRICTED_DISCOUNT_COUPONS)
  const all = await getAllCoupons()

  const giveaway = all.filter(c => {
    const up = c.code.toUpperCase()
    return restrictedCodes.includes(up)
      || isWcSummitGiveawayCode(up)
      || c.discountRate >= 1
  })
  return NextResponse.json({ giveaway })
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()

  const seeded = []

  const wcSeedProvided = !!(process.env.WC_SUMMIT_SEED_CODES || '').trim()
  const wcSeedCodes = Array.from(new Set(
    (process.env.WC_SUMMIT_SEED_CODES || '')
      .split(',')
      .map(s => s.trim().toUpperCase())
      .filter(Boolean),
  )).filter(isWcSummitGiveawayCode)
  for (const code of wcSeedCodes) {
    const coupon = await ensureCouponCode({
      code,
      discountRate: 1,
      maxUses: WC_SUMMIT_FREE_CFG.maxUses,
      active: true,
      description: `Free-account giveaway (Electric only) — capped at ${WC_SUMMIT_FREE_CFG.maxUses} redemptions`,
    })
    seeded.push({
      code: coupon.code,
      discountRate: coupon.discountRate,
      maxUses: coupon.maxUses,
      useCount: coupon.useCount,
      active: coupon.active,
    })
  }

  for (const [code, cfg] of Object.entries(RESTRICTED_DISCOUNT_COUPONS)) {
    const pct = Math.round(cfg.discountRate * 100)
    const coupon = await ensureCouponCode({
      code,
      discountRate: cfg.discountRate,
      active: true,
      description:
        `${pct}% off` +
        `${cfg.buyNGetFree ? ` + buy ${cfg.buyNGetFree.buy} get ${cfg.buyNGetFree.free} free` : ''}` +
        `${cfg.electricOnly ? ' (Electric only)' : cfg.excludeDiesel ? ' (Electric & Gas)' : ''}` +
        `${cfg.oncePerPerson ? ', one per person' : ''}` +
        `${cfg.endsAt ? ` — ends ${cfg.endsAt}` : ''}`,
    })
    seeded.push({
      code: coupon.code,
      discountRate: coupon.discountRate,
      maxUses: coupon.maxUses,
      useCount: coupon.useCount,
      active: coupon.active,
    })
  }
  return NextResponse.json({
    seeded,

    wcSummitSeedProvided: wcSeedProvided,
    wcSummitSeeded: wcSeedCodes.length,
  })
}
