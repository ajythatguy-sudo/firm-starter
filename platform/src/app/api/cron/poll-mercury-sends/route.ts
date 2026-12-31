import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getUserById,
  getPayoutDispatchPaymentAmounts,
  reconcileAffiliatePayoutCommissionSettlement,
  recordAffiliateProviderPayment,
} from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'
import { sendPayoutPaidEmail, sendAffiliateAutoPayoutSentEmail } from '@/lib/email'
import { claimStageEmail, recordPayoutTransition } from '@/lib/payoutEvents'
import { syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'
import {
  ensureTradeseaPaidCycleAnchorReset,
  retryPendingTradeseaPaidCycleAnchorResets,
} from '@/lib/tradesea-payout-cycle-reset'
import {
  ensureWealthchartsPaidRiskReset,
  initializeWealthchartsRequestRiskReset,
  retryPendingWealthchartsPaidRiskResets,
} from '@/lib/wealthcharts-payout-risk-reset'
import { waitUntil } from '@vercel/functions'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  await assertPayoutMoneyAuthoritySchemaReady()

  waitUntil(retryPendingTradeseaPaidCycleAnchorResets(2).then(result => {
    if (result.attempted > 0) {
      console.log('[cron/poll-mercury-sends] Tradesea cycle-reset recovery:', result)
    }
  }).catch((err: any) => {
    console.error('[cron/poll-mercury-sends] Tradesea cycle-reset recovery failed:', err?.message)
  }))
  waitUntil(retryPendingWealthchartsPaidRiskResets(2).then(result => {
    if (result.attempted > 0) {
      console.log('[cron/poll-mercury-sends] WC risk-reset recovery:', result)
    }
  }).catch((err: any) => {
    console.error('[cron/poll-mercury-sends] WC risk-reset recovery failed:', err?.message)
  }))

  const botUrl = process.env.DISCORD_BOT_INTERNAL_URL
  const botSecret = process.env.DISCORD_BOT_INTERNAL_SECRET
  if (!botUrl || !botSecret) {
    return NextResponse.json({ ok: true, skipped: 'bot not configured' })
  }

  let botResp: Response
  try {
    botResp = await fetch(`${botUrl}/poll-mercury`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${botSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ limit: 25 }),
      signal: AbortSignal.timeout(45_000),
    })
  } catch (err: any) {
    console.error('[cron/poll-mercury-sends] bot unreachable:', err?.message)
    return NextResponse.json({ ok: true, error: `bot unreachable: ${err?.message ?? 'unknown'}` })
  }

  if (!botResp.ok) {
    const text = await botResp.text().catch(() => '')
    return NextResponse.json({
      ok: true,
      error: `bot returned ${botResp.status}: ${text.slice(0, 200)}`,
    })
  }

  const data = (await botResp.json().catch(() => ({}))) as {
    polled?: number
    outcomes?: Array<{
      payoutRequestId: string
      mercuryRequestId: string
      executionAttemptId?: string
      status: 'pendingApproval' | 'approved' | 'rejected' | 'cancelled' | 'error'
      error?: string
    }>
  }

  const outcomes = data.outcomes ?? []
  let approved = 0
  let rejected = 0
  let pending = 0
  let errored = 0

  for (const o of outcomes) {
    try {
      if (o.status === 'approved') {
        await applyApproved(o.payoutRequestId, o.mercuryRequestId, o.executionAttemptId ?? null)
        approved++
      } else if (o.status === 'rejected' || o.status === 'cancelled') {
        await applyRejected(
          o.payoutRequestId,
          o.mercuryRequestId,
          o.executionAttemptId ?? null,
          o.status,
          o.error ?? null,
        )
        rejected++
      } else if (o.status === 'pendingApproval') {

        await sql.query(
          `UPDATE payout_requests
           SET updated_at = NOW(),
                 mercury_send_status = 'pendingApproval'
           WHERE id = $1
             AND mercury_request_id = $2
             AND (
               mercury_execution_attempt_id = $3
               OR (mercury_execution_attempt_id IS NULL AND $3::varchar IS NULL)
             )
             AND mercury_send_terminal_at IS NULL`,
          [o.payoutRequestId, o.mercuryRequestId, o.executionAttemptId ?? null],
        )
        pending++
      } else {

        await logClaudeEvent({
          type: 'cap_blocked',
          surface: 'mercury_poll',
          data: {
            payoutRequestId: o.payoutRequestId,
            error: o.error ?? 'unknown',
          },
        }).catch(() => {})
        errored++
      }
    } catch (err: any) {
      console.error(`[cron/poll-mercury-sends] update ${o.payoutRequestId} failed:`, err?.message)
      errored++
    }
  }

  let affiliateApproved = 0
  let affiliateRejected = 0
  let affiliatePending = 0
  try {
    const affPending = await sql.query<{
      id: string
      amount: number | string
      payout_method: string | null
      mercury_recipient_id: string | null
    }>(
      `SELECT id, amount, payout_method, mercury_recipient_id
         FROM affiliate_payouts
        WHERE mercury_send_status IN ('pendingApproval', 'approved')
          AND status NOT IN ('paid', 'rejected')
          AND payout_kind = 'cash'
        ORDER BY created_at ASC
        LIMIT 25`,
    )
    const items = affPending.rows
      .filter(r => r.mercury_recipient_id)
      .map(r => ({
        affiliatePayoutId: r.id,
        mercuryRecipientId: r.mercury_recipient_id as string,
        amountUsd: Number(r.amount) / 100,
        paymentMethod: r.payout_method === 'international_wire' ? 'international_wire' : 'ach',
      }))
    if (items.length > 0) {
      const affResp = await fetch(`${botUrl}/poll-affiliate-mercury`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${botSecret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
        signal: AbortSignal.timeout(45_000),
      })
      if (affResp.ok) {
        const affData = (await affResp.json().catch(() => ({}))) as {
          outcomes?: Array<{ affiliatePayoutId: string; mercuryRequestId: string; status: string; error?: string }>
        }
        for (const o of affData.outcomes ?? []) {
          try {
            if (o.status === 'approved') {
              await applyAffiliateApproved(o.affiliatePayoutId, o.mercuryRequestId)
              affiliateApproved++
            } else if (o.status === 'rejected' || o.status === 'cancelled') {
              await applyAffiliateRejected(
                o.affiliatePayoutId,
                o.mercuryRequestId,
                o.status,
                o.error ?? null,
              )
              affiliateRejected++
            } else if (o.status === 'pendingApproval') {
              affiliatePending++
            }
          } catch (err: any) {
            console.error(`[cron/poll-mercury-sends] affiliate settle ${o.affiliatePayoutId} failed:`, err?.message)
          }
        }
      } else {
        console.error('[cron/poll-mercury-sends] affiliate poll bot returned', affResp.status)
      }
    }
  } catch (err: any) {
    console.error('[cron/poll-mercury-sends] affiliate poll section failed:', err?.message)
  }

  let affiliateReconciled = 0
  let affiliateReconcileAlerts = 0
  try {
    const under = await sql.query<{
      id: string
      affiliate_user_id: string
      amount: number | string
      commissions_settled_cents: number | string | null
    }>(
      `SELECT id, affiliate_user_id, amount, commissions_settled_cents
         FROM affiliate_payouts
        WHERE payout_kind = 'cash'
          AND status = 'paid'
          AND commissions_settled_cents IS NOT NULL
          AND commissions_settled_cents < amount
        ORDER BY processed_at ASC NULLS LAST
        LIMIT 50`,
    )
    for (const r of under.rows) {
      try {
        const amountCents = Math.round(Number(r.amount))
        const already = Math.round(Number(r.commissions_settled_cents ?? 0))
        const shortfall = amountCents - already
        if (shortfall <= 0) continue
        const { reconciledCents } =
          await reconcileAffiliatePayoutCommissionSettlement(r.id)
        if (reconciledCents > 0) {
          affiliateReconciled++
          console.log(`[cron/poll-mercury-sends] reconciled cash payout ${r.id}: +${reconciledCents}¢ (shortfall was ${shortfall}¢)`)
        } else {

          affiliateReconcileAlerts++
          console.error('[ALERT] cash payout permanently under-settled — manual review', {
            payoutId: r.id,
            affiliateUserId: r.affiliate_user_id,
            amount: amountCents,
            settled: already,
            shortfall,
          })
        }
      } catch (err: any) {
        affiliateReconcileAlerts++
        console.error(`[cron/poll-mercury-sends] reconcile ${r.id} failed:`, err?.message)
      }
    }
  } catch (err: any) {
    console.error('[cron/poll-mercury-sends] affiliate reconcile section failed:', err?.message)
  }

  return NextResponse.json({
    ok: true,
    polled: data.polled ?? 0,
    approved,
    rejected,
    pending,
    errored,
    affiliateApproved,
    affiliateRejected,
    affiliatePending,
    affiliateReconciled,
    affiliateReconcileAlerts,
  })
}

