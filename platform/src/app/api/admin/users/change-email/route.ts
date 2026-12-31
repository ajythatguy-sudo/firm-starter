import { NextRequest, NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { verifyToken } from '@/lib/auth'
import { ensureSchemaStrict, getUserById } from '@/lib/db'
import {
  readBoundedUtf8RequestBody,
  rejectUnsafePublicJsonRequest,
} from '@/lib/public-json-request'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import {
  normalizePayoutEmail,
  parsePayoutPaymentDetailsRecord,
  wisePayoutOwnerEmailLockKey,
} from '@/lib/payout-wise-email-ownership'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_CHANGE_EMAIL_BODY_BYTES = 4_096

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const unsafeRequest = rejectUnsafePublicJsonRequest(request)
    if (unsafeRequest) {
      return NextResponse.json(
        {
          error: unsafeRequest.reason === 'json_required'
            ? 'Content-Type must be application/json'
            : 'Cross-origin request refused',
        },
        { status: unsafeRequest.status },
      )
    }

    const limited = await rateLimit(
      request,
      RateLimitPresets.AUTH_STRICT,
      admin.id,
    )
    if (limited) return limited

    const boundedBody = await readBoundedUtf8RequestBody(
      request,
      MAX_CHANGE_EMAIL_BODY_BYTES,
    )
    if (!boundedBody.ok) {
      return NextResponse.json(
        { error: boundedBody.reason === 'too_large' ? 'Request body is too large' : 'Invalid request body' },
        { status: boundedBody.status },
      )
    }
    let body: Record<string, unknown>
    try {
      const parsed = JSON.parse(boundedBody.text)
      body = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {}
    } catch {
      body = {}
    }
    const { userId, newEmail } = body
    if (!userId || !newEmail) {
      return NextResponse.json({ error: 'userId and newEmail are required' }, { status: 400 })
    }
    const normalizedUserId = String(userId).trim()
    const email = String(newEmail).trim().toLowerCase()
    if (!normalizedUserId || !EMAIL_RE.test(email) || email.length > 254) {
      return NextResponse.json({ error: 'Invalid email format' }, { status: 400 })
    }

    await ensureSchemaStrict()
    const client = await sql.connect()
    let transactionOpen = false
    let discardClient = false
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      transactionOpen = true
      await client.query(`SET LOCAL lock_timeout = '10s'`)
      await client.query(
        `SELECT pg_catalog.pg_advisory_xact_lock(
           pg_catalog.hashtextextended($1::text, 0)
         )`,
        [wisePayoutOwnerEmailLockKey(normalizedUserId)],
      )
      const targetResult = await client.query(
        `SELECT id, email
           FROM users
          WHERE id = $1
          FOR UPDATE`,
        [normalizedUserId],
      )
      const target = targetResult.rows[0]
      if (!target) {
        await client.query('ROLLBACK')
        transactionOpen = false
        return NextResponse.json({ error: 'User not found' }, { status: 404 })
      }
      const oldEmail = String(target.email ?? '')
      if (oldEmail.trim().toLowerCase() === email) {
        await client.query('ROLLBACK')
        transactionOpen = false
        return NextResponse.json({ error: 'That is already this account’s email' }, { status: 400 })
      }

      const duplicateCandidates = await client.query(
        `SELECT id, email
           FROM users
          WHERE id <> $2
            AND pg_catalog.strpos(
                  LOWER(COALESCE(email, '')),
                  $1
                ) > 0`,
        [email, normalizedUserId],
      )
      if (duplicateCandidates.rows.some(
        candidate => normalizePayoutEmail(candidate.email) === email,
      )) {
        await client.query('ROLLBACK')
        transactionOpen = false
        return NextResponse.json(
          { error: 'That email already belongs to another account. Resolve the duplicate before changing.' },
          { status: 409 },
        )
      }

      const payoutLock = await client.query(
        `SELECT EXISTS (
           SELECT 1
             FROM payout_requests AS payout
            WHERE payout.user_id = $1
              AND LOWER(BTRIM(COALESCE(payout.payment_method, ''))) = 'wise'
         ) AS blocked`,
        [normalizedUserId],
      )
      if (payoutLock.rows[0]?.blocked === true) {
        await client.query('ROLLBACK')
        transactionOpen = false
        return NextResponse.json({
          error: 'Email cannot be changed after a Wise payout has bound this account identity. Use the dedicated payout identity-review workflow.',
          gate: 'wise_payout_email_change_blocked',
        }, { status: 409 })
      }

      const destinationCandidates = await client.query(
        `SELECT payout.id, payout.user_id, payout.payment_details
           FROM payout_requests AS payout
         WHERE payout.user_id <> $1
            AND LOWER(BTRIM(COALESCE(payout.payment_method, ''))) = 'wise'

            AND pg_catalog.strpos(
                  LOWER(payout.payment_details::text),
                  $2
                ) > 0`,
        [normalizedUserId, email],
      )
      const historicalDestinationCollision = destinationCandidates.rows.some(
        (candidate) => {
          const parsed = parsePayoutPaymentDetailsRecord(
            candidate.payment_details,
          )
          const candidateEmail = normalizePayoutEmail(parsed?.email)

          return candidateEmail == null || candidateEmail === email
        },
      )
      if (historicalDestinationCollision) {
        await client.query('ROLLBACK')
        transactionOpen = false
        return NextResponse.json({
          error: 'That email is already bound to another user\'s Wise payout history.',
          gate: 'shared_payout_destination',
        }, { status: 409 })
      }

      const changed = await client.query(
        `UPDATE users
            SET email = $1,
                email_verified = FALSE,
                updated_at = NOW()
          WHERE id = $2
          RETURNING id`,
        [email, normalizedUserId],
      )
      if (changed.rowCount !== 1) throw new Error('Email update lost its identity lock')

      await client.query(
        `DELETE FROM email_verification_codes
          WHERE user_id = $1`,
        [normalizedUserId],
      )
      await client.query(
        `DELETE FROM auth_tokens
          WHERE user_id = $1
            AND used_at IS NULL`,
        [normalizedUserId],
      )
      await client.query(
        `DELETE FROM password_reset_tokens
          WHERE LOWER(BTRIM(COALESCE(email, ''))) = $1`,
        [normalizePayoutEmail(oldEmail) ?? ''],
      )

      await client.query(
        `INSERT INTO support_audit_log
           (id, actor_user_id, actor_email, actor_role, action,
            target_user_id, target_email, result, detail, created_at)
         VALUES ($1, $2, $3, 'admin', 'admin.user_email_change',
                 $4, $5, 'success', $6, NOW())`,
        [
          `sa_${crypto.randomUUID()}`,
          admin.id,
          admin.email ?? null,
          normalizedUserId,
          email,
          `Login email changed from ${oldEmail} to ${email}; mailbox verification reset.`,
        ],
      )

      await client.query('COMMIT')
      transactionOpen = false
      console.log("[Admin ChangeEmail] [change-email/route.ts:229]")
      return NextResponse.json({ success: true, message: `Email changed: ${oldEmail} → ${email}` })
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK')
        } catch {
          discardClient = true
        }
      }
      if ((error as any)?.code === '23505') {
        return NextResponse.json(
          { error: 'That email already belongs to another account. Resolve the duplicate before changing.' },
          { status: 409 },
        )
      }
      throw error
    } finally {
      client.release(discardClient)
    }
  } catch (error: any) {
    console.error("[Admin ChangeEmail] error [change-email/route.ts:250]")
    return NextResponse.json({ error: 'Failed to change email' }, { status: 500 })
  }
}
