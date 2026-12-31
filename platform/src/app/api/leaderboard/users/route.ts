import { NextRequest, NextResponse } from 'next/server'
import { getUserProfitLeaderboard } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const limit = Math.min(parseInt(searchParams.get('limit') || '25', 10) || 25, 25)
    const rows = await getUserProfitLeaderboard(limit)
    return NextResponse.json({
      leaderboard: rows.map((r, idx) => ({
        rank: idx + 1,
        initials: r.initials,
        totalProfit: r.totalProfit,
        accountCount: r.accountCount,
      })),
    })
  } catch (error: any) {
    console.error('[Leaderboard:users] error:', error)
    return NextResponse.json({ leaderboard: [] }, { status: 500 })
  }
}
