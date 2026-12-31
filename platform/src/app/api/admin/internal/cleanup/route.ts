import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import { NextRequest, NextResponse } from 'next/server'
import { MANUAL_REJECTION_SAFE_RAIL_SQL } from '@/lib/payout-rail-safety'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const CRON_SECRET = process.env.CRON_SECRET

function verifyBearer(authHeader: string): boolean {
  if (!CRON_SECRET) return false
  const expected = `Bearer ${CRON_SECRET}`
  const actualBytes = Buffer.from(authHeader)
  const expectedBytes = Buffer.from(expected)
  return actualBytes.length === expectedBytes.length
    && crypto.timingSafeEqual(actualBytes, expectedBytes)
}
interface CleanupRequest {
  target: 'user' | 'payout'
  id: string
  action?: 'delete' | 'mark_paid'
  expectedEmail?: string
  expectedStatus?: string
}

export async function POST(request: NextRequest) {
  if (!verifyBearer(request.headers.get('authorization') ?? '')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: CleanupRequest
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  if (!body.target || !body.id) {
    return NextResponse.json({ error: 'target and id required' }, { status: 400 })
  }

  if (body.target === 'payout' && body.action === 'mark_paid') {
    return NextResponse.json({
      error: 'The cleanup mark_paid action is retired. Record a typed provider-dashboard attestation through the admin payout workflow.',
      code: 'payout_mark_paid_receipt_required',
      replacement: '/api/admin/payouts',
    }, { status: 410 })
  }

  try {
    if (body.target === 'user') {
      if (!body.expectedEmail) {
        return NextResponse.json({ error: 'expectedEmail required for user target' }, { status: 400 })
      }
      const { rows } = await sql.query(
        `SELECT id, email
           FROM users
          WHERE id = $1
            AND LOWER(email) = LOWER($2)
            AND COALESCE(email_verified, FALSE) = FALSE
          LIMIT 1`,
        [body.id, body.expectedEmail],
      )
      if (rows.length !== 1) {
        return NextResponse.json({
          ok: false,
          reason: 'no matching unverified user — id/email mismatch or already verified',
        }, { status: 404 })
      }
      const deleted = await sql.query(
        `DELETE FROM users
          WHERE id = $1
            AND LOWER(email) = LOWER($2)
            AND COALESCE(email_verified, FALSE) = FALSE
        RETURNING id`,
        [body.id, body.expectedEmail],
      )
      return NextResponse.json({
        ok: deleted.rows.length === 1,
        target: 'user',
        deleted: deleted.rows.length,
        deletedEmail: rows[0].email,
      }, { status: deleted.rows.length === 1 ? 200 : 409 })
    }

    if (body.target === 'payout') {
      if (!body.expectedStatus) {
        return NextResponse.json({ error: 'expectedStatus required for payout target' }, { status: 400 })
      }
      const { rows } = await sql.query(
        `SELECT id, status, amount, user_id, payment_method,
                mercury_send_status, wise_send_status
           FROM payout_requests
          WHERE id = $1
            AND status = $2
          LIMIT 1`,
        [body.id, body.expectedStatus],
      )
      if (rows.length !== 1) {
        return NextResponse.json({
          ok: false,
          reason: 'no matching payout — id/status mismatch',
        }, { status: 404 })
      }

      const mercuryStatus = String(rows[0].mercury_send_status ?? '')
      const wiseStatus = String(rows[0].wise_send_status ?? '')
      const knownMoneyStates = new Set([
        'approved',
        'processing',
        'funds_converted',
        'outgoing_payment_sent',
        'paid',
      ])
      if (knownMoneyStates.has(mercuryStatus) || knownMoneyStates.has(wiseStatus)) {
        return NextResponse.json({
          ok: false,
          reason: `payout is on a rail (mercury=${mercuryStatus || 'none'}, wise=${wiseStatus || 'none'}) — preserving its audit row`,
        }, { status: 409 })
      }

      const deleted = await sql.query(
        `DELETE FROM payout_requests
          WHERE id = $1
            AND status = $2
            AND ${MANUAL_REJECTION_SAFE_RAIL_SQL}
        RETURNING id`,
        [body.id, body.expectedStatus],
      )
      if (deleted.rows.length !== 1) {
        return NextResponse.json({
          ok: false,
          reason: `payout state or payment rail changed (mercury=${mercuryStatus || 'none'}, wise=${wiseStatus || 'none'}) — preserving its audit row`,
        }, { status: 409 })
      }
      return NextResponse.json({
        ok: true,
        target: 'payout',
        action: 'delete',
        deleted: 1,
        deletedRow: rows[0],
      })
    }

    return NextResponse.json({ error: `unknown target: ${body.target}` }, { status: 400 })
  } catch (error: any) {
    console.error('[admin/internal/cleanup]', error)
    return NextResponse.json({ error: error?.message || 'unknown' }, { status: 500 })
  }
}