async function applyAffiliateApproved(affiliatePayoutId: string, mercuryRequestId: string): Promise<void> {
  if (!mercuryRequestId.trim()) {
    throw new Error('affiliate Mercury terminal callback omitted its provider reference')
  }
  const terminal = await sql.query<{ mercury_send_terminal_at: Date | string }>(
    `UPDATE affiliate_payouts
        SET mercury_send_status = 'approved',
            mercury_send_terminal_at = COALESCE(mercury_send_terminal_at, NOW())
      WHERE id = $1
        AND payout_kind = 'cash'
        AND LOWER(BTRIM(payout_method)) IN (
          'ach', 'mercury', 'international_wire'
        )
        AND status IN ('approved', 'processing', 'rejected')
        AND LOWER(BTRIM(mercury_request_id)) = LOWER(BTRIM($2))
        AND mercury_send_status IN ('pendingApproval', 'approved')
      RETURNING mercury_send_terminal_at`,
    [affiliatePayoutId, mercuryRequestId],
  )
  if (terminal.rowCount !== 1) {
    await logClaudeEvent({
      type: 'cap_blocked',
      surface: 'affiliate_mercury_poll_reference_mismatch',
      data: { affiliatePayoutId, mercuryRequestId },
    }).catch(() => {})
    throw new Error('affiliate Mercury terminal result did not match the immutable payout rail/reference state')
  }
  const terminalAt = new Date(terminal.rows[0].mercury_send_terminal_at).toISOString()

  const paid = await recordAffiliateProviderPayment({
    payoutId: affiliatePayoutId,
    paymentRail: 'mercury',
    providerReference: mercuryRequestId,
    sentAt: terminalAt,
    evidenceSource: 'mercury_poll',
  })
  if (paid) {
    const row = {
      affiliate_user_id: paid.affiliateUserId,
      amount: paid.amount,
      payout_method: paid.payoutMethod,
    }
    console.log(`[cron/poll-mercury-sends] affiliate ${affiliatePayoutId} receipt, paid transition, and commission settlement committed atomically`)
    try {
      const user = await getUserById(row.affiliate_user_id)
      if (user) {
        await sendAffiliateAutoPayoutSentEmail(user.email, user.name, Number(row.amount) / 100, row.payout_method || 'ach')
      }
    } catch (err: any) {
      console.error("[cron/poll-mercury-sends] affiliate sent-email failed for [poll-mercury-sends/route.ts:324]")
    }
  }
  await logClaudeEvent({
    type: 'admin_approved',
    surface: 'affiliate_mercury_poll',
    data: { stage: 'approved_and_paid', affiliatePayoutId, mercuryRequestId },
  }).catch(() => {})
}

