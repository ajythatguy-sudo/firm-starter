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

    const partialQuery = await sql`
      SELECT o.id,
             o.status,
             o.user_id,
             o.email,
             o.amount_usd,
             o.product_id,
             o.payment_method,
             o.authnet_trans_id,
             o.created_at,
             (SELECT id FROM payments WHERE whop_payment_id = o.id LIMIT 1) AS payment_id,
             (SELECT status FROM payments WHERE whop_payment_id = o.id LIMIT 1) AS payment_status,
             (SELECT id FROM accounts WHERE stripe_payment_id = o.id LIMIT 1) AS account_id
        FROM instasettle_orders o
       WHERE o.status != 'completed'
         AND (
           (SELECT id FROM payments WHERE whop_payment_id = o.id LIMIT 1) IS NOT NULL
         ) != (
           (SELECT id FROM accounts WHERE stripe_payment_id = o.id LIMIT 1) IS NOT NULL
         )
       ORDER BY o.created_at DESC
       LIMIT 200
    `

    const danglingQuery = await sql`
      SELECT a.id,
             a.user_id,
             a.account_size,
             a.billing_style,
             a.volumetrica_account_id,
             a.created_at
        FROM accounts a
       WHERE a.account_type = 'evaluation'
         AND a.status = 'upgraded'
         AND NOT EXISTS (
           SELECT 1 FROM accounts f
            WHERE f.funded_eval_account_id = a.id
              AND f.account_type = 'funded'
         )
       ORDER BY a.created_at DESC
       LIMIT 200
    `

    return NextResponse.json({
      success: true,
      partialCompletions: {
        count: partialQuery.rows.length,
        note: partialQuery.rows.length === 200 ? 'capped at 200 — actual count may be higher' : undefined,
        rows: partialQuery.rows,
      },
      danglingUpgradedEvals: {
        count: danglingQuery.rows.length,
        note: danglingQuery.rows.length === 200 ? 'capped at 200 — actual count may be higher' : undefined,
        rows: danglingQuery.rows,
      },
    })
  } catch (error: any) {
    console.error('[ReconcilePrecheck] Error:', error)
    return NextResponse.json({ error: error?.message || 'Precheck failed' }, { status: 500 })
  }
}
