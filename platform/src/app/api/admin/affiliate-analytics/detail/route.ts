import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireAffiliateAdmin } from '@/lib/affiliate-admin'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAffiliateAdmin(request)
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })

    const code = (request.nextUrl.searchParams.get('code') || '').trim().toUpperCase()
    if (!code) return NextResponse.json({ error: 'code is required' }, { status: 400 })

    if (!auth.isFullAdmin && auth.scope === 'network') {
      const myCode = (auth.user.affiliateCode || '').trim().toUpperCase()
      if (!myCode) return NextResponse.json({ error: 'No affiliate code on your account.' }, { status: 403 })
      const inNetwork = await sql.query(
        `SELECT 1 FROM users WHERE UPPER(affiliate_code) = $1 AND UPPER(referred_by) = $2 LIMIT 1`,
        [code, myCode],
      )
      if (inNetwork.rows.length === 0) {
        return NextResponse.json({ error: 'This affiliate is not in your network.' }, { status: 403 })
      }
    }

    const [signups, commissions] = await Promise.all([
      sql.query(
        `SELECT u.id, u.email, u.name, u.surname, u.country, u.created_at AS signed_up_at,
                COALESCE(pay.orders, 0)::int AS orders,
                COALESCE(pay.spend_cents, 0)::bigint AS spend_cents,
                pay.last_purchase_at,
                COALESCE(acc.funded_accounts, 0)::int AS funded_accounts
           FROM users u
           LEFT JOIN LATERAL (
             SELECT COUNT(*) AS orders, SUM(p.amount) AS spend_cents, MAX(p.created_at) AS last_purchase_at
               FROM payments p WHERE p.user_id = u.id AND p.status = 'succeeded'
           ) pay ON TRUE
           LEFT JOIN LATERAL (
             SELECT COUNT(*) AS funded_accounts
               FROM accounts a WHERE a.user_id = u.id AND a.account_type = 'funded'
           ) acc ON TRUE
          WHERE UPPER(u.referred_by) = $1
          ORDER BY u.created_at DESC
          LIMIT 200`,
        [code],
      ),
      sql.query(
        `SELECT c.id, c.amount, c.status, c.commission_type, c.created_at, c.paid_at,
                ru.email AS referred_email
           FROM commissions c
           LEFT JOIN users ru ON ru.id = c.referred_user_id
          WHERE c.affiliate_user_id = (SELECT id FROM users WHERE UPPER(affiliate_code) = $1 LIMIT 1)
          ORDER BY c.created_at DESC
          LIMIT 200`,
        [code],
      ),
    ])

    return NextResponse.json({ code, signups: signups.rows, commissions: commissions.rows })
  } catch (err: any) {
    console.error('[affiliate-analytics/detail] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to load affiliate detail' }, { status: 500 })
  }
}
