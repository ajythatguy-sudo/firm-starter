import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  let selfUserId: string | null = null
  try {
    const token = request.cookies.get('token')?.value
    if (token) {
      const payload = verifyToken(token)
      if (payload?.userId) selfUserId = payload.userId
    }
  } catch {
    selfUserId = null
  }

  try {
    const { rows } = await sql.query(
      `SELECT pr.id,
              pr.amount,
              pr.reviewed_at,
              pr.user_id,
              u.name        AS first_name,
              u.surname     AS surname
         FROM payout_requests pr
         LEFT JOIN users u ON pr.user_id = u.id
        WHERE pr.status IN ('approved', 'paid')
          AND pr.reviewed_at IS NOT NULL
          AND pr.reviewed_at >= NOW() - INTERVAL '30 days'
          AND COALESCE(u.leaderboard_visible, TRUE) = TRUE
        ORDER BY pr.reviewed_at DESC
        LIMIT 50`,
    )

    const payouts = rows.map(r => {
      const first = String(r.first_name ?? '').trim()
      const lastInitial = String(r.surname ?? '').trim().charAt(0).toUpperCase()
      const displayName = first
        ? lastInitial
          ? `${first} ${lastInitial}.`
          : first
        : 'Trader'
      return {
        id: r.id,
        displayName,
        amount: Math.round(Number(r.amount)),
        approvedAt: r.reviewed_at?.toISOString?.() ?? r.reviewed_at,
        isSelf: selfUserId !== null && r.user_id === selfUserId,
      }
    })

    const res = NextResponse.json({ payouts })

    if (selfUserId) {
      res.headers.set('Cache-Control', 'private, no-store')
    } else {
      res.headers.set('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120')
    }
    return res
  } catch (err: any) {
    console.error('[recent-payouts-ticker] query failed:', err?.message)
    return NextResponse.json({ payouts: [] }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  }
}
