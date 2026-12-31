import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getLatestBusinessHealthReport, getBusinessHealthReports } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const user = await getUserById(payload.userId)
    if (!user?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const historyParam = searchParams.get('history')
    if (historyParam) {
      const n = Math.min(50, Math.max(1, parseInt(historyParam, 10) || 10))
      const reports = await getBusinessHealthReports(n)
      return NextResponse.json({ reports })
    }

    const latest = await getLatestBusinessHealthReport()
    return NextResponse.json({ report: latest })
  } catch (err: any) {
    console.error('[business-health GET] error:', err)
    return NextResponse.json({ error: err?.message || 'Failed to load report' }, { status: 500 })
  }
}
