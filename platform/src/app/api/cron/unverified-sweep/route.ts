import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema } from '@/lib/db'
import { sendUnverifiedAccountWarningEmail } from '@/lib/email'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const WARN_AFTER_DAYS = 14
const DELETE_AFTER_WARN_DAYS = 5

const WARN_BATCH_LIMIT = 200
const DELETE_BATCH_LIMIT = 200

const RESERVED_LOCAL_PARTS = new Set([
  'admin', 'support', 'noreply', 'no-reply', 'sales',
  'billing', 'security', 'legal', 'abuse', 'info',
  'help', 'contact', 'press', 'careers', 'jobs',
  'operations', 'team', 'hello',
])

function isReservedEmail(email: string | null | undefined): boolean {
  if (!email) return false
  const [local, domain] = String(email).toLowerCase().split('@')
  return domain === 'example.com'
    && RESERVED_LOCAL_PARTS.has(local || '')
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  await ensureSchema()

  let warned = 0
  let warnSkipped = 0
  let warnFailed = 0
  let deleted = 0
  let deleteSkipped = 0
  let deleteFailed = 0

  try {
    const { rows: warnTargets } = await sql.query(
      `SELECT u.id, u.email, u.name
         FROM users u
        WHERE COALESCE(u.email_verified, false) = false
          AND u.verification_warning_sent_at IS NULL
          AND u.created_at < NOW() - INTERVAL '${WARN_AFTER_DAYS} days'
          AND COALESCE(u.is_admin, false) = false
          AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM payout_requests p WHERE p.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM instasettle_orders o WHERE o.user_id = u.id)
        ORDER BY u.created_at ASC
        LIMIT $1`,
      [WARN_BATCH_LIMIT],
    )

    for (const row of warnTargets) {
      if (isReservedEmail(row.email)) {
        warnSkipped++
        continue
      }
      try {
        await sendUnverifiedAccountWarningEmail(
          row.email,
          row.name || '',
          DELETE_AFTER_WARN_DAYS,
        )

        await sql.query(
          `UPDATE users SET verification_warning_sent_at = NOW() WHERE id = $1`,
          [row.id],
        )
        warned++
      } catch (err: any) {
        warnFailed++
        console.error('[unverified-sweep] warn failed for', row.id, ':', err?.message)
      }
    }
  } catch (err: any) {
    console.error('[unverified-sweep] Phase A query failed:', err?.message)
  }

  try {
    const { rows: deleteTargets } = await sql.query(
      `SELECT u.id, u.email
         FROM users u
        WHERE COALESCE(u.email_verified, false) = false
          AND u.verification_warning_sent_at IS NOT NULL
          AND u.verification_warning_sent_at < NOW() - INTERVAL '${DELETE_AFTER_WARN_DAYS} days'
          AND COALESCE(u.is_admin, false) = false
          AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM payout_requests p WHERE p.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM instasettle_orders o WHERE o.user_id = u.id)
        ORDER BY u.verification_warning_sent_at ASC
        LIMIT $1`,
      [DELETE_BATCH_LIMIT],
    )

    for (const row of deleteTargets) {
      if (isReservedEmail(row.email)) {
        deleteSkipped++
        continue
      }
      try {
        const { rowCount } = await sql.query(
          `DELETE FROM users
             WHERE id = $1
               AND COALESCE(email_verified, false) = false
               AND COALESCE(is_admin, false) = false`,
          [row.id],
        )
        if (rowCount && rowCount > 0) deleted++
        else deleteSkipped++
      } catch (err: any) {
        deleteFailed++
        console.error('[unverified-sweep] delete failed for', row.id, ':', err?.message)
      }
    }
  } catch (err: any) {
    console.error('[unverified-sweep] Phase B query failed:', err?.message)
  }

  return NextResponse.json({
    ok: true,
    phaseA: { warned, skipped: warnSkipped, failed: warnFailed },
    phaseB: { deleted, skipped: deleteSkipped, failed: deleteFailed },
    config: {
      warnAfterDays: WARN_AFTER_DAYS,
      deleteAfterWarnDays: DELETE_AFTER_WARN_DAYS,
      warnBatchLimit: WARN_BATCH_LIMIT,
      deleteBatchLimit: DELETE_BATCH_LIMIT,
    },
  })
}
