import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getCardsChargedSummary,
  getCardsChargedTimeSeries,
  getCardsChargedByType,
  getRevenueLensComparison,
} from '@/lib/db'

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

    const [summary, series, byType, lenses] = await Promise.all([
      getCardsChargedSummary(),
      getCardsChargedTimeSeries(30),
      getCardsChargedByType(1),
      getRevenueLensComparison(),
    ])

    return NextResponse.json({ summary, series, byType, lenses })
  } catch (error) {
    console.error('[Admin RevenueCards] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
