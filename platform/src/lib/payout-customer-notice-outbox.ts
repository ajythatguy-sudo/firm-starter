import { sql } from '@vercel/postgres'
import { payoutReadWriteQuery } from '@/lib/payout-write-db'

import {
  ensureSchema,
  getPayoutDispatchPaymentAmounts,
  type PayoutRequest,
  type User,
} from '@/lib/db'
import {
  validatePayoutApprovalRecord,
  validatePayoutDenialBinding,
  type PayoutVerdictProvider,
} from '@/lib/payout-verdict-binding'
import { PAYOUT_EVALUATOR_REVISION } from '@/lib/payout-evaluator-revision'
import {
  resolveStrictPayoutProviderAttribution,
} from '@/lib/payout-provider-context'
import {
  sendPayoutApprovedEmail,
  sendPayoutRejectedEmail,
  sendPayoutSystemCorrectionEmail,
} from '@/lib/email'
import {
  formatPayoutDisplayId,
  issuePayoutCertForApprovedPayout,
} from '@/lib/issue-payout-cert'

export const MANUAL_ADMIN_DENIAL_REASON_CODE = 'manual_admin_denial'

export type PayoutCustomerNoticeType =
  | 'approved'
  | 'approved_external_manual'
  | 'rejected_generic'
  | 'system_correction'
export type PayoutCustomerNoticeStatus =
  | 'pending'
  | 'sending'
  | 'failed'
  | 'sent'
  | 'superseded'

export interface PayoutCustomerNoticeOutboxRow {
  id: number
  payoutRequestId: string
  evalGeneration: number
  noticeType: PayoutCustomerNoticeType
  status: PayoutCustomerNoticeStatus
  reasonCode: string | null
  customerMessage: string
  providerIdempotencyKey: string
  attempts: number
  claimedAt: string | null
  nextAttemptAt: string
  sentAt: string | null
  supersededAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

type NoticeDeliveryStats = {
  claimed: number
  sent: number
  failed: number
  superseded: number
}

type CurrentNoticeBinding = {
  payout: PayoutRequest
  user: Pick<User, 'id' | 'email' | 'name' | 'surname'> | null
  account: {
    provider: string | null
    externalAccountId: string | null
    volumetricaAccountId: string | null
    splitBasisAt: string | null
    createdAt: string | null
  } | null
  hasDispatchCommand: boolean
  hasPendingDispatchCommand: boolean
  manualAuthority: {
    authorityGeneration: number
    grossAmountCents: number
    netAmountCents: number
    traderShareBps: number
    authorityEvidenceSha256: string
  } | null
}

function iso(value: any): string | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function jsonValue(value: any): any {
  if (typeof value !== 'string') return value ?? null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function mapNoticeRow(row: any): PayoutCustomerNoticeOutboxRow {
  return {
    id: Number(row.id),
    payoutRequestId: String(row.payout_request_id),
    evalGeneration: Number(row.eval_generation),
    noticeType: row.notice_type as PayoutCustomerNoticeType,
    status: row.status as PayoutCustomerNoticeStatus,
    reasonCode: row.reason_code ?? null,
    customerMessage: String(row.customer_message ?? ''),
    providerIdempotencyKey: String(row.provider_idempotency_key),
    attempts: Number(row.attempts ?? 0),
    claimedAt: iso(row.claimed_at),
    nextAttemptAt: iso(row.next_attempt_at) ?? new Date(0).toISOString(),
    sentAt: iso(row.sent_at),
    supersededAt: iso(row.superseded_at),
    lastError: row.last_error ?? null,
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: iso(row.updated_at) ?? new Date(0).toISOString(),
  }
}

export async function claimPendingPayoutCustomerNotices(
  limit = 20,
): Promise<PayoutCustomerNoticeOutboxRow[]> {
  await ensureSchema()
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)))
  const { rows } = await payoutReadWriteQuery(
    `WITH candidates AS MATERIALIZED (
       SELECT notice.id
         FROM payout_customer_notice_outbox AS notice
        WHERE (
          notice.status IN ('pending', 'failed')
          OR (
            notice.status = 'sending'
            AND notice.claimed_at < NOW() - INTERVAL '10 minutes'
          )
        )
          AND notice.next_attempt_at <= NOW()
        ORDER BY notice.created_at ASC, notice.id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT $1
     ), claimed AS (
       UPDATE payout_customer_notice_outbox AS notice
          SET status = 'sending',
              attempts = notice.attempts + 1,
              claimed_at = NOW(),
              last_error = NULL,
              updated_at = NOW()
         FROM candidates
        WHERE notice.id = candidates.id
       RETURNING notice.*
     )
     SELECT * FROM claimed ORDER BY created_at ASC, id ASC`,
    [boundedLimit],
  )
  return rows.map(mapNoticeRow)
}

