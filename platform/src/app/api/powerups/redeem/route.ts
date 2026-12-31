import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import { redeemCode } from '@/lib/powerup-redeem-codes'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

  const rl = await rateLimit(request, { maxRequests: 10, windowMs: 60_000, message: 'Too many attempts. Please wait a minute.' }, payload.userId)
  if (rl) return rl

  await ensureSchema()
  const body = await request.json().catch(() => ({}))
  const code = typeof body.code === 'string' ? body.code : ''

  const res = await redeemCode(code, payload.userId)
  if (!res.ok) {
    const status = res.code === 'used' || res.code === 'expired' ? 409 : 404
    return NextResponse.json({ error: res.error, reason: res.code }, { status })
  }
  return NextResponse.json({
    success: true,
    powerupType: res.powerupType,
    itemId: res.itemId,
    message: res.amountUsd != null
      ? `Redeemed! +$${res.amountUsd.toLocaleString()} ${res.label} is in your inventory — activate it on an account.`
      : `Redeemed! ${res.label} is in your inventory — activate it on an account.`,
  })
}
