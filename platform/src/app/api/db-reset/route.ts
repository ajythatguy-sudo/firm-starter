import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {

  const vercelEnv = process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.VERCEL_ENV ?? ''
  if (process.env.NODE_ENV === 'production' || vercelEnv === 'production') {
    return NextResponse.json({ error: 'Not Found' }, { status: 404 })
  }

  const authHeader = request.headers.get('authorization') ?? ''
  const expected = `Bearer ${process.env.DB_INIT_SECRET ?? ''}`
  const ok = !!process.env.DB_INIT_SECRET
    && authHeader.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected))
  if (!ok) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await request.json().catch(() => ({}))
  if (body.confirm !== 'yes') {
    return NextResponse.json({
      warning: 'This will DELETE all data except admin accounts. Send { "confirm": "yes" } in the request body to proceed.',
    })
  }

  try {
    console.log('[DB Reset] Starting database reset...')

    const tablesToTruncate = [
      'provisioning_queue',
      'provisioning_locks',
      'trades',
      'daily_snapshots',
      'activation_invoices',
      'payout_requests',
      'commissions',
      'payments',
      'accounts',
      'kyc_logs',
      'webhook_logs',
      'stripe_processed_events',
      'email_verification_codes',
      'password_reset_tokens',
      'rate_limits',
    ]

    for (const table of tablesToTruncate) {
      try {
        await sql.query(`TRUNCATE TABLE ${table} CASCADE`)
        console.log(`[DB Reset] Truncated ${table}`)
      } catch (err: any) {
        console.warn(`[DB Reset] Skip ${table}: ${err.message}`)
      }
    }

    const deleted = await sql`DELETE FROM users WHERE is_admin IS NOT TRUE`
    console.log(`[DB Reset] Deleted ${deleted.rowCount} non-admin users`)

    await sql`
      UPDATE users SET
        stripe_customer_id = NULL,
        stripe_subscription_id = NULL,
        subscription_status = NULL,
        volumetrica_user_id = NULL,
        kyc_status = NULL,
        kyc_provider = NULL,
        kyc_provider_id = NULL,
        kyc_submitted_at = NULL,
        kyc_approved_at = NULL,
        kyc_rejected_reason = NULL,
        kyc_updated_at = NULL
      WHERE is_admin = true
    `
    console.log('[DB Reset] Reset admin external service fields')

    const admins = await sql`SELECT id, email FROM users WHERE is_admin = true`

    return NextResponse.json({
      success: true,
      message: 'Database reset complete. All user data wiped except admin.',
      adminsPreserved: admins.rows.map(r => r.email),
      tablesCleared: tablesToTruncate,
      usersDeleted: deleted.rowCount,
    })
  } catch (error: any) {
    console.error('[DB Reset] Error:', error)
    return NextResponse.json({ success: false, error: error.message }, { status: 500 })
  }
}
