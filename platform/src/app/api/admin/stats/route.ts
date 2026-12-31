import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getOverviewStats, getVisitStats, getUtmBreakdown } from '@/lib/db'
import { getStripeRevenue } from '@/lib/stripe'
import { getWhopRevenue } from '@/lib/whop'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const [overview, visits, stripeRevenue, whopRevenue, utmBreakdown] = await Promise.all([
      getOverviewStats(),
      getVisitStats(),
      getStripeRevenue(),
      getWhopRevenue(),
      getUtmBreakdown(30),
    ])

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      users: overview.users,
      accounts: overview.accounts,
      payouts: overview.payouts,
      orders: overview.orders,
      revenue: {

        stripe: { total: stripeRevenue.total, count: stripeRevenue.count },
        whop: { total: whopRevenue.total, count: whopRevenue.count },

        card: { total: overview.orders.cardRevenueUsd, count: overview.orders.cardCompleted },
        crypto: { total: overview.orders.cryptoRevenueUsd, count: overview.orders.cryptoCompleted },

        totalAllSources: stripeRevenue.total + whopRevenue.total + Math.round(overview.orders.totalRevenueUsd * 100),
      },
      affiliates: overview.affiliates,
      traffic: {
        visits: {
          total: visits.total,
          today: visits.today,
          thisWeek: visits.thisWeek,
          thisMonth: visits.thisMonth,
        },
        checkout: {
          total: visits.checkoutTotal,
          today: visits.checkoutToday,
          thisWeek: visits.checkoutThisWeek,
          thisMonth: visits.checkoutThisMonth,
        },
        checkoutRate: visits.total > 0
          ? Math.round((visits.checkoutTotal / visits.total) * 10000) / 100
          : 0,
        utmSources: utmBreakdown,
      },
    })
  } catch (error) {
    console.error('[Admin Stats] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
