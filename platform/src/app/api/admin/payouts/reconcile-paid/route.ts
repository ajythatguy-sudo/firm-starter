import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById } from '@/lib/db'
import {
  classifyWisePaidRailEvidence,
  normalizePayoutEmail,
  parseWiseRecipientEmail,
  WISE_PAID_RECONCILIATION_CLASSIFICATIONS,
  type WisePaidReconciliationClassification,
} from '@/lib/payout-paid-reconciliation'

export const dynamic = 'force-dynamic'

type Classification =
  | 'rail-evidenced'
  | 'rail-unverified'
  | 'rail-failed'
  | 'external-receipt'
  | 'manual-marked'
  | 'no-evidence'

function classifyEvidence(row: any, opts: { txnReference?: boolean }): { classification: Classification; evidence: string[] } {
  const evidence: string[] = []
  const paymentMethod = String(row.payment_method ?? '').trim().toLowerCase()
  const hasMercuryEvidence = [
    row.mercury_recipient_id,
    row.mercury_transaction_id,
    row.mercury_request_id,
    row.mercury_execution_attempt_id,
    row.mercury_send_status,
    row.mercury_status,
    row.mercury_send_proposed_at,
    row.mercury_last_polled_at,
    row.mercury_send_terminal_at,
    row.mercury_send_failure_reason,
  ].some(value => value != null && String(value).trim() !== '')
  const hasWiseEvidence = [
    row.wise_recipient_id,
    row.wise_quote_id,
    row.wise_transfer_id,
    row.wise_execution_attempt_id,
    row.wise_send_status,
    row.wise_send_proposed_at,
    row.wise_last_polled_at,
    row.wise_send_terminal_at,
    row.wise_send_failure_reason,
  ].some(value => value != null && String(value).trim() !== '')

  if (row.payment_receipt_id) {
    evidence.push(`receipt_id=${row.payment_receipt_id}`)
    evidence.push(`receipt_rail=${row.receipt_payment_rail}`)
    evidence.push(`provider_reference=${row.receipt_provider_reference}`)
    evidence.push(`provider_status=${row.receipt_provider_status}`)
    evidence.push(`amount_cents=${row.receipt_amount_cents}`)
    return { classification: 'external-receipt', evidence }
  }

  if (paymentMethod === 'wise') {
    if (row.wise_recipient_id) evidence.push(`wise_recipient_id=${row.wise_recipient_id}`)
    if (row.wise_quote_id) evidence.push(`wise_quote_id=${row.wise_quote_id}`)
    if (row.wise_transfer_id) evidence.push(`wise_transfer_id=${row.wise_transfer_id}`)
    if (row.wise_execution_attempt_id) evidence.push(`wise_execution_attempt_id=${row.wise_execution_attempt_id}`)
    if (row.wise_send_status) evidence.push(`wise_send_status=${row.wise_send_status}`)
    if (row.wise_send_proposed_at) evidence.push(`wise_send_proposed_at=${row.wise_send_proposed_at}`)
    if (row.wise_last_polled_at) evidence.push(`wise_last_polled_at=${row.wise_last_polled_at}`)
    if (row.wise_send_terminal_at) evidence.push(`wise_send_terminal_at=${row.wise_send_terminal_at}`)
    if (row.wise_send_failure_reason) evidence.push(`wise_send_failure_reason=${row.wise_send_failure_reason}`)
    if (row.mercury_recipient_id) evidence.push(`wrong_rail_mercury_recipient_id=${row.mercury_recipient_id}`)
    if (row.mercury_transaction_id) evidence.push(`wrong_rail_mercury_transaction_id=${row.mercury_transaction_id}`)
    if (row.mercury_request_id) evidence.push(`wrong_rail_mercury_request_id=${row.mercury_request_id}`)
    if (row.mercury_execution_attempt_id) evidence.push(`wrong_rail_mercury_execution_attempt_id=${row.mercury_execution_attempt_id}`)
    if (row.mercury_send_status) evidence.push(`wrong_rail_mercury_send_status=${row.mercury_send_status}`)
    if (row.mercury_status) evidence.push(`wrong_rail_mercury_status=${row.mercury_status}`)
    if (row.mercury_send_proposed_at) evidence.push(`wrong_rail_mercury_send_proposed_at=${row.mercury_send_proposed_at}`)
    if (row.mercury_last_polled_at) evidence.push(`wrong_rail_mercury_last_polled_at=${row.mercury_last_polled_at}`)
    if (row.mercury_send_terminal_at) evidence.push(`wrong_rail_mercury_send_terminal_at=${row.mercury_send_terminal_at}`)
    if (row.mercury_send_failure_reason) evidence.push(`wrong_rail_mercury_send_failure_reason=${row.mercury_send_failure_reason}`)
    if (hasMercuryEvidence) {

      return { classification: 'rail-unverified', evidence }
    }
    const wise = classifyWisePaidRailEvidence({
      wiseTransferId: row.wise_transfer_id,
      wiseExecutionAttemptId: row.wise_execution_attempt_id,
      wiseSendStatus: row.wise_send_status,
    })
    if (wise.classification === 'provider_confirmed_sent') {
      return { classification: 'rail-evidenced', evidence }
    }
    if (
      wise.classification === 'provider_terminal_not_sent'
      || wise.classification === 'pre_transfer_failed'
    ) {
      return { classification: 'rail-failed', evidence }
    }
    if (wise.classification === 'no_provider_evidence') {
      return { classification: 'no-evidence', evidence }
    }
    return { classification: 'rail-unverified', evidence }
  }

  if (row.mercury_recipient_id) evidence.push(`mercury_recipient_id=${row.mercury_recipient_id}`)
  if (row.mercury_transaction_id) evidence.push(`mercury_transaction_id=${row.mercury_transaction_id}`)
  if (row.mercury_request_id) evidence.push(`mercury_request_id=${row.mercury_request_id}`)
  if (row.mercury_execution_attempt_id) evidence.push(`mercury_execution_attempt_id=${row.mercury_execution_attempt_id}`)
  if (row.mercury_send_status) evidence.push(`mercury_send_status=${row.mercury_send_status}`)
  if (row.mercury_status) evidence.push(`mercury_status=${row.mercury_status}`)
  if (row.mercury_send_proposed_at) evidence.push(`mercury_send_proposed_at=${row.mercury_send_proposed_at}`)
  if (row.mercury_last_polled_at) evidence.push(`mercury_last_polled_at=${row.mercury_last_polled_at}`)
  if (row.mercury_send_terminal_at) evidence.push(`mercury_send_terminal_at=${row.mercury_send_terminal_at}`)
  if (row.wise_recipient_id) evidence.push(`wrong_rail_wise_recipient_id=${row.wise_recipient_id}`)
  if (row.wise_quote_id) evidence.push(`wrong_rail_wise_quote_id=${row.wise_quote_id}`)
  if (row.wise_transfer_id) evidence.push(`wrong_rail_wise_transfer_id=${row.wise_transfer_id}`)
  if (row.wise_execution_attempt_id) evidence.push(`wrong_rail_wise_execution_attempt_id=${row.wise_execution_attempt_id}`)
  if (row.wise_send_status) evidence.push(`wrong_rail_wise_send_status=${row.wise_send_status}`)
  if (row.wise_send_proposed_at) evidence.push(`wrong_rail_wise_send_proposed_at=${row.wise_send_proposed_at}`)
  if (row.wise_last_polled_at) evidence.push(`wrong_rail_wise_last_polled_at=${row.wise_last_polled_at}`)
  if (row.wise_send_terminal_at) evidence.push(`wrong_rail_wise_send_terminal_at=${row.wise_send_terminal_at}`)
  if (row.wise_send_failure_reason) evidence.push(`wrong_rail_wise_send_failure_reason=${row.wise_send_failure_reason}`)
  if (hasWiseEvidence) {
    return { classification: 'rail-unverified', evidence }
  }
  if (hasMercuryEvidence) {
    if (row.mercury_send_failure_reason) evidence.push(`mercury_send_failure_reason=${row.mercury_send_failure_reason}`)

    const requestIdPresent = Boolean(
      String(row.mercury_request_id ?? '').trim(),
    )
    const transactionIdPresent = Boolean(
      String(row.mercury_transaction_id ?? '').trim(),
    )
    const modernStatus = String(row.mercury_send_status ?? '')
      .trim()
      .toLowerCase()
    const legacyStatus = String(row.mercury_status ?? '')
      .trim()
      .toLowerCase()
    const legacyMercuryPaid = [
      'approved',
      'completed',
      'paid',
      'sent',
    ].includes(legacyStatus)
    const modernMercuryPaid =
      requestIdPresent && modernStatus === 'approved'
    const legacyMercuryProviderPaid =
      transactionIdPresent && legacyMercuryPaid
    const succeeded = modernMercuryPaid || legacyMercuryProviderPaid
    const terminalFailureStatuses = ['failed', 'rejected', 'cancelled']
    const failed =
      (requestIdPresent && terminalFailureStatuses.includes(modernStatus))
      || (transactionIdPresent && terminalFailureStatuses.includes(legacyStatus))
    if (failed && !succeeded) {
      return { classification: 'rail-failed', evidence }
    }
    return {
      classification: succeeded ? 'rail-evidenced' : 'rail-unverified',
      evidence,
    }
  }

  if (opts.txnReference && row.txn_reference) {
    evidence.push(`txn_reference=${row.txn_reference}`)
    return { classification: 'manual-marked', evidence }
  }

  return { classification: 'no-evidence', evidence: [] }
}

