import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById } from '@/lib/db'
import { refundTradeseaPurchase } from '@/lib/tradesea-refund'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    await ensureSchema()
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/tradesea/refund] non-admin attempted: [refund/route.ts:18]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await request.json().catch(() => ({}))
    const reason = String(body?.reason || '').trim()
    if (!reason) {
      return NextResponse.json({ error: 'reason is required' }, { status: 400 })
    }
    const amountUsd = body?.amountUsd != null ? Number(body.amountUsd) : undefined
    const windowHours = body?.windowHours != null ? Number(body.windowHours) : 24

    console.log("[api/admin/tradesea/refund] [refund/route.ts:30]")

    const result = await refundTradeseaPurchase({
      accountId: params.id,
      amountUsd,
      windowHours: windowHours > 0 ? windowHours : undefined,
      reason: `${reason} (admin=${admin.email})`,
    })

    return NextResponse.json(result)
  } catch (err: any) {
    console.error('[api/admin/tradesea/refund] FATAL:', err?.stack || err)
    return NextResponse.json({ error: err?.message || 'Refund failed' }, { status: 500 })
  }
}
