import { NextRequest, NextResponse } from 'next/server'
import { getLeaderboard } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const limit = Math.min(parseInt(searchParams.get('limit') || '100', 10) || 100, 200)
    const rows = await getLeaderboard(limit)

    return NextResponse.json({
      leaderboard: rows.map((r, idx) => ({
        rank: idx + 1,
        displayName: r.firstName ? `${r.firstName} ${r.lastInitial ?? ''}.`.trim() : 'Anonymous',
        accountSize: r.accountSize,
        balance: Math.round(r.balance * 100) / 100,
        pnl: Math.round(r.pnl * 100) / 100,
      })),
    }, {

      headers: { 'cache-control': 'public, s-maxage=60, stale-while-revalidate=300' },
    })
  } catch (error: any) {
    console.error('[Leaderboard] error:', error)
    return NextResponse.json({ leaderboard: [] }, { status: 500 })
  }
}
