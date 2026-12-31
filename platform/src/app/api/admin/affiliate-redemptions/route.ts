import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

const TRACKED_SINCE = '2026-07-21T00:00:00-07:00'

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { rows } = await sql.query(
      `SELECT ap.id,
              ap.affiliate_user_id,
              u.email                    AS affiliate_email,
              ap.amount                  AS amount_cents,
              ap.status,
              ap.created_at,
              ap.processed_at,
              ap.granted_account_id,
              ap.granted_account_size,
              ap.granted_billing_style,
              a.provider                 AS account_provider,
              a.status                   AS account_status,
              a.account_type             AS account_type
         FROM affiliate_payouts ap
         LEFT JOIN users u    ON u.id = ap.affiliate_user_id
         LEFT JOIN accounts a ON a.id = ap.granted_account_id
        WHERE ap.payout_kind = 'commission_credit'
          AND ap.created_at >= $1
        ORDER BY ap.created_at DESC
        LIMIT 500`,
      [TRACKED_SINCE],
    )

    let granted = 0, grantedCents = 0, failed = 0, processing = 0
    for (const r of rows) {
      const s = String(r.status)
      if (s === 'paid') { granted++; grantedCents += Number(r.amount_cents) || 0 }
      else if (s === 'failed') failed++
      else processing++
    }

    return NextResponse.json({
      trackedSince: TRACKED_SINCE,
      stats: {
        total: rows.length,
        granted,
        grantedCents,
        failed,
        processing,
      },
      redemptions: rows.map(r => ({
        id: r.id,
        affiliateUserId: r.affiliate_user_id,
        affiliateEmail: r.affiliate_email || null,
        amountCents: Number(r.amount_cents) || 0,
        status: r.status,
        createdAt: r.created_at,
        processedAt: r.processed_at || null,
        grantedAccountId: r.granted_account_id || null,
        accountSize: r.granted_account_size || null,
        billingStyle: r.granted_billing_style || null,
        provider: r.account_provider || null,
        accountStatus: r.account_status || null,
        accountType: r.account_type || null,
      })),
    })
  } catch (err: any) {
    console.error('[api/admin/affiliate-redemptions] FAIL:', err?.message || err)
    return NextResponse.json({ error: 'Failed to load redemptions' }, { status: 500 })
  }
}