function emptyWiseClassificationSummary(): Record<WisePaidReconciliationClassification, number> {
  return Object.fromEntries(
    WISE_PAID_RECONCILIATION_CLASSIFICATIONS.map(classification => [classification, 0]),
  ) as Record<WisePaidReconciliationClassification, number>
}

function summarizeWiseMismatchRows(rows: Array<{
  classification: WisePaidReconciliationClassification
  grossAmountUsd: number
}>) {
  const counts = emptyWiseClassificationSummary()
  const grossUsdByClassification = emptyWiseClassificationSummary()
  let grossUsd = 0

  for (const row of rows) {
    const amount = Number(row.grossAmountUsd) || 0
    counts[row.classification] += 1
    grossUsdByClassification[row.classification] += amount
    grossUsd += amount
  }

  for (const classification of WISE_PAID_RECONCILIATION_CLASSIFICATIONS) {
    grossUsdByClassification[classification] = Number(
      grossUsdByClassification[classification].toFixed(2),
    )
  }

  return {
    total: rows.length,
    grossUsd: Number(grossUsd.toFixed(2)),
    counts,
    grossUsdByClassification,
  }
}

function countByClass(rows: Array<{ classification: Classification }>) {
  return {
    'rail-evidenced': rows.filter(r => r.classification === 'rail-evidenced').length,
    'rail-unverified': rows.filter(r => r.classification === 'rail-unverified').length,
    'rail-failed': rows.filter(r => r.classification === 'rail-failed').length,
    'external-receipt': rows.filter(r => r.classification === 'external-receipt').length,
    'manual-marked': rows.filter(r => r.classification === 'manual-marked').length,
    'no-evidence': rows.filter(r => r.classification === 'no-evidence').length,
  }
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    await ensureSchema()

    const sinceParam = request.nextUrl.searchParams.get('since')
    let since: string | null = null
    if (sinceParam) {
      const d = new Date(sinceParam)
      if (isNaN(d.getTime())) {
        return NextResponse.json({ error: `Invalid since date: ${sinceParam}` }, { status: 400 })
      }
      since = d.toISOString()
    }

    const traderParams: any[] = []
    let traderSinceClause = ''
    if (since) {
      traderParams.push(since)
      traderSinceClause = `AND COALESCE(pr.paid_at, pr.updated_at, pr.created_at) >= $1`
    }
    const { rows: traderRows } = await sql.query(
       `SELECT pr.id, pr.user_id, pr.account_id, pr.amount, pr.payment_method, pr.provider,
              pr.paid_at, pr.created_at, pr.updated_at, pr.admin_notes, pr.payment_details,
              pr.mercury_recipient_id, pr.mercury_transaction_id, pr.mercury_status,
              pr.mercury_request_id, pr.mercury_execution_attempt_id,
              pr.mercury_send_status, pr.mercury_send_proposed_at,
              pr.mercury_last_polled_at, pr.mercury_send_terminal_at,
              pr.mercury_send_failure_reason,
              pr.wise_recipient_id, pr.wise_quote_id,
              pr.wise_transfer_id, pr.wise_execution_attempt_id,
              pr.wise_send_status, pr.wise_send_failure_reason,
              pr.wise_send_proposed_at, pr.wise_last_polled_at, pr.wise_send_terminal_at,
              receipt.id AS payment_receipt_id,
              receipt.payment_rail AS receipt_payment_rail,
              receipt.provider_reference AS receipt_provider_reference,
              receipt.provider_status AS receipt_provider_status,
              receipt.amount_cents AS receipt_amount_cents,
              u.email AS user_email, u.email_verified AS user_email_verified,
              u.name AS user_name
       FROM payout_requests pr
       JOIN users u ON u.id = pr.user_id
       LEFT JOIN payout_payment_receipts receipt
         ON receipt.payout_request_id = pr.id
       WHERE pr.status = 'paid'
       ${traderSinceClause}
       ORDER BY COALESCE(pr.paid_at, pr.updated_at, pr.created_at) DESC`,
      traderParams,
    )

    const wiseAuditParams: any[] = []
    let wiseAuditSinceClause = ''
    if (since) {
      wiseAuditParams.push(since)
      wiseAuditSinceClause =
        `AND COALESCE(pr.paid_at, pr.updated_at, pr.created_at) >= $1`
    }
    const { rows: allStatusWiseRows } = await sql.query(
      `SELECT pr.id, pr.user_id, pr.account_id, pr.amount,
              pr.status, pr.payment_method, pr.provider,
              pr.paid_at, pr.created_at, pr.updated_at, pr.payment_details,
              pr.wise_recipient_id, pr.wise_quote_id,
              pr.wise_transfer_id, pr.wise_execution_attempt_id,
              pr.wise_send_status, pr.wise_send_failure_reason,
              pr.wise_send_proposed_at, pr.wise_last_polled_at,
              pr.wise_send_terminal_at,
              u.email AS user_email, u.email_verified AS user_email_verified,
              u.name AS user_name
         FROM payout_requests pr
         JOIN users u ON u.id = pr.user_id
        WHERE LOWER(BTRIM(COALESCE(pr.payment_method, ''))) = 'wise'
        ${wiseAuditSinceClause}
        ORDER BY COALESCE(pr.paid_at, pr.updated_at, pr.created_at) DESC`,
      wiseAuditParams,
    )

    const trader = traderRows.map((row: any) => {
      const { classification, evidence } = classifyEvidence(row, {})
      return {
        id: row.id,
        userEmail: row.user_email,
        userName: row.user_name,
        accountId: row.account_id,
        amount: Number(row.amount ?? 0),
        paymentMethod: row.payment_method ?? null,
        provider: row.provider ?? null,
        paidAt: row.paid_at ?? null,
        classification,
        evidence,
      }
    })

    const wiseMismatchCandidates = allStatusWiseRows
      .map((row: any) => {
        const originalRecipientEmail = parseWiseRecipientEmail(
          row.payment_details,
        )
        const ownerEmail = normalizePayoutEmail(row.user_email)
        const ownerEmailVerified = row.user_email_verified === true
        if (
          originalRecipientEmail
          && originalRecipientEmail === ownerEmail
          && ownerEmailVerified
        ) {
          return null
        }

        return {
          row,
          originalRecipientEmail,
          ownerEmail,
          ownerEmailVerified,
        }
      })
      .filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate))

    const recipientEmails = Array.from(new Set(
      wiseMismatchCandidates
        .map(candidate => candidate.originalRecipientEmail)
        .filter((email): email is string => Boolean(email)),
    ))
    const ownersByEmail = new Map<string, Array<{ id: string; email: string; name: string | null }>>()
    if (recipientEmails.length > 0) {
      const { rows: recipientOwnerRows } = await sql.query(
        `SELECT id, email, name
           FROM users
          WHERE EXISTS (
            SELECT 1
              FROM UNNEST($1::text[]) AS recipient(email)
             WHERE pg_catalog.strpos(
                     LOWER(COALESCE(users.email, '')),
                     recipient.email
                   ) > 0
          )
          ORDER BY id ASC`,
        [recipientEmails],
      )
      for (const owner of recipientOwnerRows) {
        const email = normalizePayoutEmail(owner.email)
        if (!email) continue
        const list = ownersByEmail.get(email) ?? []
        list.push({
          id: String(owner.id),
          email: String(owner.email),
          name: owner.name == null ? null : String(owner.name),
        })
        ownersByEmail.set(email, list)
      }
    }

    const wiseEmailMismatchRows = wiseMismatchCandidates.map(candidate => {
      const {
        row,
        originalRecipientEmail,
        ownerEmail,
        ownerEmailVerified,
      } = candidate
      const otherOwner = originalRecipientEmail
        ? (ownersByEmail.get(originalRecipientEmail) ?? []).find(owner => owner.id !== String(row.user_id)) ?? null
        : null
      const reconciliation = classifyWisePaidRailEvidence({
        wiseTransferId: row.wise_transfer_id,
        wiseExecutionAttemptId: row.wise_execution_attempt_id,
        wiseSendStatus: row.wise_send_status,
      })
      return {
        id: row.id,
        userId: row.user_id,
        userEmail: row.user_email,
        userName: row.user_name,
        accountId: row.account_id,
        localStatus: row.status,
        grossAmountUsd: Number(row.amount ?? 0),
        paidAt: row.paid_at ?? null,
        createdAt: row.created_at ?? null,
        updatedAt: row.updated_at ?? null,
        ownerEmail,
        ownerEmailVerified,
        originalWiseRecipientEmail: originalRecipientEmail,
        wiseRecipientEmail: originalRecipientEmail,
        recipientOwnership: !originalRecipientEmail
          ? 'missing'
          : originalRecipientEmail === ownerEmail && !ownerEmailVerified
            ? 'owner_email_unverified'
          : otherOwner
            ? 'other_pilot_user'
            : 'unregistered_mismatch',
        otherPilotOwner: otherOwner
          ? {
              userId: otherOwner.id,
              email: otherOwner.email,
              name: otherOwner.name,
            }
          : null,
        wiseRecipientId: row.wise_recipient_id ?? null,
        wiseQuoteId: row.wise_quote_id ?? null,
        wiseTransferId: row.wise_transfer_id ?? null,
        wiseExecutionAttemptId: row.wise_execution_attempt_id ?? null,
        wiseSendStatus: reconciliation.normalizedStatus,
        wiseSendFailureReason: row.wise_send_failure_reason ?? null,
        wiseSendProposedAt: row.wise_send_proposed_at ?? null,
        wiseLastPolledAt: row.wise_last_polled_at ?? null,
        wiseSendTerminalAt: row.wise_send_terminal_at ?? null,
        classification: reconciliation.classification,
        providerConfirmed: reconciliation.providerConfirmed,

        requiresReconciliation: true,
        reason: !originalRecipientEmail
          ? 'wise_recipient_email_missing'
          : originalRecipientEmail === ownerEmail && !ownerEmailVerified
            ? 'wise_owner_email_unverified'
            : otherOwner
              ? 'wise_recipient_owned_by_other_pilot_user'
              : 'wise_recipient_email_mismatch',
        providerReason: reconciliation.reason,
      }
    })
    const wiseEmailMismatchSummary = summarizeWiseMismatchRows(wiseEmailMismatchRows)

    const affParams: any[] = []
    let affSinceClause = ''
    if (since) {
      affParams.push(since)
      affSinceClause = `AND COALESCE(ap.processed_at, ap.created_at) >= $1`
    }
    const { rows: affRows } = await sql.query(
      `SELECT ap.id, ap.affiliate_user_id, ap.amount,
              ap.payout_method AS payment_method, ap.source,
              ap.processed_at, ap.created_at, ap.admin_notes, ap.txn_reference,
              ap.mercury_request_id, ap.mercury_send_status,
              ap.wise_transfer_id, ap.wise_send_status, ap.wise_send_failure_reason,
              u.email AS user_email, u.name AS user_name
       FROM affiliate_payouts ap
       JOIN users u ON u.id = ap.affiliate_user_id
       WHERE ap.status = 'paid'
         AND COALESCE(ap.payout_kind, 'cash') <> 'commission_credit'
       ${affSinceClause}
       ORDER BY COALESCE(ap.processed_at, ap.created_at) DESC`,
      affParams,
    )
    const { rows: creditCountRows } = await sql.query(
      `SELECT COUNT(*)::int AS n
       FROM affiliate_payouts
       WHERE status = 'paid' AND payout_kind = 'commission_credit'`,
    )

    const affiliate = affRows.map((row: any) => {
      const { classification, evidence } = classifyEvidence(row, { txnReference: true })
      return {
        id: row.id,
        userEmail: row.user_email,
        userName: row.user_name,

        amount: Number(row.amount ?? 0) / 100,
        paymentMethod: row.payment_method ?? null,
        source: row.source ?? null,
        paidAt: row.processed_at ?? null,
        classification,
        evidence,
      }
    })

    console.log(`[Reconcile Paid] trader=${trader.length} affiliate=${affiliate.length} (since=${since ?? 'all-time'})`)

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      since,
      readOnly: true,
      trader: {
        total: trader.length,
        counts: countByClass(trader),
        rows: trader,
      },
      wiseEmailMismatches: {
        ...wiseEmailMismatchSummary,
        statusScope: 'all_selected_wise_payout_statuses',
        amountBasis: 'gross_requested_usd',
        rows: wiseEmailMismatchRows,
      },
      affiliate: {
        total: affiliate.length,
        counts: countByClass(affiliate),
        excludedCommissionCredits: Number(creditCountRows[0]?.n ?? 0),
        rows: affiliate,
      },
    })
  } catch (error: any) {
    console.error('[Reconcile Paid] GET error:', error)
    return NextResponse.json({ error: 'Failed to build reconciliation report' }, { status: 500 })
  }
}
