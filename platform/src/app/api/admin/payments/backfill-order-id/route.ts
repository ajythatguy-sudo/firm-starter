import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireAdmin } from '@/lib/require-admin'
import { ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  try {
    await ensureSchema()

    const { rowCount } = await sql.query(
      `UPDATE payments
          SET order_id = whop_payment_id
        WHERE order_id IS NULL
          AND whop_payment_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM instasettle_orders o WHERE o.id = payments.whop_payment_id)`,
    )

    const { rows: countRows } = await sql.query(
      `SELECT
         COUNT(*) FILTER (WHERE p.order_id IS NULL) AS remaining_null,
         COUNT(*) FILTER (WHERE p.order_id IS NULL AND p.whop_payment_id IS NOT NULL AND o.id IS NULL) AS legacy_whop_skipped
       FROM payments p
       LEFT JOIN instasettle_orders o ON o.id = p.whop_payment_id`,
    )

    return NextResponse.json({
      updated: rowCount || 0,
      remainingNull: Number(countRows[0]?.remaining_null ?? 0),
      legacyWhopSkipped: Number(countRows[0]?.legacy_whop_skipped ?? 0),
    })
  } catch (err: any) {
    console.error('[payments/backfill-order-id] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to backfill order_id' }, { status: 500 })
  }
}
