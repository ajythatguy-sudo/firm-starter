import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import crypto from 'crypto'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getUserById,
  recordAffiliateProviderPayment,
} from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'
import { sendAffiliateAutoPayoutSentEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET

interface CallbackBody {
  affiliatePayoutId: string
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

  executionAttemptId?: string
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
    if (!body?.affiliatePayoutId || !body?.stage) {
      return NextResponse.json({ error: 'affiliatePayoutId and stage required' }, { status: 400 })
    }

    const callbackStage = body.stage === 'terminal_other'
      && !CONCLUSIVE_WISE_NON_PAID_STATUSES.has(body.wiseSendStatus ?? 'unknown')
      ? 'in_progress'
      : body.stage

    if (callbackStage === 'transfer_created') {
      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for transfer_created stage' }, { status: 400 })
      }
      if (body.executionAttemptId !== body.affiliatePayoutId) {
        return NextResponse.json(
          { error: 'transfer_created requires the exact affiliate execution attempt binding' },
          { status: 409 },
        )
      }
      const bound = await sql.query(
        `UPDATE affiliate_payouts
            SET wise_transfer_id   = $1,
                wise_quote_id      = COALESCE($2, wise_quote_id),
                wise_recipient_id  = COALESCE($3, wise_recipient_id),
                wise_send_status   = $4,
                wise_send_failure_reason = NULL
          WHERE id = $5
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) = 'wise'
            AND status IN ('approved', 'processing')
            AND (
              wise_transfer_id IS NULL
              OR LOWER(BTRIM(wise_transfer_id)) = LOWER(BTRIM($1))
            )
            AND (
              wise_send_status IS NULL
              OR wise_send_status IN (
                'proposing', 'incoming_payment_waiting'
              )
            )
          RETURNING id`,
        [
          body.wiseTransferId,
          body.wiseQuoteId ?? null,
          body.wiseRecipientId ?? null,
          body.wiseSendStatus ?? 'incoming_payment_waiting',
          body.affiliatePayoutId,
        ],
      )
      if (bound.rowCount !== 1) {
        return NextResponse.json(
          { error: 'Affiliate Wise transfer callback did not match the immutable payout rail/reference state.' },
          { status: 409 },
        )
      }
      await logClaudeEvent({
        type: 'admin_approved',
        surface: 'affiliate_wise_callback',
        data: {
          stage: 'transfer_created',
          affiliatePayoutId: body.affiliatePayoutId,
          wiseTransferId: body.wiseTransferId,
          wiseSendStatus: body.wiseSendStatus,
        },
      }).catch(() => {})
    } else if (callbackStage === 'funded') {
      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for funded stage' }, { status: 400 })
      }
      const bound = await sql.query(
        `UPDATE affiliate_payouts
            SET wise_send_status = $1,
                wise_send_failure_reason = NULL
          WHERE id = $2
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) = 'wise'
            AND status IN ('approved', 'processing')
            AND LOWER(BTRIM(wise_transfer_id)) = LOWER(BTRIM($3))
            AND wise_send_status IN (
              'incoming_payment_waiting', 'incoming_payment_initiated',
              'processing'
            )
          RETURNING id`,
        [body.wiseSendStatus ?? 'processing', body.affiliatePayoutId, body.wiseTransferId],
      )
      if (bound.rowCount !== 1) {
        return NextResponse.json({ error: 'Affiliate Wise funded callback reference/state mismatch.' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'admin_approved',
        surface: 'affiliate_wise_callback',
        data: { stage: 'funded', affiliatePayoutId: body.affiliatePayoutId },
      }).catch(() => {})
    } else if (callbackStage === 'in_progress') {
      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for in_progress stage' }, { status: 400 })
      }
      const bound = await sql.query(
        `UPDATE affiliate_payouts
            SET wise_send_status = COALESCE($1, wise_send_status),
                wise_send_terminal_at = CASE
                  WHEN wise_send_status IN ('bounced_back', 'failed') OR $1 = 'bounced_back' THEN NULL
                  ELSE wise_send_terminal_at
                END,
                wise_send_failure_reason = CASE
                  WHEN wise_send_status IN ('bounced_back', 'failed') OR $1 = 'bounced_back' THEN NULL
                  ELSE wise_send_failure_reason
                END,
                held_reason = CASE
                  WHEN wise_send_status IN ('bounced_back', 'failed') OR $1 = 'bounced_back' THEN NULL
                  ELSE held_reason
                END
          WHERE id = $2
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) = 'wise'
            AND status IN ('approved', 'processing')
            AND LOWER(BTRIM(wise_transfer_id)) = LOWER(BTRIM($3))
            AND (
              wise_send_terminal_at IS NULL
              OR wise_send_status IN ('bounced_back', 'failed')
            )
          RETURNING id`,
        [body.wiseSendStatus ?? null, body.affiliatePayoutId, body.wiseTransferId],
      )
      if (bound.rowCount !== 1) {
        return NextResponse.json({ error: 'Affiliate Wise progress callback reference/state mismatch.' }, { status: 409 })
      }
    } else if (callbackStage === 'paid') {

      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for paid stage' }, { status: 400 })
      }
      const terminal = await sql.query<{ wise_send_terminal_at: Date | string }>(
        `UPDATE affiliate_payouts
            SET wise_send_status      = 'outgoing_payment_sent',
                wise_send_terminal_at = COALESCE(wise_send_terminal_at, NOW())
          WHERE id = $1
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) = 'wise'
            AND status IN ('approved', 'processing', 'rejected')
            AND LOWER(BTRIM(wise_transfer_id)) = LOWER(BTRIM($2))
            AND wise_send_status IN (
              'incoming_payment_waiting', 'incoming_payment_initiated',
              'processing', 'funds_converted', 'bounced_back',
              'outgoing_payment_sent'
            )
          RETURNING wise_send_terminal_at`,
        [body.affiliatePayoutId, body.wiseTransferId],
      )
      if (terminal.rowCount !== 1) {
        return NextResponse.json({ error: 'Affiliate Wise paid callback reference/state mismatch.' }, { status: 409 })
      }
      const terminalAt = new Date(terminal.rows[0].wise_send_terminal_at).toISOString()
      const paid = await recordAffiliateProviderPayment({
        payoutId: body.affiliatePayoutId,
        paymentRail: 'wise',
        providerReference: body.wiseTransferId,
        sentAt: terminalAt,
        evidenceSource: 'wise_callback',
      })
      if (paid) {
        const row = {
          affiliate_user_id: paid.affiliateUserId,
          amount: paid.amount,
          payout_method: paid.payoutMethod,
        }
        console.log(`[affiliate-wise-callback] ${body.affiliatePayoutId} receipt, paid transition, and commission settlement committed atomically`)
        try {
          const user = await getUserById(row.affiliate_user_id)
          if (user) {
            await sendAffiliateAutoPayoutSentEmail(user.email, user.name, Number(row.amount) / 100, row.payout_method || 'wise')
          }
        } catch (err: any) {
          console.error("[affiliate-wise-callback] sent-email failed [wise-callback/route.ts:236]")
        }
      }
      await logClaudeEvent({
        type: 'admin_approved',
        surface: 'affiliate_wise_callback',
        data: { stage: 'paid', affiliatePayoutId: body.affiliatePayoutId },
      }).catch(() => {})
    } else if (callbackStage === 'terminal_other') {
      if (!body.wiseTransferId) {
        return NextResponse.json({ error: 'wiseTransferId required for terminal_other stage' }, { status: 400 })
      }

      const bound = await sql.query(
        `UPDATE affiliate_payouts
            SET wise_send_status      = COALESCE($1, wise_send_status),
                wise_send_terminal_at = NOW(),
                wise_send_failure_reason = $2,
                held_reason = $2
          WHERE id = $3
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) = 'wise'
            AND status IN ('approved', 'processing', 'rejected')
            AND LOWER(BTRIM(wise_transfer_id)) = LOWER(BTRIM($4))
          RETURNING id`,
        [
          body.wiseSendStatus ?? null,
          body.error ?? `Wise terminal: ${body.wiseSendStatus ?? 'unknown'}`,
          body.affiliatePayoutId,
          body.wiseTransferId,
        ],
      )
      if (bound.rowCount !== 1) {
        return NextResponse.json({ error: 'Affiliate Wise terminal callback reference/state mismatch.' }, { status: 409 })
      }
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'affiliate_wise_callback',
        data: {
          stage: 'terminal_other',
          affiliatePayoutId: body.affiliatePayoutId,
          wiseSendStatus: body.wiseSendStatus,
          error: body.error,
        },
      }).catch(() => {})
    } else if (callbackStage === 'failed') {
      const failed = await sql.query(
        `UPDATE affiliate_payouts
            SET wise_send_status      = 'failed',
                wise_send_terminal_at = NOW(),
                wise_send_failure_reason = $1,
                held_reason = $1
          WHERE id = $2
            AND payout_kind = 'cash'
            AND LOWER(BTRIM(payout_method)) = 'wise'
            AND status IN ('approved', 'processing')
            AND wise_transfer_id IS NULL
            AND wise_send_status = 'proposing'
          RETURNING id`,
        [`Wise send failed: ${body.error ?? 'unknown'}`, body.affiliatePayoutId],
      )
      if (failed.rowCount !== 1) {
        return NextResponse.json(
          { error: 'Stale or post-provider Wise failure callback refused.' },
          { status: 409 },
        )
      }
      await logClaudeEvent({
        type: 'cap_blocked',
        surface: 'affiliate_wise_callback',
        data: {
          stage: 'failed',
          affiliatePayoutId: body.affiliatePayoutId,
          error: body.error,
        },
      }).catch(() => {})
    } else {
      return NextResponse.json({ error: `Unknown stage: ${body.stage}` }, { status: 400 })
    }

    if (callbackStage === 'transfer_created') {
      return NextResponse.json({
        ok: true,
        binding: {
          affiliatePayoutId: body.affiliatePayoutId,
          wiseTransferId: body.wiseTransferId,
          executionAttemptId: body.executionAttemptId,
        },
      })
    }
    return NextResponse.json({ ok: true })
  } catch (error: any) {
    console.error('[affiliate-wise-callback] internal failure', {
      errorType: error?.name ?? 'Error',
    })
    return NextResponse.json({ ok: false, error: 'Internal callback failure' }, { status: 500 })
  }
}