async function loadCurrentNoticeBinding(
  notice: PayoutCustomerNoticeOutboxRow,
): Promise<CurrentNoticeBinding | null> {
  const { rows } = await sql.query(
    `SELECT
       pr.id, pr.user_id, pr.account_id, pr.provider, pr.amount, pr.status,
       pr.payment_method, pr.payment_details, pr.trading_days, pr.winning_days,
       pr.tos_ack_version, pr.tos_ack_sha256, pr.tos_ack_snapshot,
       pr.admin_notes, pr.trade_data_snapshot, pr.reviewed_at, pr.paid_at,
       pr.ai_eval_status, pr.ai_eval_decision, pr.ai_eval_reason_code,
       pr.ai_eval_reasoning, pr.ai_eval_message, pr.ai_eval_flags,
       pr.ai_eval_evidence, pr.ai_eval_evaluated_at, pr.ai_eval_error,
       pr.ai_eval_attempts, pr.ai_eval_next_retry_at, pr.ai_eval_generation,
       pr.approval_mode, pr.manual_approval_generation,
       pr.created_at, pr.updated_at,
       u.id AS notice_user_id, u.email AS notice_user_email,
       u.name AS notice_user_name, u.surname AS notice_user_surname,
       a.id AS notice_account_id, a.provider AS notice_account_provider,
       a.external_account_id AS notice_account_external_id,
       a.volumetrica_account_id AS notice_account_volumetrica_id,
       a.split_basis_at AS notice_account_split_basis_at,
       a.created_at AS notice_account_created_at,
       EXISTS (
         SELECT 1
           FROM payout_action_commands AS command
          WHERE command.payout_request_id = pr.id
            AND command.eval_generation = $2
            AND command.action = 'dispatch_payment'
            AND command.status IN ('pending', 'applied')
       ) AS has_dispatch_command
       , EXISTS (
         SELECT 1
           FROM payout_action_commands AS pending_command
          WHERE pending_command.payout_request_id = pr.id
            AND pending_command.action = 'dispatch_payment'
            AND pending_command.status = 'pending'
       ) AS has_pending_dispatch_command
       , authority.authority_generation AS manual_authority_generation
       , authority.gross_amount_cents AS manual_gross_amount_cents
       , authority.net_amount_cents AS manual_net_amount_cents
       , authority.trader_share_bps AS manual_trader_share_bps
       , authority.authority_evidence_sha256 AS manual_authority_evidence_sha256
     FROM payout_requests AS pr
     LEFT JOIN users AS u ON u.id = pr.user_id
     LEFT JOIN accounts AS a ON a.id = pr.account_id
     LEFT JOIN payout_external_approval_authorities AS authority
       ON authority.payout_request_id = pr.id
      AND authority.authority_generation = $2
     WHERE pr.id = $1
     LIMIT 1`,
    [notice.payoutRequestId, notice.evalGeneration],
  )
  const row = rows[0]
  if (!row) return null

  const paymentDetails = row.payment_details == null
    ? ''
    : typeof row.payment_details === 'string'
      ? row.payment_details
      : JSON.stringify(row.payment_details)
  const payout: PayoutRequest = {
    id: String(row.id),
    oderId: '',
    userId: String(row.user_id),
    accountId: String(row.account_id),
    provider: row.provider ?? null,
    amount: Number(row.amount ?? 0),
    status: String(row.status),
    approvalMode: row.approval_mode ?? 'legacy',
    manualApprovalGeneration: Number(row.manual_approval_generation ?? 0),
    paymentMethod: String(row.payment_method ?? ''),
    paymentDetails,
    tosAckVersion: row.tos_ack_version ?? null,
    tosAckSha256: row.tos_ack_sha256 ?? null,
    tosAckSnapshot: jsonValue(row.tos_ack_snapshot),
    tradingDays: Number(row.trading_days ?? 0),
    winningDays: Number(row.winning_days ?? 0),
    adminNotes: row.admin_notes ?? null,
    tradeDataSnapshot: jsonValue(row.trade_data_snapshot),
    reviewedAt: iso(row.reviewed_at),
    paidAt: iso(row.paid_at),
    aiEvalStatus: row.ai_eval_status ?? null,
    aiEvalDecision: row.ai_eval_decision ?? null,
    aiEvalReasonCode: row.ai_eval_reason_code ?? null,
    aiEvalReasoning: row.ai_eval_reasoning ?? null,
    aiEvalMessage: row.ai_eval_message ?? null,
    aiEvalFlags: jsonValue(row.ai_eval_flags),
    aiEvalEvidence: jsonValue(row.ai_eval_evidence),
    aiEvalEvaluatedAt: iso(row.ai_eval_evaluated_at),
    aiEvalError: row.ai_eval_error ?? null,
    aiEvalAttempts: row.ai_eval_attempts == null
      ? null
      : Number(row.ai_eval_attempts),
    aiEvalNextRetryAt: iso(row.ai_eval_next_retry_at),
    aiEvalGeneration: row.ai_eval_generation == null
      ? null
      : Number(row.ai_eval_generation),
    createdAt: iso(row.created_at) ?? '',
    updatedAt: iso(row.updated_at) ?? '',
  }

  const user = row.notice_user_id
    ? {
        id: String(row.notice_user_id),
        email: String(row.notice_user_email ?? ''),
        name: String(row.notice_user_name ?? ''),
        surname: String(row.notice_user_surname ?? ''),
      }
    : null
  const account = row.notice_account_id
    ? {
        provider: row.notice_account_provider ?? null,
        externalAccountId: row.notice_account_external_id ?? null,
        volumetricaAccountId: row.notice_account_volumetrica_id ?? null,
        splitBasisAt: iso(row.notice_account_split_basis_at),
        createdAt: iso(row.notice_account_created_at),
      }
    : null
  return {
    payout,
    user,
    account,
    hasDispatchCommand: row.has_dispatch_command === true,
    hasPendingDispatchCommand: row.has_pending_dispatch_command === true,
    manualAuthority: row.manual_authority_generation == null
      ? null
      : {
          authorityGeneration: Number(row.manual_authority_generation),
          grossAmountCents: Number(row.manual_gross_amount_cents),
          netAmountCents: Number(row.manual_net_amount_cents),
          traderShareBps: Number(row.manual_trader_share_bps),
          authorityEvidenceSha256: String(row.manual_authority_evidence_sha256),
        },
  }
}

