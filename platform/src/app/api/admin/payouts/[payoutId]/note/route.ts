import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getPayoutRequestById, getPayoutEventsByPayoutId, recordPayoutEvent, ensureSchema } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    await ensureSchema()
    const events = await getPayoutEventsByPayoutId(params.payoutId)
    return NextResponse.json({ events })
  } catch (error: any) {
    console.error('[Admin Payouts][note GET] error:', error?.message)
    return NextResponse.json({ error: 'Failed to load timeline' }, { status: 500 })
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rl) return rl

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    await ensureSchema()

    const payoutId = params.payoutId
    const payout = await getPayoutRequestById(payoutId)
    if (!payout) return NextResponse.json({ error: 'Payout not found' }, { status: 404 })

    const body = await request.json().catch(() => ({}))
    const message = String(body?.message ?? '').trim()
    const visibility = body?.visibility === 'trader' ? 'trader' : 'internal'
    if (!message) return NextResponse.json({ error: 'Message is required' }, { status: 400 })
    if (message.length > 2000) return NextResponse.json({ error: 'Message is too long (max 2000 chars)' }, { status: 400 })

    const res = await recordPayoutEvent({
      payoutRequestId: payoutId,
      eventType: 'note',
      fromStatus: payout.status,
      toStatus: payout.status,
      actor: admin.email ?? admin.id,
      actorKind: 'admin',
      visibility,
      message,
      payload: { manual: true },
    })

    if (!res.inserted) {
      return NextResponse.json({ error: 'Failed to record note' }, { status: 500 })
    }
    return NextResponse.json({ success: true, visibility })
  } catch (error: any) {
    console.error('[Admin Payouts][note] error:', error?.message)
    return NextResponse.json({ error: 'Failed to record note' }, { status: 500 })
  }
}
