import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getActiveGiveaway, getEntriesForUser } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const giveaway = await getActiveGiveaway()
    if (!giveaway) return NextResponse.json({ giveaway: null, entries: [], ticketCount: 0 })

    const entries = await getEntriesForUser(payload.userId, giveaway.id)
    const active = entries.filter(e => e.status === 'active')
    const ticketCount = active.reduce((s, e) => s + e.ticketCount, 0)

    return NextResponse.json({
      giveaway,
      entries,
      ticketCount,
      activeEntries: active.length,
    })
  } catch (error: any) {
    console.error('[Giveaway] me error:', error)
    return NextResponse.json({ error: 'Failed to fetch entries' }, { status: 500 })
  }
}