function currentMessageMatches(
  notice: PayoutCustomerNoticeOutboxRow,
  payout: PayoutRequest,
): boolean {
  return String(payout.aiEvalMessage ?? '').trim()
    === notice.customerMessage.trim()
}

export function validateCurrentNotice(
  notice: PayoutCustomerNoticeOutboxRow,
  binding: CurrentNoticeBinding,
): { ok: true } | { ok: false; reason: string } {
  const { payout, account } = binding
  if (notice.noticeType === 'approved_external_manual') {
    const authority = binding.manualAuthority
    if (
      payout.approvalMode !== 'external_manual'
      || Number(payout.manualApprovalGeneration ?? 0) !== notice.evalGeneration
      || !['approved', 'paid'].includes(String(payout.status))
      || !authority
      || authority.authorityGeneration !== notice.evalGeneration
      || !Number.isSafeInteger(authority.grossAmountCents)
      || !Number.isSafeInteger(authority.netAmountCents)
      || !Number.isSafeInteger(authority.traderShareBps)
      || authority.grossAmountCents <= 0
      || authority.netAmountCents <= 0
      || authority.traderShareBps <= 0
      || !/^[0-9a-f]{64}$/.test(authority.authorityEvidenceSha256)
      || binding.hasPendingDispatchCommand
    ) {
      return {
        ok: false,
        reason: 'external-manual approval no longer matches its immutable authority record',
      }
    }
    return { ok: true }
  }

  if (notice.reasonCode === MANUAL_ADMIN_DENIAL_REASON_CODE) {
    if (payout.status !== 'rejected') {
      return { ok: false, reason: 'manual denial is no longer a rejection' }
    }

    if (String(payout.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed') {
      return { ok: false, reason: 'fraud-confirmed denials are not customer-notified' }
    }
    if (!notice.customerMessage.trim()) {
      return { ok: false, reason: 'manual denial customer message is empty' }
    }
    const manualAttribution = resolveStrictPayoutProviderAttribution(payout, account)
    if (manualAttribution.kind !== 'resolved' || manualAttribution.provider === 'tradesea') {
      return { ok: false, reason: 'manual denial provider binding is unresolved' }
    }
    return { ok: true }
  }

  if (Number(payout.aiEvalGeneration) !== notice.evalGeneration) {
    return { ok: false, reason: 'evaluator generation changed' }
  }
  if (!currentMessageMatches(notice, payout)) {
    return { ok: false, reason: 'customer message no longer matches the terminal evaluator row' }
  }

  if (notice.noticeType === 'approved') {
    const approval = validatePayoutApprovalRecord({
      payout,
      expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
      allowedStatuses: ['approved', 'paid'],
    })
    if (!approval.ok) return { ok: false, reason: approval.reason }
    if (!binding.hasDispatchCommand) {
      return {
        ok: false,
        reason: 'same-generation durable dispatch command is missing or superseded',
      }
    }
    return { ok: true }
  }

  if (notice.noticeType === 'system_correction') {
    const evidence = payout.aiEvalEvidence as any
    const allowedReasonCodes = new Set([
      'system_remediation_missing_snapshot',
      'system_remediation_missing_payment_terms',
    ])
    if (
      !['pending', 'awaiting_kyc'].includes(String(payout.status))
      || payout.aiEvalStatus !== 'remediation'
      || payout.aiEvalDecision != null
      || !allowedReasonCodes.has(String(payout.aiEvalReasonCode ?? ''))
      || evidence?.adjudication?.authority !== 'system_remediation'
      || evidence?.remediation?.owner !== 'PILOT'
      || binding.hasDispatchCommand
    ) {
      return {
        ok: false,
        reason: 'payout row is no longer the same firm-owned correction state',
      }
    }
    return notice.reasonCode === payout.aiEvalReasonCode
      ? { ok: true }
      : { ok: false, reason: 'system-correction reason code changed' }
  }

  if (
    payout.status !== 'rejected'
    || payout.aiEvalStatus !== 'complete'
    || String(payout.aiEvalDecision ?? '').toUpperCase() !== 'DENY'
    || String(payout.aiEvalReasonCode ?? '').toLowerCase() === 'fraud_confirmed'
  ) {
    return { ok: false, reason: 'payout row is no longer an ordinary terminal denial' }
  }
  if (
    !notice.reasonCode
    || notice.reasonCode !== String(payout.aiEvalReasonCode ?? '')
  ) {
    return { ok: false, reason: 'denial reason code changed' }
  }
  if (!notice.customerMessage.trim()) {
    return { ok: false, reason: 'ordinary denial customer message is empty' }
  }

  const attribution = resolveStrictPayoutProviderAttribution(payout, account)
  if (
    attribution.kind !== 'resolved'
    || attribution.provider === 'tradesea'
  ) {
    return { ok: false, reason: 'terminal denial provider binding is unresolved' }
  }
  const denial = validatePayoutDenialBinding({
    evidence: payout.aiEvalEvidence,
    expectedPayoutId: payout.id,
    expectedUserId: payout.userId,
    expectedAccountId: payout.accountId,
    expectedRequestCreatedAt: payout.createdAt,
    expectedProvider: attribution.provider as PayoutVerdictProvider,
    expectedEvalGeneration: notice.evalGeneration,
    expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
  })
  return denial.ok ? { ok: true } : { ok: false, reason: denial.reason }
}

async function markNoticeSent(
  notice: PayoutCustomerNoticeOutboxRow,
): Promise<boolean> {
  const result = await payoutReadWriteQuery(
    `UPDATE payout_customer_notice_outbox
        SET status = 'sent',
            sent_at = NOW(),
            claimed_at = NULL,
            last_error = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [notice.id, notice.attempts],
  )
  return (result.rowCount ?? 0) > 0
}

async function markNoticeSuperseded(
  notice: PayoutCustomerNoticeOutboxRow,
  reason: string,
): Promise<boolean> {
  const result = await payoutReadWriteQuery(
    `UPDATE payout_customer_notice_outbox
        SET status = 'superseded',
            superseded_at = NOW(),
            claimed_at = NULL,
            last_error = $3,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [notice.id, notice.attempts, reason.slice(0, 1000)],
  )
  const superseded = (result.rowCount ?? 0) > 0
  if (superseded) {

    try {
      const { sendOpsAlert } = await import('@/lib/ops-alert')
      await sendOpsAlert({
        key: `payout-notice-superseded:${notice.id}`,
        title: `Payout ${notice.noticeType} notice superseded without sending`,
        body:
          'A customer notice was discarded before delivery. The trader was NOT '
          + 'told. Superseding is never self-healing — the notice will not retry.',
        context: {
          payoutRequestId: notice.payoutRequestId,
          noticeType: notice.noticeType,
          evalGeneration: notice.evalGeneration,
          reason,
        },
      })
    } catch {

    }
  }
  return superseded
}

async function markNoticeFailed(
  notice: PayoutCustomerNoticeOutboxRow,
  error: string,
): Promise<boolean> {
  const delaySeconds = Math.min(
    6 * 60 * 60,
    30 * (2 ** Math.min(10, Math.max(0, notice.attempts - 1))),
  )
  const result = await payoutReadWriteQuery(
    `UPDATE payout_customer_notice_outbox
        SET status = 'failed',
            claimed_at = NULL,
            next_attempt_at = NOW() + ($3::integer * INTERVAL '1 second'),
            last_error = $4,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'sending'
        AND attempts = $2`,
    [notice.id, notice.attempts, delaySeconds, error.slice(0, 1000)],
  )
  return (result.rowCount ?? 0) > 0
}

async function deliverOneNotice(
  notice: PayoutCustomerNoticeOutboxRow,
): Promise<'sent' | 'failed' | 'superseded'> {
  let binding: CurrentNoticeBinding | null
  try {
    binding = await loadCurrentNoticeBinding(notice)
  } catch (error: any) {
    await markNoticeFailed(
      notice,
      `current payout lookup failed: ${error?.message ?? 'unknown error'}`,
    )
    return 'failed'
  }
  if (!binding) {
    await markNoticeSuperseded(notice, 'payout row no longer exists')
    return 'superseded'
  }

  const current = validateCurrentNotice(notice, binding)
  if (!current.ok) {
    await markNoticeSuperseded(notice, current.reason)
    return 'superseded'
  }
  if (!binding.user?.email) {
    await markNoticeFailed(notice, 'trader email address is missing')
    return 'failed'
  }

  let delivery: { success: boolean; error?: string }
  try {
    if (
      notice.noticeType === 'approved'
      || notice.noticeType === 'approved_external_manual'
    ) {
      const paymentAmounts = notice.noticeType === 'approved_external_manual'
        && binding.manualAuthority
        ? {
            grossAmountCents: binding.manualAuthority.grossAmountCents,
            netAmountCents: binding.manualAuthority.netAmountCents,
            traderShareBps: binding.manualAuthority.traderShareBps,
          }
        : await getPayoutDispatchPaymentAmounts(binding.payout.id)
      if (!paymentAmounts) {
        throw new Error(
          'same-generation immutable dispatch payment terms are unavailable',
        )
      }
      let certificate: {
        verificationToken: string
        payoutDisplayId: string
        local?: { amount: number; currency: string } | null
      } | null = null
      if (notice.noticeType === 'approved') {
        try {
          const issued = await issuePayoutCertForApprovedPayout({
            payout: binding.payout,
            user: binding.user,
          })
          if (issued.cert) {
            certificate = {
              verificationToken: issued.cert.verificationToken,
              payoutDisplayId: formatPayoutDisplayId(binding.payout.id),
              local: issued.localCurrency && issued.localAmount != null
                ? {
                    amount: issued.localAmount,
                    currency: issued.localCurrency,
                  }
                : null,
            }
          }
        } catch (error: any) {

          console.error(
            '[payout-customer-notice-outbox] approval certificate failed:',
            error?.message,
          )
        }
      }
      delivery = await sendPayoutApprovedEmail(
        binding.user.email,
        binding.user.name || 'trader',
        paymentAmounts,
        notice.customerMessage || null,
        certificate,
        notice.providerIdempotencyKey,
        notice.noticeType === 'approved_external_manual'
          ? 'external_manual'
          : 'automatic_release',
      )
    } else if (notice.noticeType === 'rejected_generic') {
      delivery = await sendPayoutRejectedEmail(
        binding.user.email,
        binding.user.name || 'trader',
        Number(binding.payout.amount),
        notice.customerMessage,
        notice.providerIdempotencyKey,
      )
    } else {
      delivery = await sendPayoutSystemCorrectionEmail(
        binding.user.email,
        binding.user.name || 'trader',
        Number(binding.payout.amount),
        notice.providerIdempotencyKey,
      )
    }
  } catch (error: any) {
    delivery = {
      success: false,
      error: error?.message ?? 'customer notice delivery threw',
    }
  }

  if (!delivery.success) {
    await markNoticeFailed(
      notice,
      delivery.error ?? 'email provider did not accept the customer notice',
    )
    return 'failed'
  }
  const recorded = await markNoticeSent(notice)
  return recorded ? 'sent' : 'failed'
}

export async function deliverPendingPayoutCustomerNotices(
  limit = 20,
): Promise<NoticeDeliveryStats> {
  const notices = await claimPendingPayoutCustomerNotices(limit)
  const stats: NoticeDeliveryStats = {
    claimed: notices.length,
    sent: 0,
    failed: 0,
    superseded: 0,
  }
  for (const notice of notices) {
    const outcome = await deliverOneNotice(notice)
    stats[outcome]++
  }
  return stats
}
