import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  try {

    const { rows } = await sql.query(`
      SELECT a.id                          AS account_id,
             a.vol_header                  AS vol_header,
             a.volumetrica_account_id      AS vol_uuid,
             a.account_size                AS account_size,
             a.billing_style               AS billing_style,
             a.funded_eval_account_id      AS linked_eval_id,
             a.created_at                  AS created_at,
             a.updated_at                  AS updated_at,
             ROUND(EXTRACT(EPOCH FROM (NOW() - a.created_at)) / 60)::int AS minutes_since_created,
             u.id                          AS user_id,
             u.email                       AS user_email,
             u.name                        AS user_name,
             u.surname                     AS user_surname,
             u.kyc_status                  AS user_kyc_status
        FROM accounts a
        LEFT JOIN users u ON u.id = a.user_id
       WHERE a.account_type      = 'funded'
         AND a.status            = 'initialized'
         AND a.billing_style     IN ('standard', 'instant')
         AND a.funded_eval_account_id IS NOT NULL
         AND a.created_at        < NOW() - INTERVAL '30 minutes'
         AND a.created_at        > NOW() - INTERVAL '7 days'
         AND EXISTS (
           SELECT 1 FROM accounts e
            WHERE e.id     = a.funded_eval_account_id
              AND e.status = 'upgraded'
         )
       ORDER BY a.created_at ASC
       LIMIT 100
    `)

    return NextResponse.json({
      ok: true,
      window: 'created > 30 min ago',
      count: rows.length,
      stuck: rows,
    })
  } catch (err: any) {
    console.error('[admin/internal/stuck-initialized]', err)
    return NextResponse.json({ error: err?.message || 'query failed' }, { status: 500 })
  }
}
