import { NextRequest, NextResponse } from 'next/server'
import { getActiveGiveaway, getGiveawayStats } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest) {
  try {
    const giveaway = await getActiveGiveaway()
    if (!giveaway) {
      return NextResponse.json({ giveaway: null })
    }
    const stats = await getGiveawayStats(giveaway.id)
    return NextResponse.json({
      giveaway,
      stats: {
        totalParticipants: stats.uniqueParticipants,
      },
    })
  } catch (error: any) {
    console.error('[Giveaway] active error:', error)
    return NextResponse.json({ giveaway: null }, { status: 500 })
  }
}
