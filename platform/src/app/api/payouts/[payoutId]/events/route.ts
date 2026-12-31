import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getPayoutRequestById, getTraderVisiblePayoutEvents } from '@/lib/db'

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

    const payoutId = params.payoutId
    const payout = await getPayoutRequestById(payoutId)
    if (!payout || payout.userId !== payload.userId) {
      return NextResponse.json({ error: 'Payout not found' }, { status: 404 })
    }

    const rows = await getTraderVisiblePayoutEvents(payoutId)
    const events = rows.map((e) => ({
      id: e.id,
      eventType: e.eventType,
      stage: e.stage,
      message: e.message,
      actorKind: e.actorKind,
      createdAt: e.createdAt,
    }))
    return NextResponse.json({ events })
  } catch (error: any) {
    console.error('[Payouts][GET events] error:', error?.message)
    return NextResponse.json({ error: 'Failed to load payout events' }, { status: 500 })
  }
}