async function applyAffiliateRejected(
  affiliatePayoutId: string,
  mercuryRequestId: string,
  mercuryStatus: 'rejected' | 'cancelled',
  errorDetail: string | null,
): Promise<void> {

  await sql.query(
    `UPDATE affiliate_payouts
        SET status              = 'rejected',
            mercury_send_status = $2,
            mercury_send_terminal_at = NOW(),
            processed_at        = NOW(),
            held_reason         = $3
      WHERE id = $1
        AND payout_kind = 'cash'
        AND status IN ('approved', 'processing')
        AND LOWER(BTRIM(payout_method)) IN ('ach', 'mercury', 'international_wire')
        AND LOWER(BTRIM(mercury_request_id)) = LOWER(BTRIM($4))
        AND mercury_send_status IN ('pendingApproval', 'approved', 'rejected', 'cancelled')`,
    [
      affiliatePayoutId,
      mercuryStatus,
      errorDetail ?? `Mercury status: ${mercuryStatus}`,
      mercuryRequestId,
    ],
  )
  await logClaudeEvent({
    type: 'admin_rejected',
    surface: 'affiliate_mercury_poll',
    data: { affiliatePayoutId, mercuryStatus, errorDetail },
  }).catch(() => {})
}

async function applyApproved(
  payoutRequestId: string,
  mercuryRequestId: string,
  executionAttemptId: string | null,
): Promise<void> {

  const flip = await sql.query<{
    previous_status: string
    ai_eval_reason_code: string | null
    user_id: string
    amount: number | string
    account_id: string | null
  }>(
    `WITH owned AS (
       SELECT id, status, ai_eval_reason_code, user_id, amount, account_id
         FROM payout_requests
        WHERE id = $1
          AND mercury_request_id = $2

          AND LOWER(BTRIM(COALESCE(payment_method, ''))) IN (
            'ach', 'wire', 'international_wire'
          )
          AND wise_recipient_id IS NULL
          AND wise_quote_id IS NULL
          AND wise_transfer_id IS NULL
          AND wise_execution_attempt_id IS NULL
          AND wise_send_status IS NULL
          AND wise_send_proposed_at IS NULL
          AND wise_last_polled_at IS NULL
          AND wise_send_terminal_at IS NULL
          AND wise_send_failure_reason IS NULL
          AND (
            mercury_execution_attempt_id = $3
            OR (mercury_execution_attempt_id IS NULL AND $3::varchar IS NULL)
          )
        FOR UPDATE
     )
     UPDATE payout_requests AS pr
        SET mercury_send_status = 'approved',
            mercury_send_terminal_at = COALESCE(pr.mercury_send_terminal_at, NOW()),
            status = 'paid',
            paid_at = COALESCE(pr.paid_at, NOW()),
            tradesea_cycle_reset_status = CASE
              WHEN pr.tradesea_cycle_reset_status IS NULL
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
                owned.user_id, owned.amount, owned.account_id`,
    [payoutRequestId, mercuryRequestId, executionAttemptId],
  )

  const row = flip.rows[0]
  if (!row) {
    console.warn(`[cron/poll-mercury-sends] refused stale/non-owning approved outcome for ${payoutRequestId}`)
    return
  }

  waitUntil(ensureTradeseaPaidCycleAnchorReset(payoutRequestId).catch((err: any) => {
    console.error(`[cron/poll-mercury-sends] Tradesea cycle reset failed for ${payoutRequestId}:`, err?.message)
  }))
  waitUntil(initializeWealthchartsRequestRiskReset(payoutRequestId)
    .then(() => ensureWealthchartsPaidRiskReset(payoutRequestId)).catch((err: any) => {
    console.error(`[cron/poll-mercury-sends] WC risk reset failed for ${payoutRequestId}:`, err?.message)
  }))
  let typedFraud = row.ai_eval_reason_code === 'fraud_confirmed'
  const newlyPaid = row.previous_status !== 'paid'
  const paidNoticeClaimed = newlyPaid && !typedFraud
    ? await claimStageEmail(payoutRequestId, 'paid')
    : false
  if (newlyPaid && paidNoticeClaimed) {

    void recordPayoutTransition(payoutRequestId, 'approved', 'paid', { actor: 'system', actorKind: 'system' })
    try {
      const user = await getUserById(row.user_id)
      if (user) {
        const paymentAmounts =
          await getPayoutDispatchPaymentAmounts(payoutRequestId)
        if (!paymentAmounts) {
          throw new Error(
            'immutable dispatch payment terms unavailable for paid notice',
          )
        }
        await sendPayoutPaidEmail(user.email, user.name, paymentAmounts)
      }
    } catch (err: any) {
      console.error("[cron/poll-mercury-sends] paid-email failed for [poll-mercury-sends/route.ts:466]"
      )
    }
  }

  if (newlyPaid && !typedFraud && !paidNoticeClaimed) {
    const { getPayoutRequestById } = await import('@/lib/db')
    const latest = await getPayoutRequestById(payoutRequestId).catch(() => null)
    typedFraud = latest?.aiEvalReasonCode === 'fraud_confirmed'
  }

  if (newlyPaid && !typedFraud) {
    try {
      const { getPayoutRequestById } = await import('@/lib/db')
      const { issuePayoutCertForPaidPayout } = await import('@/lib/issue-payout-cert')
      const [fresh, user] = await Promise.all([
        getPayoutRequestById(payoutRequestId),
        getUserById(row.user_id),
      ])
      if (fresh && user) await issuePayoutCertForPaidPayout({ payout: fresh, user })
      if (isDiscordConfigured()) {
        const roleResult = await syncDiscordRoleForUser(row.user_id)
        if (!roleResult.success) throw new Error(roleResult.error || 'Discord role sync was not accepted')
      }
    } catch (artifactErr: any) {
      console.error(`[cron/poll-mercury-sends] paid artifact reconciliation failed for ${payoutRequestId}:`, artifactErr?.message)
    }
  }

  if (typedFraud) {
    try {
      const { getPayoutRequestById } = await import('@/lib/db')
      const fresh = await getPayoutRequestById(payoutRequestId)
      if (fresh) {
        const { escalateConfirmedFraudRailConflict } = await import('@/lib/payout-ai-pipeline')
        await escalateConfirmedFraudRailConflict({
          payout: fresh,
          internalReason: 'Mercury reported approved/paid for a payout carrying a confirmed-fraud evaluator result.',
        })
      }
    } catch (err: any) {
      console.error(`[cron/poll-mercury-sends] paid confirmed-fraud escalation failed for ${payoutRequestId}:`, err?.message)
    }
  }

  await logClaudeEvent({
    type: typedFraud ? 'escalation_alert_dispatched' : 'admin_approved',
    surface: 'mercury_poll',
    data: {
      stage: 'approved_and_paid',
      payoutRequestId,
      mercuryRequestId,
      emailedTrader: newlyPaid && !typedFraud,
      typedFraud,
    },
  }).catch(() => {})
}

