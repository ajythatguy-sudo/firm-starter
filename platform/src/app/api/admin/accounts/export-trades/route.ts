import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { exportTradeListCsv } from '@/lib/volumetrica'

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

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const startDt = searchParams.get('startDt')
    const endDt = searchParams.get('endDt') || undefined
    const rawPositions = searchParams.get('rawPositions') === 'true'

    if (!startDt) {
      return NextResponse.json({ error: 'startDt is required' }, { status: 400 })
    }

    const result = await exportTradeListCsv(startDt, endDt, rawPositions)

    if (!result.success || !result.data) {
      return NextResponse.json({ error: result.message || 'Export failed' }, { status: 500 })
    }

    const filename = `trades-${startDt.split('T')[0]}${endDt ? `-to-${endDt.split('T')[0]}` : ''}.csv`

    return new NextResponse(result.data, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (error: any) {
    console.error('[Admin Export] Error:', error)
    return NextResponse.json({ error: 'Export failed: ' + error.message }, { status: 500 })
  }
}
