import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { payoutReadWriteQuery } from '@/lib/payout-write-db'
import { ADMIN_CARD_CHARGE_SQL, ADMIN_PAYMENT_PT_DAY_SQL } from '@/lib/admin-card-ledger'

import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  getPayoutRequestById,
  validatePendingPayoutDispatchCommand,
} from '@/lib/db'
import { sendPayoutPaymentDigestEmail } from '@/lib/email'
import {
  PAYOUT_PAYMENT_DIGEST_RECIPIENTS,
  pacificDateAndHour,
  parsePayoutPaymentDigestDestination,
  payoutPaymentDigestSla,
  payoutPaymentDigestTotals,
  type PayoutPaymentDigestBlockedEntry,
  type PayoutPaymentDigestEntry,
  type PayoutPaymentDigestPreviousDayRevenue,
} from '@/lib/payout-payment-digest'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  const dryRun = new URL(request.url).searchParams.get('dryRun') === '1'
  if (!dryRun && !PAYOUT_PAYMENT_DIGEST_RECIPIENTS.length) {
    return NextResponse.json({ ok: false, error: 'PAYOUT_PAYMENT_DIGEST_RECIPIENTS is not configured' }, { status: 503 })
  }
  const pacific = pacificDateAndHour()
  if (!dryRun && pacific.hour !== 17) {
    return NextResponse.json({
      ok: true,
      skipped: 'outside_5pm_pacific_hour',
      pacificDate: pacific.date,
      pacificHour: pacific.hour,
    })
  }

  const entries: PayoutPaymentDigestEntry[] = []
  const blocked: PayoutPaymentDigestBlockedEntry[] = []

  const digestNow = new Date()

  try {
    await ensureSchema()

    const revenueResult = await sql.query(
      `WITH target AS (
         SELECT (NOW() AT TIME ZONE 'America/Los_Angeles')::date - 1 AS day
       )
       SELECT to_char(target.day, 'YYYY-MM-DD') AS pacific_date,
              COALESCE(SUM(p.amount), 0)::bigint AS amount_cents,
              COUNT(p.amount)::int AS charges,
              COUNT(DISTINCT p.user_id)::int AS buyers
         FROM target
         LEFT JOIN payments AS p
           ON ${ADMIN_PAYMENT_PT_DAY_SQL} = target.day
          AND ${ADMIN_CARD_CHARGE_SQL}
        GROUP BY target.day`,
    )
    const revenueRow = revenueResult.rows[0]
    const previousDayRevenue: PayoutPaymentDigestPreviousDayRevenue = {
      pacificDate: String(revenueRow?.pacific_date ?? ''),
      amountCents: Number(revenueRow?.amount_cents),
      charges: Number(revenueRow?.charges),
      buyers: Number(revenueRow?.buyers),
    }
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(previousDayRevenue.pacificDate)
      || !Number.isSafeInteger(previousDayRevenue.amountCents)
      || previousDayRevenue.amountCents < 0
      || !Number.isSafeInteger(previousDayRevenue.charges)
      || previousDayRevenue.charges < 0
      || !Number.isSafeInteger(previousDayRevenue.buyers)
      || previousDayRevenue.buyers < 0
    ) {
      throw new Error('previous-Pacific-day card revenue did not resolve exactly')
    }
    const { rows } = await sql.query(
      `SELECT payout.id AS payout_id,
              COALESCE(NULLIF(BTRIM(owner.name), ''), '(name missing)') AS trader_name,
              COALESCE(NULLIF(BTRIM(owner.email), ''), '(email missing)') AS trader_email,
              command.id AS command_id,
              command.eval_generation AS command_eval_generation,
              command.payment_rail AS command_payment_rail,
              command.execution_attempt_id AS command_execution_attempt_id
         FROM payout_requests AS payout
         JOIN users AS owner ON owner.id = payout.user_id
         LEFT JOIN LATERAL (
           SELECT candidate.id,
                  candidate.eval_generation,
                  candidate.payment_rail,
                  candidate.execution_attempt_id
             FROM payout_action_commands AS candidate
            WHERE candidate.payout_request_id = payout.id
              AND candidate.eval_generation = payout.ai_eval_generation
              AND candidate.action = 'dispatch_payment'
              AND candidate.status = 'pending'
            ORDER BY candidate.id DESC
            LIMIT 1
         ) AS command ON TRUE
        WHERE payout.status = 'approved'
          AND payout.paid_at IS NULL
          AND payout.approval_mode = 'automatic_release'
        ORDER BY payout.reviewed_at ASC NULLS FIRST, payout.created_at ASC`,
    )

    for (const row of rows) {
      const payoutId = String(row.payout_id)
      const traderName = String(row.trader_name)
      const traderEmail = String(row.trader_email)
      const block = (reason: string) => blocked.push({
        payoutId,
        traderName,
        traderEmail,
        reason,
      })
      const payout = await getPayoutRequestById(payoutId)
      if (!payout) {
        block('approved payout could not be reloaded')
        continue
      }
      const commandId = Number(row.command_id)
      const evalGeneration = Number(row.command_eval_generation)
      const paymentRail = row.command_payment_rail
      const executionAttemptId = String(row.command_execution_attempt_id ?? '')
      if (
        !Number.isInteger(commandId)
        || commandId < 1
        || !Number.isInteger(evalGeneration)
        || evalGeneration < 1
        || (paymentRail !== 'mercury' && paymentRail !== 'wise')
        || !executionAttemptId
      ) {
        block('no current pending immutable payment command')
        continue
      }

      const command = await validatePendingPayoutDispatchCommand({
        commandId,
        payoutRequestId: payoutId,
        evalGeneration,
        paymentRail,
        executionAttemptId,
      })
      if (
        !command
        || command.grossAmountCents == null
        || command.netAmountCents == null
        || command.traderShareBps == null
      ) {
        block('current approval, payment terms, destination, or command binding did not validate')
        continue
      }

      const destination = parsePayoutPaymentDigestDestination({
        paymentMethod: payout.paymentMethod,
        paymentDetails: payout.paymentDetails,
      })
      if (!destination.ok) {
        block(destination.reason)
        continue
      }

      const sla = payoutPaymentDigestSla(payout.reviewedAt, digestNow)
      entries.push({
        payoutId,
        accountId: payout.accountId,
        provider: String(payout.provider ?? 'unknown'),
        traderName,
        traderEmail,
        requestedAt: payout.createdAt,
        grossAmountCents: command.grossAmountCents,
        netAmountCents: command.netAmountCents,
        traderShareBps: command.traderShareBps,
        destination: destination.destination,
        approvedAt: sla.approvedAt,
        ageBusinessDays: sla.ageBusinessDays,
        slaDueAt: sla.slaDueAt,
      })
    }

    const totals = payoutPaymentDigestTotals(entries)
    const publicSummary = {
      ok: true,
      dryRun,
      pacificDate: pacific.date,
      recipients: [...PAYOUT_PAYMENT_DIGEST_RECIPIENTS],
      previousDayRevenue,
      payableCount: entries.length,
      blockedCount: blocked.length,
      grossAmountCents: totals.grossAmountCents,
      netAmountCents: totals.netAmountCents,
      payablePayoutIds: entries.map(entry => entry.payoutId),
      blockedPayouts: blocked.map(entry => ({
        payoutId: entry.payoutId,
        reason: entry.reason,
      })),
    }
    if (dryRun) return NextResponse.json(publicSummary)

    const claim = await payoutReadWriteQuery(
      `INSERT INTO payout_payment_digests
         (report_date, recipient, payout_count, blocked_count, gross_amount_cents, net_amount_cents, status)
       VALUES ($1::date, $2, $3, $4, $5, $6, 'claimed')
       ON CONFLICT (report_date) DO UPDATE
         SET recipient = EXCLUDED.recipient,
             payout_count = EXCLUDED.payout_count,
             blocked_count = EXCLUDED.blocked_count,
             gross_amount_cents = EXCLUDED.gross_amount_cents,
             net_amount_cents = EXCLUDED.net_amount_cents,
             status = 'claimed',
             created_at = NOW()
       WHERE payout_payment_digests.status = 'claimed'
         AND payout_payment_digests.created_at < NOW() - INTERVAL '10 minutes'
       RETURNING id`,
      [
        pacific.date,
        PAYOUT_PAYMENT_DIGEST_RECIPIENTS.join(', '),
        entries.length,
        blocked.length,
        totals.grossAmountCents,
        totals.netAmountCents,
      ],
    )
    if (claim.rows.length === 0) {
      return NextResponse.json({ ...publicSummary, sent: false, alreadySentOrSending: true })
    }

    const delivery = await sendPayoutPaymentDigestEmail({
      to: [...PAYOUT_PAYMENT_DIGEST_RECIPIENTS],
      pacificDate: pacific.date,
      previousDayRevenue,
      entries,
      blocked,
      idempotencyKey: `payout-payment-digest-${pacific.date}`,
    })
    if (!delivery.success) {
      await payoutReadWriteQuery(
        `DELETE FROM payout_payment_digests
          WHERE report_date = $1::date AND status = 'claimed'`,
        [pacific.date],
      ).catch(() => null)
      return NextResponse.json({
        ...publicSummary,
        sent: false,
        error: delivery.error || 'email delivery failed',
      })
    }

    await payoutReadWriteQuery(
      `UPDATE payout_payment_digests
          SET status = 'sent', sent_at = NOW()
        WHERE report_date = $1::date AND status = 'claimed'`,
      [pacific.date],
    )
    console.log(
      `[PayoutPaymentDigest] date=${pacific.date} payable=${entries.length} `
      + `blocked=${blocked.length} netCents=${totals.netAmountCents} sent=true`,
    )
    return NextResponse.json({ ...publicSummary, sent: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'payout payment digest failed'
    console.error('[PayoutPaymentDigest] error:', message)
    return NextResponse.json({
      ok: false,
      dryRun,
      pacificDate: pacific.date,
      payableCount: entries.length,
      blockedCount: blocked.length,
      error: message,
    })
  }
}
