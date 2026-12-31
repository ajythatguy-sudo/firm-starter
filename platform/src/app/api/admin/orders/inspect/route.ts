import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const raw = (searchParams.get('orderIds') || '').trim()
    if (!raw) {
      return NextResponse.json({ error: 'orderIds query param required (comma-separated)' }, { status: 400 })
    }
    const orderIds = raw.split(',').map(s => s.trim()).filter(Boolean)
    if (orderIds.length === 0) {
      return NextResponse.json({ error: 'No order IDs supplied' }, { status: 400 })
    }
    if (orderIds.length > 20) {
      return NextResponse.json({ error: 'Max 20 orders per request' }, { status: 400 })
    }

    const result: any[] = []
    for (const orderId of orderIds) {
      const orderRes = await sql.query(
        `SELECT id, status, user_id, email, amount_usd, billing_style, product_id, payment_method, authnet_trans_id, authnet_ref_id, cart_items_json, created_at, updated_at FROM instasettle_orders WHERE id = $1`,
        [orderId],
      )
      const payRes = await sql.query(
        `SELECT id, user_id, account_id, amount, currency, status, stripe_payment_intent_id, whop_payment_id, payment_type, created_at, updated_at FROM payments WHERE whop_payment_id = $1 ORDER BY created_at`,
        [orderId],
      )
      const accRes = await sql.query(
        `SELECT id, user_id, volumetrica_account_id, account_type, account_size, status, stripe_payment_id, billing_style, funded_eval_account_id, provisioning_status, provisioning_error, created_at, updated_at FROM accounts WHERE stripe_payment_id = $1 ORDER BY created_at`,
        [orderId],
      )
      const accIds = accRes.rows.map(r => r.id as string)
      let queueRes = { rows: [] as any[] }
      if (accIds.length > 0) {
        queueRes = await sql.query(
          `SELECT id, account_id, user_id, task_type, status, attempts, max_attempts, last_error, created_at, updated_at FROM provisioning_queue WHERE account_id = ANY($1) ORDER BY created_at`,
          [accIds],
        )
      }

      result.push({
        orderId,
        order: orderRes.rows[0] || null,
        payments: payRes.rows,
        accounts: accRes.rows,
        provisioningTasks: queueRes.rows,
      })
    }

    return NextResponse.json({ success: true, results: result })
  } catch (error: any) {
    console.error('[AdminOrderInspect] Error:', error)
    return NextResponse.json({ error: error?.message || 'Inspect failed' }, { status: 500 })
  }
}
