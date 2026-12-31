import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import { assertPayoutMoneyAuthoritySchemaReady } from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

interface CallbackBody {
  affiliatePayoutId: string
  stage: 'filed' | 'failed'
  mercuryRequestId?: string
  mercurySendStatus?: 'pendingApproval' | 'approved' | 'rejected' | 'cancelled'
  mercuryRecipientId?: string
  error?: string
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') ?? ''
    if (!DISCORD_BOT_INTERNAL_SECRET) {
      return NextResponse.json({ error: 'Internal secret not configured' }, { status: 503 })
    }
    const expected = `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`
    const a = Buffer.from(authHeader)
    const b = Buffer.from(expected)
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    await assertPayoutMoneyAuthoritySchemaReady()

    const body: CallbackBody = await request.json()
    if (!body?.affiliatePayoutId || !body?.stage) {
      return NextResponse.json({ error: 'affiliatePayoutId and stage required' }, { status: 400 })
    }

    if (body.stage === 'filed') {
      if (!body.mercuryRequestId) {
        return NextResponse.json({ error: 'mercuryRequestId required for filed stage' }, { status: 400 })
      }
      const allowedFiledStatuses = new Set([
        'pendingApproval',
        'approved',
        'rejected',
        'cancelled',
      ])
      if (body.mercurySendStatus && !allowedFiledStatuses.has(body.mercurySendStatus)) {
        return NextResponse.json({ error: 'Unsupported Mercury filed status' }, { status: 400 })
      }
      const terminalNotSent = body.mercurySendStatus === 'rejected'
        || body.mercurySendStatus === 'cancelled'
      if (terminalNotSent) {
        const client = await sql.connect()
        let transactionOpen = false
        try {
          await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
          transactionOpen = true
          const rawTerminalStatus = body.mercurySendStatus === 'rejected'
            ? 'failed'
            : 'cancelled'
          const filed = await client.query(
            `UPDATE affiliate_payouts AS payout
                SET mercury_request_id   = $1,
                    mercury_send_status  = $2,
                    mercury_recipient_id = COALESCE($3, mercury_recipient_id),
                    mercury_send_terminal_at = COALESCE(
                      mercury_send_terminal_at,
                      NOW()
                    ),
                    held_reason = $4
              WHERE payout.id = $5
                AND payout.payout_kind = 'cash'
                AND LOWER(BTRIM(payout.payout_method)) IN (
                  'ach', 'mercury', 'international_wire'
                )
                AND payout.status IN ('approved', 'processing', 'rejected')
                AND (
                  payout.mercury_request_id IS NULL
                  OR LOWER(BTRIM(payout.mercury_request_id)) =
                       LOWER(BTRIM($1))
                )
                AND (
                  payout.mercury_send_status IS NULL
                  OR payout.mercury_send_status IN (
                    'proposing', 'pendingApproval', 'rejected', 'cancelled'
                  )
                )
                AND EXISTS (
                  SELECT 1
                    FROM affiliate_mercury_send_audit AS audit
                   WHERE audit.affiliate_payout_id = payout.id
                     AND audit.response_status IN (200, 409)
                     AND audit.endpoint LIKE 'POST /account/%/transactions'
                     AND LOWER(BTRIM(audit.mercury_request_id)) =
                           LOWER(BTRIM($1))
                     AND LOWER(BTRIM(COALESCE(
                           audit.response_body->>'status', ''
                         ))) = $6
                )
              RETURNING payout.id`,
            [
              body.mercuryRequestId,
              body.mercurySendStatus,
              body.mercuryRecipientId ?? null,
              `Mercury terminal not sent: ${body.mercurySendStatus}`,
              body.affiliatePayoutId,
              rawTerminalStatus,
            ],
          )
          if (filed.rowCount !== 1) {
            await client.query('ROLLBACK')
            transactionOpen = false
            return NextResponse.json(
              { error: 'Affiliate Mercury terminal callback lacked exact raw provider evidence.' },
              { status: 409 },
            )
          }
          const released = await client.query(
            `UPDATE affiliate_payouts
                SET status = 'rejected'
              WHERE id = $1
                AND status IN ('approved', 'processing', 'rejected')
                AND LOWER(BTRIM(mercury_request_id)) = LOWER(BTRIM($2))
                AND mercury_send_status = $3
                AND mercury_send_terminal_at IS NOT NULL
              RETURNING id`,
            [
              body.affiliatePayoutId,
              body.mercuryRequestId,
              body.mercurySendStatus,
            ],
          )
          if (released.rowCount !== 1) {
            throw new Error('affiliate Mercury terminal release lost its exact state fence')
          }
          await client.query('COMMIT')
          transactionOpen = false
        } catch (error) {
          if (transactionOpen) await client.query('ROLLBACK').catch(() => {})
          throw error
        } finally {
          client.release()
        }
      } else {
        const filed = await sql.query(
          `UPDATE affiliate_payouts
            SET mercury_request_id   = $1,
                mercury_send_status  = $2,
                mercury_recipient_id = COALESCE($3, mercury_recipient_id)
          WHERE id = $4
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) IN (
              'ach', 'mercury', 'international_wire'
            )
            AND status IN ('approved', 'processing')
            AND (
              mercury_request_id IS NULL
              OR LOWER(BTRIM(mercury_request_id)) = LOWER(BTRIM($1))
            )
            AND (
              mercury_send_status IS NULL
              OR mercury_send_status IN (
                'proposing', 'pendingApproval', 'approved'
              )
            )
          RETURNING id`,
          [
            body.mercuryRequestId,
            body.mercurySendStatus ?? 'pendingApproval',
            body.mercuryRecipientId ?? null,
            body.affiliatePayoutId,
          ],
        )
        if (filed.rowCount !== 1) {
          return NextResponse.json(
            { error: 'Affiliate Mercury callback did not match the immutable payout rail/reference state.' },
            { status: 409 },
          )
        }
      }
      await logClaudeEvent({
        type: 'admin_approved',
        surface: 'affiliate_mercury_callback',
        data: {
          stage: 'filed',
          affiliatePayoutId: body.affiliatePayoutId,
          mercuryRequestId: body.mercuryRequestId,
          mercurySendStatus: body.mercurySendStatus,
        },
      }).catch(() => {})
    } else if (body.stage === 'failed') {
      const failed = await sql.query(
        `UPDATE affiliate_payouts
            SET mercury_send_status = 'failed',
                held_reason = $1
          WHERE id = $2
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) IN (
              'ach', 'mercury', 'international_wire'
            )
            AND status IN ('approved', 'processing')
            AND mercury_request_id IS NULL
            AND mercury_send_status = 'proposing'
          RETURNING id`,
        [`Mercury send failed: ${body.error ?? 'unknown'}`, body.affiliatePayoutId],
      )
      if (failed.rowCount !== 1) {
        return NextResponse.json(
          { error: 'Stale or post-provider Mercury failure callback refused.' },
          { status: 409 },
        )
      }
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'affiliate_mercury_callback',
        data: { affiliatePayoutId: body.affiliatePayoutId, error: body.error },
      }).catch(() => {})
    } else {
      return NextResponse.json({ error: `Unknown stage: ${body.stage}` }, { status: 400 })
    }

    return NextResponse.json({ ok: true })
  } catch (error: any) {
    console.error('[affiliate-mercury-callback] internal failure', {
      errorType: error?.name ?? 'Error',
    })
    return NextResponse.json({ ok: false, error: 'Internal callback failure' }, { status: 500 })
  }
}
