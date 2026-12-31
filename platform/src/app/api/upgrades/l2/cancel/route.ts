import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { recordL2Canceled } from '@/lib/l2-billing'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rl = await rateLimit(request, RateLimitPresets.API_GENERAL, payload.userId)
    if (rl) return rl

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    if (!user.l2DataActive) {
      return NextResponse.json({ error: 'L2 subscription is not active' }, { status: 400 })
    }
    if (user.l2DataCanceledAt) {

      return NextResponse.json({
        status: 'already_canceled',
        canceledAt: user.l2DataCanceledAt,
        expiresAt: user.l2DataExpiresAt,
      })
    }

    await recordL2Canceled(user.id)

    return NextResponse.json({
      status: 'canceled',

      canceledAt: new Date().toISOString(),
      expiresAt: user.l2DataExpiresAt,
    })
  } catch (error: any) {
    console.error('[L2 Cancel] error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to cancel subscription' }, { status: 500 })
  }
}
