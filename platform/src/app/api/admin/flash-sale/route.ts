import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getAllCoupons,
  createCouponCode,
  deleteCouponCode,
  toggleCouponActive,
  isPromoCodeTaken,
} from '@/lib/db'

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
  const coupons = await getAllCoupons()
  return NextResponse.json({ coupons })
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : ''
  const discountRate = Number(body.discountRate)
  const description = typeof body.description === 'string' ? body.description.trim() : undefined

  if (!code || code.length < 3) {
    return NextResponse.json({ error: 'Code must be at least 3 characters' }, { status: 400 })
  }
  if (!Number.isFinite(discountRate) || discountRate < 0.01 || discountRate > 0.99) {
    return NextResponse.json({ error: 'Discount must be between 1% and 99% (use 0.20 for 20% off)' }, { status: 400 })
  }

  const existing = await isPromoCodeTaken(code)
  if (existing.taken) {
    const msg = existing.as === 'affiliate'
      ? 'This code is already used by an affiliate.'
      : 'That coupon code already exists.'
    return NextResponse.json({ error: msg }, { status: 400 })
  }

  try {
    const coupon = await createCouponCode({ code, discountRate, description })
    return NextResponse.json({ coupon })
  } catch (err: any) {
    if (err.message?.includes('unique') || err.message?.includes('duplicate')) {
      return NextResponse.json({ error: 'That coupon code already exists' }, { status: 400 })
    }
    throw err
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  const couponId = typeof body.couponId === 'string' ? body.couponId : ''
  const active = !!body.active
  if (!couponId) return NextResponse.json({ error: 'couponId required' }, { status: 400 })
  await toggleCouponActive(couponId, active)
  return NextResponse.json({ success: true })
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  await ensureSchema()
  const couponId = new URL(request.url).searchParams.get('couponId')
  if (!couponId) return NextResponse.json({ error: 'couponId required' }, { status: 400 })
  await deleteCouponCode(couponId)
  return NextResponse.json({ success: true })
}
