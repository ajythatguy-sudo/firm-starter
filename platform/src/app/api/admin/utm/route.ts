import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUtmBreakdown, getUsersByUtmSource } from '@/lib/db'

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

    const days = Math.min(Number(request.nextUrl.searchParams.get('days')) || 30, 365)

    const [trafficBySource, signupsBySource] = await Promise.all([
      getUtmBreakdown(days),
      getUsersByUtmSource(days),
    ])

    return NextResponse.json({
      days,
      generatedAt: new Date().toISOString(),
      trafficBySource,
      signupsBySource,
    })
  } catch (error) {
    console.error('[Admin UTM] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
