import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getDistinctJournalStrategies, getPerformanceByStrategy } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const include = request.nextUrl.searchParams.get('include') || ''
    const strategies = await getDistinctJournalStrategies(payload.userId)

    if (include.includes('performance')) {
      const performance = await getPerformanceByStrategy(payload.userId)
      return NextResponse.json({ strategies, performance })
    }
    return NextResponse.json({ strategies })
  } catch (err: any) {
    console.error('[Strategies GET] error:', err?.message)
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 })
  }
}
