import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getGiveawayById,
  getGiveawayStats,
  getGiveawayParticipants,
  getRecentGiveawayEntries,
  ensureSchema,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    await ensureSchema()
    const giveaway = await getGiveawayById(params.id)
    if (!giveaway) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const [stats, participants, recent] = await Promise.all([
      getGiveawayStats(params.id),
      getGiveawayParticipants(params.id, 250),
      getRecentGiveawayEntries(params.id, 50),
    ])

    return NextResponse.json({ giveaway, stats, participants, recent })
  } catch (error: any) {
    console.error('[Admin Giveaway Entries]:', error)
    return NextResponse.json({ error: error?.message || 'Failed' }, { status: 500 })
  }
}
