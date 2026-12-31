import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getPayoutRequestById,
  getPayoutDispatchPaymentAmounts,
  recordPayoutEvent,
} from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'
import { sendPayoutPaidEmail, sendPayoutProcessingEmail } from '@/lib/email'
import { syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'
import { recordPayoutTransition, claimStageEmail } from '@/lib/payoutEvents'
import { waitUntil } from '@vercel/functions'
import { ensureTradeseaPaidCycleAnchorReset } from '@/lib/tradesea-payout-cycle-reset'
import { ensureWealthchartsPaidRiskReset, initializeWealthchartsRequestRiskReset } from '@/lib/wealthcharts-payout-risk-reset'

export const dynamic = 'force-dynamic'

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

interface CallbackBody {
  payoutRequestId: string
  executionAttemptId?: string
  stage: 'transfer_created' | 'funded' | 'in_progress' | 'paid' | 'terminal_other' | 'failed'
  wiseTransferId?: string
  wiseRecipientId?: string
  wiseQuoteId?: string
  wiseSendStatus?:
    | 'proposing'
    | 'incoming_payment_waiting'
    | 'incoming_payment_initiated'
    | 'processing'
    | 'funds_converted'
    | 'outgoing_payment_sent'
    | 'bounced_back'
    | 'cancelled'
    | 'funds_refunded'
    | 'charged_back'
    | 'unknown'
    | 'failed'
  error?: string
}

const CONCLUSIVE_WISE_NON_PAID_STATUSES = new Set<NonNullable<CallbackBody['wiseSendStatus']>>([
  'cancelled',
  'funds_refunded',
  'charged_back',
])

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

    const callbackStage = body.stage === 'terminal_other'
      && !CONCLUSIVE_WISE_NON_PAID_STATUSES.has(body.wiseSendStatus ?? 'unknown')
      ? 'in_progress'
      : body.stage

    if (callbackStage === 'transfer_created') {
      if (!body.wiseTransferId || !body.executionAttemptId) {
        return NextResponse.json({ error: 'wiseTransferId and executionAttemptId required for transfer_created stage' }, { status: 400 })
      }
      const owned = await sql.query(
        `UPDATE payout_requests
           SET wise_transfer_id   = $1,
               wise_quote_id      = COALESCE($2, wise_quote_id),
               wise_recipient_id  = COALESCE($3, wise_recipient_id),
               wise_send_status   = $4,
               wise_send_failure_reason = NULL
         WHERE id = $5
           AND wise_execution_attempt_id = $6
           AND wise_transfer_id = $1
           AND wise_send_terminal_at IS NULL
         RETURNING id`,
        [
          body.wiseTransferId,
          body.wiseQuoteId ?? null,
          body.wiseRecipientId ?? null,
          body.wiseSendStatus ?? 'incoming_payment_waiting',
          body.payoutRequestId,
          body.executionAttemptId,
        ],
      )
      if (owned.rows.length === 0) {
        return NextResponse.json({ error: 'Stale or non-owning Wise transfer callback refused' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'admin_approved',
        surface: 'wise_callback',
        data: {
          stage: 'transfer_created',
          payoutRequestId: body.payoutRequestId,
          wiseTransferId: body.wiseTransferId,
          wiseSendStatus: body.wiseSendStatus,
        },
      })
    } else if (callbackStage === 'funded') {
      if (!body.wiseTransferId || !body.executionAttemptId) {
        return NextResponse.json({ error: 'wiseTransferId and executionAttemptId required for funded stage' }, { status: 400 })
      }
      const owned = await sql.query(
        `UPDATE payout_requests
           SET wise_send_status = $1,
               wise_send_failure_reason = NULL
         WHERE id = $2
           AND wise_execution_attempt_id = $3
           AND wise_transfer_id = $4
           AND wise_send_status IN ('incoming_payment_waiting', 'processing')
           AND wise_send_terminal_at IS NULL
         RETURNING id`,
        [body.wiseSendStatus ?? 'processing', body.payoutRequestId, body.executionAttemptId, body.wiseTransferId],
      )
      if (owned.rows.length === 0) {
        return NextResponse.json({ error: 'Stale or non-owning Wise funded callback refused' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'admin_approved',
        surface: 'wise_callback',
        data: { stage: 'funded', payoutRequestId: body.payoutRequestId },
      })

      waitUntil((async () => {
        try {
          const payout = await getPayoutRequestById(body.payoutRequestId)
          if (!payout) return
          if (await claimStageEmail(body.payoutRequestId, 'processing')) {
            await recordPayoutTransition(body.payoutRequestId, 'approved', payout.status, {
              actor: 'bot',
              actorKind: 'bot',
              stage: 'processing',
              message: 'Your international transfer was funded and is being sent.',
              dedupeKey: `${body.payoutRequestId}:stage:processing`,
            })
            const { getUserById } = await import('@/lib/db')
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
          console.error('[wise-callback] processing emit failed (non-fatal):', e?.message)
        }
      })())
    } else if (callbackStage === 'in_progress') {
      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for in_progress stage' }, { status: 400 })
      }

      const owned = await sql.query(
        `UPDATE payout_requests
           SET wise_send_status = COALESCE($1, wise_send_status),

               wise_send_terminal_at = CASE
                 WHEN wise_send_status IN ('bounced_back', 'failed') OR $1 = 'bounced_back' THEN NULL
                 ELSE wise_send_terminal_at
               END,
               wise_send_failure_reason = CASE
                 WHEN wise_send_status IN ('bounced_back', 'failed') OR $1 = 'bounced_back' THEN NULL
                 ELSE wise_send_failure_reason
               END
         WHERE id = $2
           AND wise_transfer_id = $3
           AND (
             wise_execution_attempt_id = $4
             OR (wise_execution_attempt_id IS NULL AND $4::varchar IS NULL)
           )
           AND (
             wise_send_terminal_at IS NULL
             OR wise_send_status IN ('bounced_back', 'failed')
           )
         RETURNING id`,
        [body.wiseSendStatus ?? null, body.payoutRequestId, body.wiseTransferId, body.executionAttemptId ?? null],
      )
      if (owned.rows.length === 0) {
        return NextResponse.json({ error: 'Stale or non-owning Wise poll callback refused' }, { status: 409 })
      }
    } else if (callbackStage === 'paid') {
      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for paid stage' }, { status: 400 })
      }

      const settled = await sql.query<{
        previous_status: string
        ai_eval_reason_code: string | null
        user_id: string
        amount: number | string
        account_id: string | null
        paid_guard_passed: boolean
      }>(
        `WITH owned AS (
           SELECT payout.id,
                  payout.status,
                  payout.ai_eval_reason_code,
                  payout.user_id,
                  payout.amount,
                  payout.account_id,
                  COALESCE((
                    payout.payment_method = 'wise'
                    AND payout.mercury_recipient_id IS NULL
                    AND payout.mercury_transaction_id IS NULL
                    AND payout.mercury_status IS NULL
                    AND payout.mercury_request_id IS NULL
                    AND payout.mercury_execution_attempt_id IS NULL
                    AND payout.mercury_send_status IS NULL
                    AND payout.mercury_send_proposed_at IS NULL
                    AND payout.mercury_last_polled_at IS NULL
                    AND payout.mercury_send_terminal_at IS NULL
                    AND payout.mercury_send_failure_reason IS NULL
                    AND payout_owner.email_verified IS TRUE
                    AND jsonb_typeof(payout.payment_details) = 'object'
                    AND jsonb_typeof(payout.payment_details->'email') = 'string'
                    AND NULLIF(BTRIM(payout.payment_details->>'email'), '') IS NOT NULL
                    AND LOWER(BTRIM(payout.payment_details->>'email'))
                          = LOWER(BTRIM(payout_owner.email))
                  ), FALSE) AS paid_guard_passed
             FROM payout_requests AS payout
             JOIN users AS payout_owner
               ON payout_owner.id = payout.user_id
            WHERE payout.id = $1
              AND payout.wise_transfer_id = $2
              AND (
                payout.wise_execution_attempt_id = $3
                OR (payout.wise_execution_attempt_id IS NULL AND $3::varchar IS NULL)
              )
            FOR UPDATE OF payout, payout_owner
         )
         UPDATE payout_requests AS pr
            SET wise_send_status = 'outgoing_payment_sent',
                wise_send_terminal_at = COALESCE(pr.wise_send_terminal_at, NOW()),

                status = CASE
                  WHEN owned.paid_guard_passed THEN 'paid'
                  ELSE pr.status
                END,
                paid_at = CASE
                  WHEN owned.paid_guard_passed THEN COALESCE(pr.paid_at, NOW())
                  ELSE pr.paid_at
                END,
                tradesea_cycle_reset_status = CASE
                  WHEN owned.paid_guard_passed
                   AND pr.tradesea_cycle_reset_status IS NULL
                   AND owned.status <> 'paid'
                   AND EXISTS (
                     SELECT 1
                       FROM accounts AS paid_account
                      WHERE paid_account.id = pr.account_id
                        AND LOWER(COALESCE(paid_account.provider, '')) = 'tradesea'
                        AND paid_account.external_account_id IS NOT NULL
                   )
                  THEN 'pending'
                  ELSE pr.tradesea_cycle_reset_status
                END,
                updated_at = NOW()
           FROM owned
          WHERE pr.id = owned.id
          RETURNING owned.status AS previous_status,
                    owned.ai_eval_reason_code,
                    owned.user_id, owned.amount, owned.account_id,
                    owned.paid_guard_passed`,
        [body.payoutRequestId, body.wiseTransferId, body.executionAttemptId ?? null],
      )
      const paidRow = settled.rows[0]
      if (!paidRow) {
        return NextResponse.json({ error: 'Stale or non-owning Wise paid callback refused' }, { status: 409 })
      }
      if (!paidRow.paid_guard_passed) {
        return NextResponse.json({
          code: 'wise_paid_projection_guard_refused',
          error: 'Wise provider status recorded, but the payout paid transition was refused because its rail or raw recipient ownership is not authoritative.',
        }, { status: 409 })
      }

      waitUntil(ensureTradeseaPaidCycleAnchorReset(body.payoutRequestId).catch((err: any) => {
        console.error('[wise-callback] Tradesea cycle reset failed:', err?.message)
      }))
      waitUntil(initializeWealthchartsRequestRiskReset(body.payoutRequestId)
        .then(() => ensureWealthchartsPaidRiskReset(body.payoutRequestId)).catch((err: any) => {
        console.error('[wise-callback] WC risk reset failed:', err?.message)
      }))
      let typedFraud = paidRow.ai_eval_reason_code === 'fraud_confirmed'
      const newlyPaid = paidRow.previous_status !== 'paid'
      const paidNoticeClaimed = newlyPaid && !typedFraud
        ? await claimStageEmail(body.payoutRequestId, 'paid')
        : false
      if (newlyPaid && paidNoticeClaimed) {

        void recordPayoutTransition(body.payoutRequestId, 'approved', 'paid', {
          actor: 'bot',
          actorKind: 'bot',
        })

        try {
          const fresh = await getPayoutRequestById(body.payoutRequestId)
          if (fresh) {
            const { getUserById } = await import('@/lib/db')
            const user = await getUserById(fresh.userId)
            if (user) {
              const paymentAmounts =
                await getPayoutDispatchPaymentAmounts(fresh.id)
              if (!paymentAmounts) {
                throw new Error(
                  'immutable dispatch payment terms unavailable for paid notice',
                )
              }
              await sendPayoutPaidEmail(
                user.email,
                user.name,
                paymentAmounts,
              )
            }
          }
        } catch (err) {
          console.error("[wise-callback] paid email failed [wise-callback/route.ts:344]")
        }
      }
      if (newlyPaid && !typedFraud && !paidNoticeClaimed) {
        const latest = await getPayoutRequestById(body.payoutRequestId).catch(() => null)
        typedFraud = latest?.aiEvalReasonCode === 'fraud_confirmed'
      }
      if (newlyPaid && !typedFraud) {
        try {
          const fresh = await getPayoutRequestById(body.payoutRequestId)
          if (fresh) {
            const { getUserById } = await import('@/lib/db')
            const { issuePayoutCertForPaidPayout } = await import('@/lib/issue-payout-cert')
            const user = await getUserById(fresh.userId)
            if (user) await issuePayoutCertForPaidPayout({ payout: fresh, user })
            if (isDiscordConfigured()) {
              const roleResult = await syncDiscordRoleForUser(fresh.userId)
              if (!roleResult.success) throw new Error(roleResult.error || 'Discord role sync was not accepted')
            }
          }
        } catch (artifactErr: any) {
          console.error('[wise-callback] paid artifact reconciliation failed:', artifactErr?.message)
        }
      }
      if (typedFraud) {
        waitUntil((async () => {
          try {
            const fresh = await getPayoutRequestById(body.payoutRequestId)
            if (!fresh) return
            const { escalateConfirmedFraudRailConflict } = await import('@/lib/payout-ai-pipeline')
            await escalateConfirmedFraudRailConflict({
              payout: fresh,
              internalReason: 'Wise reported outgoing_payment_sent for a payout carrying a confirmed-fraud evaluator result.',
            })
          } catch (err: any) {
            console.error('[wise-callback] paid confirmed-fraud escalation failed:', err?.message)
          }
        })())
      }
      await logClaudeEvent({
        type: typedFraud ? 'escalation_alert_dispatched' : 'admin_approved',
        surface: 'wise_callback',
        data: { stage: 'paid', payoutRequestId: body.payoutRequestId, typedFraud, newlyPaid },
      })
    } else if (callbackStage === 'terminal_other') {
      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for terminal_other stage' }, { status: 400 })
      }

      const owned = await sql.query(
        `UPDATE payout_requests
           SET wise_send_status      = COALESCE($1, wise_send_status),
               wise_send_terminal_at = NOW(),
               wise_send_failure_reason = $2
         WHERE id = $3
           AND wise_transfer_id = $4
           AND (
             wise_execution_attempt_id = $5
             OR (wise_execution_attempt_id IS NULL AND $5::varchar IS NULL)
           )
         RETURNING id`,
        [
          body.wiseSendStatus ?? null,
          body.error ?? `Wise terminal: ${body.wiseSendStatus ?? 'unknown'}`,
          body.payoutRequestId,
          body.wiseTransferId,
          body.executionAttemptId ?? null,
        ],
      )
      if (owned.rows.length === 0) {
        return NextResponse.json({ error: 'Stale or non-owning Wise terminal callback refused' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'wise_callback',
        data: {
          stage: 'terminal_other',
          payoutRequestId: body.payoutRequestId,
          wiseSendStatus: body.wiseSendStatus,
          error: body.error,
        },
      })

      void recordPayoutEvent({
        payoutRequestId: body.payoutRequestId,
        eventType: 'rail_failed',
        actor: 'bot',
        actorKind: 'bot',
        visibility: 'internal',
        message: `Wise transfer terminal (${body.wiseSendStatus ?? 'unknown'}): ${body.error ?? 'no detail'}`,
        payload: { rail: 'wise', wiseSendStatus: body.wiseSendStatus ?? null, error: body.error ?? null },
      })
    } else if (callbackStage === 'failed') {
      if (!body.executionAttemptId) {
        return NextResponse.json({ error: 'executionAttemptId required for failed stage' }, { status: 400 })
      }
      const owned = await sql.query(
        `UPDATE payout_requests
           SET wise_send_status      = 'failed',
               wise_send_terminal_at = NOW(),
               wise_send_failure_reason = $1
         WHERE id = $2
           AND wise_execution_attempt_id = $3
           AND wise_send_status = 'proposing_v2'
           AND wise_transfer_id IS NULL
         RETURNING id`,
        [String(body.error ?? 'unknown').slice(0, 2000), body.payoutRequestId, body.executionAttemptId],
      )
      if (owned.rows.length === 0) {
        return NextResponse.json({ error: 'Stale, post-claim, or non-owning Wise failure refused' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'wise_callback',
        data: {
          stage: 'failed',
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
        message: `Wise send failed: ${body.error ?? 'unknown'}`,
        payload: { rail: 'wise', error: body.error ?? null },
      })
    } else {
      return NextResponse.json({ error: `Unknown stage: ${body.stage}` }, { status: 400 })
    }

    return NextResponse.json({ ok: true })
  } catch (error: any) {
    console.error('[wise-callback] Error:', error)
    return NextResponse.json({ ok: false, error: error?.message ?? 'Failed' }, { status: 500 })
  }
}