async function applyRejected(
  payoutRequestId: string,
  mercuryRequestId: string,
  executionAttemptId: string | null,
  mercuryStatus: 'rejected' | 'cancelled',
  errorDetail: string | null,
): Promise<void> {
  const owned = await sql.query(
    `UPDATE payout_requests
       SET mercury_send_status         = $2,
           mercury_send_terminal_at    = NOW(),
           mercury_send_failure_reason = $3,
           updated_at                  = NOW()
     WHERE id = $1
       AND mercury_request_id = $4
       AND (
         mercury_execution_attempt_id = $5
         OR (mercury_execution_attempt_id IS NULL AND $5::varchar IS NULL)
       )
     RETURNING id`,
    [
      payoutRequestId,
      mercuryStatus,
      errorDetail ?? `Mercury status: ${mercuryStatus}`,
      mercuryRequestId,
      executionAttemptId,
    ],
  )
  if (owned.rows.length === 0) {
    console.warn(`[cron/poll-mercury-sends] refused stale/non-owning ${mercuryStatus} outcome for ${payoutRequestId}`)
    return
  }
  await logClaudeEvent({
    type: 'admin_rejected',
    surface: 'mercury_poll',
    data: {
      payoutRequestId,
      mercuryStatus,
      errorDetail,
    },
  }).catch(() => {})
}
