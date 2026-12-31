import { NextRequest, NextResponse } from 'next/server'
import {
  getRevenueTimeSeries, getUserGrowthTimeSeries,
  getAccountTimeSeries, getVisitTimeSeries, getRevenueTotals,
  getAccountsSoldTotals, getAccountsSoldTimeSeries,
} from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'

export const dynamic = 'force-dynamic'

function rangeToDays(range: string): number {
  if (range === 'mtd') {
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), 1)
    return Math.max(1, Math.floor((now.getTime() - start.getTime()) / 86_400_000) + 1)
  }
  if (range === 'ytd') {
    const now = new Date()
    const start = new Date(now.getFullYear(), 0, 1)
    return Math.max(1, Math.floor((now.getTime() - start.getTime()) / 86_400_000) + 1)
  }
  if (range === '7d') return 7
  if (range === '90d') return 90
  return 30
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response

    const rangeParam = request.nextUrl.searchParams.get('range') || '30d'
    const days = rangeToDays(rangeParam)

    const tzParam = request.nextUrl.searchParams.get('tz') || 'UTC'

    const tz = /^[A-Za-z_+/0-9-]+$/.test(tzParam) ? tzParam : 'UTC'

    const [revenue, users, accounts, visits, revenueTotals, accountsSold, accountsSoldTotals] = await Promise.all([
      getRevenueTimeSeries(days, tz),
      getUserGrowthTimeSeries(days),
      getAccountTimeSeries(days),
      getVisitTimeSeries(days),
      getRevenueTotals(),
      getAccountsSoldTimeSeries(days),
      getAccountsSoldTotals(),
    ])

    const selectedRevenue = revenue.reduce(
      (acc, row) => {
        acc.card += row.card || 0
        acc.crypto += row.crypto || 0
        return acc
      },
      { card: 0, crypto: 0 },
    )
    const selectedRevenueTotal = {
      card: selectedRevenue.card,
      crypto: selectedRevenue.crypto,
      total: selectedRevenue.card + selectedRevenue.crypto,
    }
    const selectedAccountsSold = accountsSold.reduce(
      (acc, row) => {
        acc.size25k += row.size25k || 0
        acc.size50k += row.size50k || 0
        acc.size100k += row.size100k || 0
        acc.size150k += row.size150k || 0
        return acc
      },
      { size25k: 0, size50k: 0, size100k: 0, size150k: 0 },
    )
    const selectedAccountsSoldTotal = {
      ...selectedAccountsSold,
      total: selectedAccountsSold.size25k + selectedAccountsSold.size50k + selectedAccountsSold.size100k + selectedAccountsSold.size150k,
    }

    return NextResponse.json({
      revenue,
      users,
      accounts,
      visits,
      accountsSold,
      range: rangeParam,
      days,
      totals: {
        selected: selectedRevenueTotal,
        mtd: revenueTotals.mtd,
        last30: revenueTotals.last30,
        last90: revenueTotals.last90,
        allTime: revenueTotals.allTime,
      },
      accountsSoldTotals: {
        selected: selectedAccountsSoldTotal,
        mtd: accountsSoldTotals.mtd,
        last30: accountsSoldTotals.last30,
        last90: accountsSoldTotals.last90,
        allTime: accountsSoldTotals.allTime,
      },
    })
  } catch (error) {
    console.error('[Admin ChartData] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
