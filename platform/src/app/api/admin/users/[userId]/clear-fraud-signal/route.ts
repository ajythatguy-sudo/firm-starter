import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  ensureSchema,
  clearAwarenessFlag,
  userHasChargebackOrFraudFlag,
  logWebhook,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const me = await getUserById(payload.userId)
  if (!me?.isAdmin) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { adminId: me.id }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    await ensureSchema()
    const { userId } = await params
    const target = await getUserById(userId)
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const body = await request.json().catch(() => ({}))
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : null

    if (body.target === 'awareness_flag') {
      await clearAwarenessFlag(userId, auth.adminId, note)
      await logWebhook({
        source: 'clear-fraud-signal',
        entityId: userId,
        entityType: 'user',
        payload: { target: 'awareness_flag', actor: auth.adminId, note },
        processed: true,
      })
      console.warn("[Admin/clear-fraud-signal] cleared awareness_flag for [clear-fraud-signal/route.ts:49]")
    } else if (body.target === 'order_refund') {
      const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : ''
      if (!orderId) {
        return NextResponse.json({ error: 'orderId is required for target=order_refund' }, { status: 400 })
      }
      const { rows } = await sql.query(
        `SELECT id, user_id, status FROM instasettle_orders WHERE id = $1 LIMIT 1`,
        [orderId],
      )
      if (rows.length === 0) {
        return NextResponse.json({ error: 'Order not found' }, { status: 404 })
      }
      if (String(rows[0].user_id) !== userId) {
        return NextResponse.json({ error: 'Order does not belong to this user' }, { status: 400 })
      }
      if (String(rows[0].status ?? '').toLowerCase() !== 'refunded') {
        return NextResponse.json({
          error: `Only a 'refunded' order can be cleared (order status is '${rows[0].status}'). Chargebacks are not clearable.`,
        }, { status: 400 })
      }

      await sql.query(
        `UPDATE instasettle_orders
            SET fraud_signal_cleared_at = NOW(),
                fraud_signal_cleared_by = $2
          WHERE id = $1`,
        [orderId, String(auth.adminId).slice(0, 255)],
      )
      await logWebhook({
        source: 'clear-fraud-signal',
        entityId: userId,
        entityType: 'user',
        payload: { target: 'order_refund', orderId, actor: auth.adminId, note },
        processed: true,
      })
      console.warn("[Admin/clear-fraud-signal] cleared refunded order [clear-fraud-signal/route.ts:85]")
    } else {
      return NextResponse.json({
        error: "Body must include target: 'awareness_flag' or 'order_refund' (with orderId).",
      }, { status: 400 })
    }

    const signal = await userHasChargebackOrFraudFlag(userId).catch(() => null)
    return NextResponse.json({ ok: true, signal })
  } catch (error: any) {
    console.error('[Admin/clear-fraud-signal POST] error:', error?.message)
    return NextResponse.json({ error: 'Failed to clear fraud signal' }, { status: 500 })
  }
}
