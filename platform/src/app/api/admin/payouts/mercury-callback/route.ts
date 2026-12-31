import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getPayoutRequestById,
  getUserById,
  getPayoutDispatchPaymentAmounts,
  recordPayoutEvent,
} from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'
import { sendPayoutProcessingEmail } from '@/lib/email'
import { recordPayoutTransition, claimStageEmail } from '@/lib/payoutEvents'
import { waitUntil } from '@vercel/functions'

export const dynamic = 'force-dynamic'

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

interface CallbackBody {
  payoutRequestId: string
  executionAttemptId?: string
  stage: 'filed' | 'rejected_by_admin' | 'failed'
  mercuryRequestId?: string
  mercurySendStatus?: 'pendingApproval' | 'approved' | 'rejected' | 'cancelled'
  mercuryRecipientId?: string
  error?: string
  discordRejectorId?: string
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
    if (!body?.payoutRequestId || !body?.stage) {
      return NextResponse.json({ error: 'payoutRequestId and stage required' }, { status: 400 })
    }

    if (body.stage === 'filed') {
      if (!body.mercuryRequestId || !body.executionAttemptId) {
        return NextResponse.json({ error: 'mercuryRequestId and executionAttemptId required for filed stage' }, { status: 400 })
      }
      const mercurySendStatus = body.mercurySendStatus ?? 'pendingApproval'
      const terminalFailure = mercurySendStatus === 'rejected' || mercurySendStatus === 'cancelled'
      const owned = await sql.query(
        `UPDATE payout_requests
           SET mercury_request_id      = $1,
               mercury_send_status     = $2,
               mercury_recipient_id    = COALESCE($3, mercury_recipient_id),
               mercury_send_terminal_at = CASE
                 WHEN $2 IN ('rejected', 'cancelled')
                   THEN COALESCE(mercury_send_terminal_at, NOW())
                 ELSE mercury_send_terminal_at
               END,
               mercury_send_failure_reason = CASE
                 WHEN $2 IN ('rejected', 'cancelled')
                   THEN COALESCE(mercury_send_failure_reason, $6)
                 ELSE NULL
               END
         WHERE id = $4
           AND mercury_execution_attempt_id = $5
           AND mercury_request_id = $1
           AND (
             mercury_send_terminal_at IS NULL
             OR (
               $2 IN ('rejected', 'cancelled')
               AND mercury_send_status = $2
             )
           )
         RETURNING id`,
        [
          body.mercuryRequestId,
          mercurySendStatus,
          body.mercuryRecipientId ?? null,
          body.payoutRequestId,
          body.executionAttemptId,
          `Mercury status: ${mercurySendStatus}`,
        ],
      )
      if (owned.rows.length === 0) {
        return NextResponse.json({ error: 'Stale or non-owning Mercury callback refused' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'admin_approved',
        surface: 'mercury_callback',
        data: {
          stage: 'filed',
          payoutRequestId: body.payoutRequestId,
          mercuryRequestId: body.mercuryRequestId,
          mercurySendStatus: body.mercurySendStatus,
        },
      })

      if (!terminalFailure) {
        waitUntil((async () => {
          try {
            const payout = await getPayoutRequestById(body.payoutRequestId)
            if (!payout) return
            if (await claimStageEmail(body.payoutRequestId, 'processing')) {
              await recordPayoutTransition(body.payoutRequestId, 'approved', payout.status, {
                actor: 'bot',
                actorKind: 'bot',
                stage: 'processing',
                message: 'Your payout was filed with our bank and is being sent.',
                dedupeKey: `${body.payoutRequestId}:stage:processing`,
              })
              const [user, paymentAmounts] = await Promise.all([
                getUserById(payout.userId).catch(() => null),
                getPayoutDispatchPaymentAmounts(payout.id),
              ])
              if (!paymentAmounts) {
                throw new Error(
                  'immutable dispatch payment terms unavailable for processing notice',
                )
              }
              if (user) {
                await sendPayoutProcessingEmail(
                  user.email,
                  user.name,
                  paymentAmounts,
                  payout.id,
                )
              }
            }
          } catch (e: any) {
            console.error('[mercury-callback] tracker emit failed (non-fatal):', e?.message)
          }
        })())
      }

    } else if (body.stage === 'failed') {
      if (!body.executionAttemptId) {
        return NextResponse.json({ error: 'executionAttemptId required for failed stage' }, { status: 400 })
      }
      const owned = await sql.query(
        `UPDATE payout_requests
           SET mercury_send_status      = 'failed',
               mercury_send_terminal_at = NOW(),
               mercury_send_failure_reason = $1
         WHERE id = $2
           AND mercury_execution_attempt_id = $3
           AND mercury_send_status = 'proposing_v2'
           AND mercury_request_id IS NULL
           AND mercury_transaction_id IS NULL
         RETURNING id`,
        [String(body.error ?? 'unknown').slice(0, 2000), body.payoutRequestId, body.executionAttemptId],
      )
      if (owned.rows.length === 0) {
        return NextResponse.json({ error: 'Stale, post-claim, or non-owning Mercury failure refused' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'mercury_callback',
        data: {
          payoutRequestId: body.payoutRequestId,
          error: body.error,
        },
      })

      void recordPayoutEvent({
        payoutRequestId: body.payoutRequestId,
        eventType: 'rail_failed',
        actor: 'bot',
        actorKind: 'bot',
        visibility: 'internal',
        message: `Mercury send failed: ${body.error ?? 'unknown'}`,
        payload: { rail: 'mercury', error: body.error ?? null },
      })
    } else {
      return NextResponse.json({ error: `Unknown stage: ${body.stage}` }, { status: 400 })
    }

    return NextResponse.json({ ok: true })
  } catch (error: any) {
    console.error('[mercury-callback] Error:', error)
    return NextResponse.json({ ok: false, error: error?.message ?? 'Failed' }, { status: 500 })
  }
}
