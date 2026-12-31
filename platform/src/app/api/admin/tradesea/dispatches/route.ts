import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, listRithmicBatches, ensureSchema } from '@/lib/db'
import { toAdminTradeseaDispatchDto } from '@/lib/admin-secret-egress'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/tradesea/dispatches] non-admin attempted: [dispatches/route.ts:20]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const limitParam = request.nextUrl.searchParams.get('limit')
    const limit = Math.min(Math.max(parseInt(limitParam || '50', 10) || 50, 1), 500)

    const batches = await listRithmicBatches(limit)
    const safeBatches = batches.map(toAdminTradeseaDispatchDto)
    console.log("[api/admin/tradesea/dispatches] [dispatches/route.ts:29]")
    return NextResponse.json(
      { success: true, batches: safeBatches },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err: any) {
    console.error('[api/admin/tradesea/dispatches] FATAL:', err?.stack || err)
    return NextResponse.json(
      { error: 'Failed to list dispatches' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}
