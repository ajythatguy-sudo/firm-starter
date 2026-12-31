import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, refreshUserBillingState, ensureBillingColumns } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    await ensureBillingColumns()

    const { rows } = await sql.query(
      `SELECT id, email FROM users WHERE volumetrica_user_id IS NOT NULL ORDER BY created_at ASC`,
    )

    let processed = 0
    let activeCount = 0
    let expiredCount = 0
    let errorCount = 0

    for (const u of rows) {
      try {
        const res = await refreshUserBillingState(u.id)
        if (res.status === 'active') activeCount++
        else expiredCount++
        processed++
      } catch (err: any) {
        errorCount++
        console.error("[BackfillBillingState] [backfill-billing-state/route.ts:41]")
      }
    }

    return NextResponse.json({
      total: rows.length,
      processed,
      active: activeCount,
      expired: expiredCount,
      errors: errorCount,
    })
  } catch (error: any) {
    console.error('[BackfillBillingState] Error:', error)
    return NextResponse.json({ error: error?.message || 'Backfill failed' }, { status: 500 })
  }
}
