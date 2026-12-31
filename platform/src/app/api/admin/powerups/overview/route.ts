import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  ensureSchema,
  getPowerupOverviewStats,
  getProfitBonusStats,
} from '@/lib/db'
import { POWERUP_CATALOG, POWERUP_TYPES } from '@/lib/powerups'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await ensureSchema()

    const [statsBySlug, profitBonus] = await Promise.all([
      getPowerupOverviewStats(POWERUP_TYPES),
      getProfitBonusStats(),
    ])

    const features = POWERUP_TYPES.map((slug) => {
      const def = POWERUP_CATALOG[slug]
      const s = statsBySlug[slug] ?? { purchases: 0, revenueUsd: 0, holders: 0 }
      return {
        type: slug,
        label: def?.label ?? slug,
        purchases: s.purchases,
        revenueUsd: s.revenueUsd,
        holders: s.holders,
      }
    })

    const bb = statsBySlug['balance_boost'] ?? { purchases: 0, revenueUsd: 0 }

    return NextResponse.json({
      success: true,
      features,
      profitBonus: {
        creditedCount: profitBonus.creditedCount,
        creditedUsd: profitBonus.creditedUsd,
        pending: profitBonus.pendingCount,
        failed: profitBonus.failedCount,
        ambiguous: profitBonus.ambiguousCount,
      },
      balanceBoost: {
        purchases: bb.purchases,
        revenueUsd: bb.revenueUsd,
      },
    })
  } catch (error: any) {
    console.error('[AdminPowerupsOverview][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: error?.message || 'Failed to load powerups overview' }, { status: 500 })
  }
}
