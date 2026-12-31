import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema, getInstasettleOrderById } from '@/lib/db'
import { completeWealthChartsPurchase } from '@/lib/order-completion'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const t0 = Date.now()
  try {
    await ensureSchema()

    const { rows } = await sql.query(
      `SELECT o.id
         FROM instasettle_orders o
         JOIN payments p ON p.whop_payment_id = o.id AND p.status = 'succeeded'
        WHERE o.provider = 'wealthcharts'
          AND o.created_at > NOW() - interval '7 days'

          AND o.refunded_at IS NULL
          AND o.declined_at IS NULL
          AND LOWER(COALESCE(o.status, '')) NOT IN ('refunded', 'chargeback')

          AND (SELECT COUNT(*) FROM accounts a WHERE a.stripe_payment_id = o.id)
              < COALESCE(jsonb_array_length(o.cart_items_json), 1)

        ORDER BY o.created_at DESC
        LIMIT 25`,
    )

    const recovered: string[] = []
    const failed: Array<{ id: string; error: string }> = []
    for (const r of rows) {
      try {
        const order = await getInstasettleOrderById(r.id)
        if (!order) continue
        await completeWealthChartsPurchase(order)
        recovered.push(r.id)
      } catch (err: any) {
        failed.push({ id: r.id, error: err?.message || 'unknown' })
        console.error(`[wc-provisioning-recovery] re-drive failed for order ${r.id}:`, err?.message || err)
      }
    }

    if (rows.length > 0) {
      console.log(`[wc-provisioning-recovery] candidates=${rows.length} recovered=${recovered.length} failed=${failed.length}`)
    }
    return NextResponse.json({ ok: true, candidates: rows.length, recovered, failed, durationMs: Date.now() - t0 })
  } catch (err: any) {
    console.error('[wc-provisioning-recovery] FAILED:', err?.message || err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 200 })
  }
}
