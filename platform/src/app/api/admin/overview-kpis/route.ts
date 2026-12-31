import { NextRequest, NextResponse } from 'next/server'
import { getAdminOverviewKpis } from '@/lib/admin-overview-kpis'
import { requireAdmin } from '@/lib/require-admin'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response

    return NextResponse.json(await getAdminOverviewKpis(), {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Admin Overview KPIs] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
