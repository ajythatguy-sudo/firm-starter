import crypto from 'node:crypto'

import { sql } from '@vercel/postgres'

import { ensureSchemaStrict, type RithmicBatchQueueRow } from '@/lib/db'
import {
  assertTradeseaReleaseCapability,
} from '@/lib/tradesea-release-policy'
import {
  TRADESEA_RESET_PLAN_VERSION,
  type TradeseaResetPlan,
} from '@/lib/tradesea-reset-plan'

export const TRADESEA_PAID_RESET_PROJECTION_KIND =
  'tradesea_paid_reset_v1' as const

export type TradeseaResetPurchaseState =
  | 'reserved'
  | 'charging'
  | 'capture_unknown'
  | 'captured'
  | 'fraud_held'
  | 'dispatching'
  | 'vendor_retryable'
  | 'vendor_submitted'
  | 'vendor_unknown'
  | 'vendor_rejected'
  | 'vendor_needs_review'
  | 'vendor_acknowledged'
  | 'vendor_acknowledged_held'
  | 'completed'
  | 'refund_pending'
  | 'refunding'
  | 'refund_unknown'
  | 'refund_review'
  | 'voided'
  | 'refunded'
  | 'confirmed_declined'
  | 'cancelled'

export interface TradeseaResetPurchaseIntent {
  id: string
  liveKey: string | null
  userId: string
  caseVendorGeneration: number
  accountId: string
  externalAccountId: string
  state: TradeseaResetPurchaseState
  accountSize: number
  accountType: 'evaluation' | 'funded'
  billingStyle: 'standard' | 'activation' | 'instant'
  accountStyle: 'track' | 'street'
  accountCreatedAt: string
  accountUpdatedAt: string
  resetGeneration: number
  eligibilityExpiresAt: string
  amountCents: number
  authnetRefId: string
  authnetTransId: string | null
  authnetEnvironment: 'sandbox' | 'production' | null
  chargeClaimId: string | null
  paymentId: string
  resetPlanVersion: number
  resetPlanSha256: string
  resetPlanCsvSha256: string
  resetPlanJson: Record<string, unknown>
  rithmicBatchId: string | null
  rithmicFilename: string | null
  rithmicOutgoingFileId: string | null
  rithmicExpectedSftpPath: string | null
  dispatchAttempts: number
  refundAttemptId: string | null
  refundKind: 'void' | 'refund' | null
  refundTransId: string | null
  refundRequiredAt: string | null
  refundUnknownAt: string | null
  capturedAt: string | null
  vendorSubmittedAt: string | null
  vendorAcknowledgedAt: string | null
  postconditionObservationId: string | null
  completedAt: string | null
  voidedAt: string | null
  refundedAt: string | null
  disputeState: 'none' | 'open' | 'won' | 'lost' | 'review'
  chargebackFamilyId: string | null
  chargebackObservedAt: string | null
  moneyReviewReason: string | null
  lastError: string | null
  rowVersion: number
  inserted?: boolean
}

export class TradeseaResetPurchaseError extends Error {
  constructor(
    readonly code:
      | 'not_eligible'
      | 'intent_collision'
      | 'state_conflict'
      | 'projection_invalid'
      | 'schema_not_ready',
    message: string,
  ) {
    super(message)
    this.name = 'TradeseaResetPurchaseError'
  }
}

export interface TradeseaResetPurchaseIdentity {
  intentId: string
  liveKey: string
  authnetRefId: string
  paymentId: string
}

export interface TradeseaResetNotDispatchedTransportProof {
  contract: 'rithmic_sftp_not_dispatched_v1'
  outgoingFileId: string
  batchId: string
  filename: string
  expectedSftpPath: string
  phase: 'connect' | 'prepare' | 'upload'
  renameAttempted: false
}

function iso(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value))
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : String(value)
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed
      }
    } catch {

    }
  }
  return {}
}

function mapIntent(row: any): TradeseaResetPurchaseIntent {
  return {
    id: String(row.id),
    liveKey: row.live_key == null ? null : String(row.live_key).trim(),
    userId: String(row.user_id),
    caseVendorGeneration: Number(row.case_vendor_generation),
    accountId: String(row.account_id),
    externalAccountId: String(row.external_account_id),
    state: String(row.state) as TradeseaResetPurchaseState,
    accountSize: Number(row.account_size),
    accountType: String(row.account_type) as 'evaluation' | 'funded',
    billingStyle: String(row.billing_style) as 'standard' | 'activation' | 'instant',
    accountStyle: String(row.account_style) as 'track' | 'street',
    accountCreatedAt: String(iso(row.account_created_at)),
    accountUpdatedAt: String(iso(row.account_updated_at)),
    resetGeneration: Number(row.reset_generation),
    eligibilityExpiresAt: String(iso(row.eligibility_expires_at)),
    amountCents: Number(row.amount_cents),
    authnetRefId: String(row.authnet_ref_id),
    authnetTransId:
      row.authnet_trans_id == null ? null : String(row.authnet_trans_id),
    authnetEnvironment:
      row.authnet_environment === 'sandbox'
      || row.authnet_environment === 'production'
        ? row.authnet_environment
        : null,
    chargeClaimId:
      row.charge_claim_id == null ? null : String(row.charge_claim_id),
    paymentId: String(row.payment_id),
    resetPlanVersion: Number(row.reset_plan_version),
    resetPlanSha256: String(row.reset_plan_sha256).trim(),
    resetPlanCsvSha256: String(row.reset_plan_csv_sha256).trim(),
    resetPlanJson: jsonObject(row.reset_plan_json),
    rithmicBatchId:
      row.rithmic_batch_id == null ? null : String(row.rithmic_batch_id),
    rithmicFilename:
      row.rithmic_filename == null ? null : String(row.rithmic_filename),
    rithmicOutgoingFileId:
      row.rithmic_outgoing_file_id == null
        ? null
        : String(row.rithmic_outgoing_file_id),
    rithmicExpectedSftpPath:
      row.rithmic_expected_sftp_path == null
        ? null
        : String(row.rithmic_expected_sftp_path),
    dispatchAttempts: Number(row.dispatch_attempts ?? 0),
    refundAttemptId:
      row.refund_attempt_id == null ? null : String(row.refund_attempt_id),
    refundKind:
      row.refund_kind === 'void' || row.refund_kind === 'refund'
        ? row.refund_kind
        : null,
    refundTransId:
      row.refund_trans_id == null ? null : String(row.refund_trans_id),
    refundRequiredAt: iso(row.refund_required_at),
    refundUnknownAt: iso(row.refund_unknown_at),
    capturedAt: iso(row.captured_at),
    vendorSubmittedAt: iso(row.vendor_submitted_at),
    vendorAcknowledgedAt: iso(row.vendor_acknowledged_at),
    postconditionObservationId:
      row.postcondition_observation_id == null
        ? null
        : String(row.postcondition_observation_id),
    completedAt: iso(row.completed_at),
    voidedAt: iso(row.voided_at),
    refundedAt: iso(row.refunded_at),
    disputeState: (
      ['none', 'open', 'won', 'lost', 'review'].includes(
        String(row.dispute_state),
      )
        ? String(row.dispute_state)
        : 'none'
    ) as TradeseaResetPurchaseIntent['disputeState'],
    chargebackFamilyId:
      row.chargeback_family_id == null
        ? null
        : String(row.chargeback_family_id),
    chargebackObservedAt: iso(row.chargeback_observed_at),
    moneyReviewReason:
      row.money_review_reason == null
        ? null
        : String(row.money_review_reason),
    lastError: row.last_error == null ? null : String(row.last_error),
    rowVersion: Number(row.row_version ?? 1),
    inserted: row.inserted === true,
  }
}

function resetLiveKey(accountId: string, resetGeneration: number): string {
  return crypto
    .createHash('sha256')
    .update(`tradesea-reset-v1|${accountId}|${resetGeneration}`, 'utf8')
    .digest('hex')
}

export function generateTradeseaResetPurchaseIdentity(input: {
  accountId: string
  resetGeneration: number
}): TradeseaResetPurchaseIdentity {
  const entropy = crypto.randomBytes(12).toString('hex')
  const intentId = `tsr_${entropy}`
  return {
    intentId,
    liveKey: resetLiveKey(input.accountId, input.resetGeneration),

    authnetRefId: `rs${crypto.randomBytes(9).toString('hex')}`,
    paymentId: `pay_${intentId}`,
  }
}

function planSnapshot(plan: TradeseaResetPlan): Record<string, unknown> {
  return {
    version: plan.version,
    sha256: plan.sha256,
    csvSha256: plan.csvSha256,
    sizeKey: plan.sizeKey,
    startingBalance: plan.startingBalance,
    maxDrawdown: plan.maxDrawdown,
    drawdownMode: plan.drawdownMode,
    drawdownResetValue: plan.drawdownResetValue,
    ops: plan.ops.map(op => ({
      op: op.op,
      fields: op.fields.map(field => field ?? null),
      ...(op.minCells == null ? {} : { minCells: op.minCells }),
    })),
  }
}

function sameIso(left: string, right: string): boolean {
  return new Date(left).getTime() === new Date(right).getTime()
}

function assertSameReservation(
  intent: TradeseaResetPurchaseIntent,
  input: ReserveTradeseaResetPurchaseInput,
): void {
  const immutableMatch =
    intent.userId === input.userId
    && intent.accountId === input.accountId
    && intent.externalAccountId === input.externalAccountId
    && intent.accountSize === input.accountSize
    && intent.accountType === input.accountType
    && intent.billingStyle === input.billingStyle
    && intent.accountStyle === input.accountStyle
    && sameIso(intent.accountCreatedAt, input.accountCreatedAt)
    && sameIso(intent.accountUpdatedAt, input.accountUpdatedAt)
    && intent.resetGeneration === input.resetGeneration
    && sameIso(intent.eligibilityExpiresAt, input.eligibilityExpiresAt)
    && intent.amountCents === input.amountCents
    && intent.resetPlanVersion === input.plan.version
    && intent.resetPlanSha256 === input.plan.sha256
    && intent.resetPlanCsvSha256 === input.plan.csvSha256

  if (!immutableMatch) {
    throw new TradeseaResetPurchaseError(
      'intent_collision',
      'An existing TradeSea reset intent has a different immutable quote or account generation.',
    )
  }
}

export interface ReserveTradeseaResetPurchaseInput {
  identity: TradeseaResetPurchaseIdentity
  userId: string
  accountId: string
  externalAccountId: string
  accountSize: number
  accountType: 'evaluation' | 'funded'
  billingStyle: 'standard' | 'activation' | 'instant'
  accountStyle: 'track' | 'street'
  accountCreatedAt: string
  accountUpdatedAt: string
  resetGeneration: number
  eligibilityExpiresAt: string
  amountCents: number
  plan: TradeseaResetPlan
}

export async function reserveTradeseaResetPurchase(
  input: ReserveTradeseaResetPurchaseInput,
): Promise<TradeseaResetPurchaseIntent> {
  assertTradeseaReleaseCapability('reset_purchase')
  await ensureSchemaStrict()

  if (
    input.identity.liveKey
      !== resetLiveKey(input.accountId, input.resetGeneration)
    || input.plan.version !== TRADESEA_RESET_PLAN_VERSION
    || input.plan.startingBalance !== input.accountSize
    || !/^[0-9a-f]{64}$/.test(input.plan.sha256)
    || !/^[0-9a-f]{64}$/.test(input.plan.csvSha256)
    || !Number.isInteger(input.amountCents)
    || input.amountCents <= 0
  ) {
    throw new TradeseaResetPurchaseError(
      'intent_collision',
      'The TradeSea reset identity or immutable plan is invalid.',
    )
  }

  const snapshot = planSnapshot(input.plan)
  const { rows } = await sql.query(
    `WITH locked_owner AS MATERIALIZED (
     SELECT owner.id
              , COALESCE(owner.case_vendor_generation, 0)
                  AS case_vendor_generation
         FROM users AS owner
        WHERE owner.id = $5
          AND owner.case_frozen_at IS NULL
          AND owner.case_unfreeze_token IS NULL
          AND COALESCE(owner.purchase_blocked, FALSE) IS FALSE
          AND COALESCE(owner.awareness_flag, FALSE) IS FALSE
        FOR UPDATE
     ),
     eligible_account AS MATERIALIZED (
       SELECT account.id, owner.case_vendor_generation
         FROM accounts AS account
         JOIN locked_owner AS owner ON owner.id = account.user_id
        WHERE account.id = $6
          AND LOWER(BTRIM(COALESCE(account.provider, ''))) = 'tradesea'
          AND account.external_account_id = $7
          AND account.status = 'failed'
          AND account.account_size = $8
          AND account.account_type = $9
          AND COALESCE(account.billing_style, 'standard') = $10
          AND COALESCE(account.account_style, 'track') = $11

          AND date_trunc('milliseconds', account.created_at)
                AT TIME ZONE 'UTC' = $12::timestamptz
          AND date_trunc('milliseconds', account.updated_at)
                AT TIME ZONE 'UTC' = $13::timestamptz
          AND COALESCE(account.reset_count, 0) = $14
          AND date_trunc(
                'milliseconds',
                account.reset_eligible_until
              ) = $15::timestamptz
          AND account.reset_eligible_until > NOW()
        FOR UPDATE OF account
     ),
     inserted_intent AS (
       INSERT INTO tradesea_reset_purchase_intents (
         id, live_key, user_id, case_vendor_generation,
         account_id, external_account_id,
         account_size, account_type, billing_style, account_style,
         account_created_at, account_updated_at, reset_generation,
         eligibility_expires_at, amount_cents, currency, authnet_ref_id,
         payment_id, reset_plan_version, reset_plan_sha256,
         reset_plan_csv_sha256, reset_plan_json
       )
       SELECT
         $1, $2, $5, eligible_account.case_vendor_generation, $6, $7,
         $8, $9, $10, $11,
         $12::timestamptz, $13::timestamptz, $14,
         $15::timestamptz, $16, 'usd', $3,
         $4, $17, $18, $19, $20::jsonb
         FROM eligible_account
       ON CONFLICT DO NOTHING
       RETURNING *, TRUE AS inserted
     )
     SELECT * FROM inserted_intent
     UNION ALL
     SELECT existing.*, FALSE AS inserted
       FROM tradesea_reset_purchase_intents AS existing
       JOIN eligible_account AS eligible
         ON eligible.id = existing.account_id
        AND eligible.case_vendor_generation = existing.case_vendor_generation
      WHERE existing.live_key = $2
        AND NOT EXISTS (SELECT 1 FROM inserted_intent)
     LIMIT 1`,
    [
      input.identity.intentId,
      input.identity.liveKey,
      input.identity.authnetRefId,
      input.identity.paymentId,
      input.userId,
      input.accountId,
      input.externalAccountId,
      input.accountSize,
      input.accountType,
      input.billingStyle,
      input.accountStyle,
      input.accountCreatedAt,
      input.accountUpdatedAt,
      input.resetGeneration,
      input.eligibilityExpiresAt,
      input.amountCents,
      input.plan.version,
      input.plan.sha256,
      input.plan.csvSha256,
      JSON.stringify(snapshot),
    ],
  )

  let row = rows[0]
  if (!row) {
    const converged = await sql.query(
      `SELECT existing.*, FALSE AS inserted
         FROM tradesea_reset_purchase_intents AS existing
         JOIN users AS owner ON owner.id = existing.user_id
         JOIN accounts AS account
           ON account.id = existing.account_id
          AND account.user_id = existing.user_id
        WHERE existing.live_key = $1
          AND existing.user_id = $2
          AND existing.account_id = $3
          AND owner.case_frozen_at IS NULL
          AND owner.case_unfreeze_token IS NULL
          AND COALESCE(owner.purchase_blocked, FALSE) IS FALSE
          AND COALESCE(owner.awareness_flag, FALSE) IS FALSE
          AND COALESCE(owner.case_vendor_generation, 0) =
                existing.case_vendor_generation
          AND LOWER(BTRIM(COALESCE(account.provider, ''))) = 'tradesea'
          AND account.external_account_id = $4
          AND account.status = 'failed'
          AND account.account_size = $5
          AND account.account_type = $6
          AND COALESCE(account.billing_style, 'standard') = $7
          AND COALESCE(account.account_style, 'track') = $8
          AND date_trunc('milliseconds', account.created_at)
                AT TIME ZONE 'UTC' = $9::timestamptz
          AND date_trunc('milliseconds', account.updated_at)
                AT TIME ZONE 'UTC' = $10::timestamptz
          AND COALESCE(account.reset_count, 0) = $11
          AND date_trunc(
                'milliseconds',
                account.reset_eligible_until
              ) = $12::timestamptz
          AND account.reset_eligible_until > NOW()
        LIMIT 1`,
      [
        input.identity.liveKey,
        input.userId,
        input.accountId,
        input.externalAccountId,
        input.accountSize,
        input.accountType,
        input.billingStyle,
        input.accountStyle,
        input.accountCreatedAt,
        input.accountUpdatedAt,
        input.resetGeneration,
        input.eligibilityExpiresAt,
      ],
    )
    row = converged.rows[0]
  }
  if (!row) {
    throw new TradeseaResetPurchaseError(
      'not_eligible',
      'The account or owner is no longer eligible for this TradeSea reset.',
    )
  }
  const intent = mapIntent(row)
  assertSameReservation(intent, input)
  return intent
}

export async function getTradeseaResetPurchaseIntent(
  intentId: string,
): Promise<TradeseaResetPurchaseIntent | null> {
  const { rows } = await sql.query(
    `SELECT * FROM tradesea_reset_purchase_intents WHERE id = $1 LIMIT 1`,
    [intentId],
  )
  return rows[0] ? mapIntent(rows[0]) : null
}

export async function recordTradeseaResetConfirmedDecline(input: {
  intentId: string
  claimId: string
  reason: string
}): Promise<boolean> {
  const { rows } = await sql.query(
    `UPDATE tradesea_reset_purchase_intents
        SET state = 'confirmed_declined',
            live_key = NULL,
            last_error = $3,
            row_version = row_version + 1,
            updated_at = NOW()
      WHERE id = $1
        AND state = 'charging'
        AND charge_claim_id = $2
        AND authnet_trans_id IS NULL
      RETURNING id`,
    [input.intentId, input.claimId, input.reason.slice(0, 2_000)],
  )
  return Boolean(rows[0])
}

export async function recordTradeseaResetCaptureUnknown(input: {
  intentId: string
  claimId: string
  reason: string
}): Promise<boolean> {
  const { rows } = await sql.query(
    `UPDATE tradesea_reset_purchase_intents
        SET state = 'capture_unknown',
            last_error = $3,
            row_version = row_version + 1,
            updated_at = NOW()
      WHERE id = $1
        AND state = 'charging'
        AND charge_claim_id = $2
        AND authnet_trans_id IS NULL
      RETURNING id`,
    [input.intentId, input.claimId, input.reason.slice(0, 2_000)],
  )
  return Boolean(rows[0])
}

export async function acceptTradeseaResetCapture(input: {
  intentId: string
  claimId: string
  authnetTransId: string
  amountCents: number
}): Promise<TradeseaResetPurchaseIntent> {
  await ensureSchemaStrict()
  const intentId = String(input.intentId ?? '').trim()
  const claimId = String(input.claimId ?? '').trim()
  const authnetTransId = String(input.authnetTransId ?? '').trim()
  if (!intentId || intentId.length > 50) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The TradeSea reset intent identity is invalid.',
    )
  }
  if (!claimId || claimId.length > 100) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The TradeSea reset charge claim identity is invalid.',
    )
  }
  if (!authnetTransId || authnetTransId.length > 64) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The Authorize.net capture transaction identity is invalid.',
    )
  }
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The TradeSea reset capture amount is invalid.',
    )
  }
  const { rows } = await sql.query(
    `WITH locked_owner AS MATERIALIZED (
       SELECT owner.id,
              owner.case_frozen_at,
              owner.case_unfreeze_token,
              COALESCE(owner.purchase_blocked, FALSE) AS purchase_blocked,
              COALESCE(owner.awareness_flag, FALSE) AS awareness_flag,
              COALESCE(owner.case_vendor_generation, 0)
                AS case_vendor_generation
         FROM tradesea_reset_purchase_intents AS intent
         JOIN users AS owner ON owner.id = intent.user_id
        WHERE intent.id = $1
        FOR UPDATE OF owner
     ),
     locked_account AS MATERIALIZED (
       SELECT account.*
         FROM tradesea_reset_purchase_intents AS intent
         JOIN accounts AS account
           ON account.id = intent.account_id
          AND account.user_id = intent.user_id
        WHERE intent.id = $1
        FOR UPDATE OF account
     ),
     exact_intent AS MATERIALIZED (
       SELECT intent.*,
              CASE
                WHEN owner.case_frozen_at IS NULL
                  AND owner.case_unfreeze_token IS NULL
                  AND owner.purchase_blocked IS FALSE
                  AND owner.awareness_flag IS FALSE
                  AND owner.case_vendor_generation =
                        intent.case_vendor_generation
                  AND account.id = intent.account_id
                  AND LOWER(BTRIM(COALESCE(account.provider, ''))) =
                        'tradesea'
                  AND account.external_account_id =
                        intent.external_account_id
                  AND account.status = 'failed'
                  AND account.account_size = intent.account_size
                  AND account.account_type = intent.account_type
                  AND COALESCE(account.billing_style, 'standard') =
                        intent.billing_style
                  AND COALESCE(account.account_style, 'track') =
                        intent.account_style
                  AND COALESCE(account.reset_count, 0) =
                        intent.reset_generation
                THEN 'captured'
                ELSE 'fraud_held'
              END AS next_state
         FROM tradesea_reset_purchase_intents AS intent
         JOIN locked_owner AS owner ON owner.id = intent.user_id
         LEFT JOIN locked_account AS account ON TRUE
        WHERE intent.id = $1
          AND intent.state IN ('charging', 'capture_unknown')
          AND intent.charge_claim_id = $2
          AND intent.amount_cents = $4
          AND intent.authnet_trans_id IS NULL
        FOR UPDATE OF intent
     ),
     exact_payment AS (
       INSERT INTO payments (
         id,
         order_id,
         user_id,
         account_id,
         amount,
         currency,
         status,
         payment_type,
         created_at,
         updated_at,
         provider,
         authnet_ref_id,
         authnet_trans_id
       )
       SELECT
         exact.payment_id,
         exact.authnet_ref_id,
         exact.user_id,
         exact.account_id,
         exact.amount_cents,
         exact.currency,
         'captured',
         'eval_reset',
         NOW() AT TIME ZONE 'UTC',
         NOW() AT TIME ZONE 'UTC',
         'tradesea',
         exact.authnet_ref_id,
         $3
       FROM exact_intent AS exact
       ON CONFLICT (id) DO UPDATE
         SET updated_at = payments.updated_at
       WHERE payments.order_id = EXCLUDED.order_id
         AND payments.user_id = EXCLUDED.user_id
         AND payments.account_id = EXCLUDED.account_id
         AND payments.amount = EXCLUDED.amount
         AND LOWER(COALESCE(payments.currency, '')) =
               LOWER(EXCLUDED.currency)
         AND payments.status = 'captured'
         AND payments.payment_type = 'eval_reset'
         AND LOWER(BTRIM(COALESCE(payments.provider, ''))) = 'tradesea'
         AND payments.authnet_ref_id = EXCLUDED.authnet_ref_id
         AND payments.authnet_trans_id = EXCLUDED.authnet_trans_id
       RETURNING id
     )
     UPDATE tradesea_reset_purchase_intents AS intent
        SET state = exact.next_state,
            authnet_trans_id = $3,
            captured_at = NOW(),
            refund_required_at = CASE
              WHEN exact.next_state = 'fraud_held'
                THEN COALESCE(intent.refund_required_at, NOW())
              ELSE intent.refund_required_at
            END,
            money_review_reason = CASE
              WHEN exact.next_state = 'fraud_held'
                THEN 'Capture recorded under changed owner/account authority; exact review required before refund.'
              ELSE NULL
            END,
            last_error = CASE
              WHEN exact.next_state = 'fraud_held'
                THEN 'Capture recorded under changed owner/account authority; refund review required.'
              ELSE NULL
            END,
            row_version = intent.row_version + 1,
            updated_at = NOW()
       FROM exact_intent AS exact
      WHERE intent.id = exact.id
        AND EXISTS (
          SELECT 1
            FROM exact_payment
           WHERE exact_payment.id = exact.payment_id
        )
      RETURNING intent.*`,
    [
      intentId,
      claimId,
      authnetTransId,
      input.amountCents,
    ],
  )
  if (rows[0]) return mapIntent(rows[0])

  const converged = await sql.query(
    `SELECT intent.*
       FROM tradesea_reset_purchase_intents AS intent
       JOIN payments AS payment
         ON payment.id = intent.payment_id
        AND payment.order_id = intent.authnet_ref_id
        AND payment.user_id = intent.user_id
        AND payment.account_id = intent.account_id
        AND payment.amount = intent.amount_cents
        AND LOWER(COALESCE(payment.currency, '')) =
              LOWER(intent.currency)
        AND payment.status = 'captured'
        AND payment.payment_type = 'eval_reset'
        AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
        AND payment.authnet_ref_id = intent.authnet_ref_id
        AND payment.authnet_trans_id = intent.authnet_trans_id
      WHERE intent.id = $1
        AND intent.state IN ('captured', 'fraud_held')
        AND intent.charge_claim_id = $2
        AND intent.authnet_trans_id = $3
        AND intent.amount_cents = $4
        AND intent.captured_at IS NOT NULL`,
    [
      intentId,
      claimId,
      authnetTransId,
      input.amountCents,
    ],
  )
  if (converged.rows[0]) return mapIntent(converged.rows[0])

  throw new TradeseaResetPurchaseError(
    'state_conflict',
    'The captured TradeSea reset could not bind to its exact charge claim.',
  )
}

export function paidResetAcknowledgementProjection(
  intent: TradeseaResetPurchaseIntent,
): Record<string, unknown> {
  return {
    kind: TRADESEA_PAID_RESET_PROJECTION_KIND,
    intentId: intent.id,
    accountId: intent.accountId,
    externalAccountId: intent.externalAccountId,
    resetGeneration: intent.resetGeneration,
    resetPlanVersion: intent.resetPlanVersion,
    resetPlanSha256: intent.resetPlanSha256,
    resetPlanCsvSha256: intent.resetPlanCsvSha256,
    authnetTransId: intent.authnetTransId,
  }
}

export async function bindTradeseaResetBatch(input: {
  intentId: string
  batchId: string
  outgoingFileId: string
  filename: string
  expectedSftpPath: string
  expectedPlanSha256: string
  expectedCsvSha256: string
}): Promise<void> {
  await ensureSchemaStrict()
  const { rows } = await sql.query(
    `WITH locked_owner AS MATERIALIZED (
       SELECT owner.id,
              COALESCE(owner.case_vendor_generation, 0)
                AS case_vendor_generation
         FROM tradesea_reset_purchase_intents AS intent
         JOIN users AS owner ON owner.id = intent.user_id
        WHERE intent.id = $1
          AND owner.case_frozen_at IS NULL
          AND owner.case_unfreeze_token IS NULL
          AND COALESCE(owner.purchase_blocked, FALSE) IS FALSE
          AND COALESCE(owner.awareness_flag, FALSE) IS FALSE
          AND COALESCE(owner.case_vendor_generation, 0) =
                intent.case_vendor_generation
        FOR UPDATE OF owner
     ),
     exact_account AS MATERIALIZED (
       SELECT account.id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN locked_owner AS owner ON owner.id = intent.user_id
         JOIN accounts AS account
           ON account.id = intent.account_id
          AND account.user_id = intent.user_id
        WHERE intent.id = $1
          AND LOWER(BTRIM(COALESCE(account.provider, ''))) = 'tradesea'
          AND account.external_account_id = intent.external_account_id
          AND account.status = 'failed'
          AND account.account_size = intent.account_size
          AND account.account_type = intent.account_type
          AND COALESCE(account.billing_style, 'standard') =
                intent.billing_style
          AND COALESCE(account.account_style, 'track') =
                intent.account_style
          AND date_trunc('milliseconds', account.created_at)
                AT TIME ZONE 'UTC' =
                intent.account_created_at
          AND date_trunc('milliseconds', account.updated_at)
                AT TIME ZONE 'UTC' =
                intent.account_updated_at
          AND COALESCE(account.reset_count, 0) = intent.reset_generation
          AND date_trunc(
                'milliseconds',
                account.reset_eligible_until
              ) = intent.eligibility_expires_at

          AND intent.captured_at IS NOT NULL
          AND intent.captured_at <= intent.eligibility_expires_at
        FOR UPDATE OF account
     ),
     exact_money AS MATERIALIZED (
       SELECT intent.id AS intent_id,
              payment.id AS payment_id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN exact_account AS account ON account.id = intent.account_id
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'captured'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
          AND intent.state IN ('captured', 'vendor_retryable')
          AND intent.dispute_state = 'none'
          AND intent.chargeback_family_id IS NULL
          AND intent.chargeback_observed_at IS NULL
          AND intent.refund_required_at IS NULL
          AND intent.refund_attempt_id IS NULL
          AND intent.refund_kind IS NULL
          AND intent.refund_trans_id IS NULL
          AND intent.refund_unknown_at IS NULL
          AND intent.voided_at IS NULL
          AND intent.refunded_at IS NULL
          AND intent.money_review_reason IS NULL
          AND intent.authnet_trans_id IS NOT NULL
          AND BTRIM(intent.authnet_trans_id) <> ''
          AND intent.captured_at IS NOT NULL
          AND intent.rithmic_batch_id IS NULL
        FOR UPDATE OF intent, payment
     ),
     exact_transport AS MATERIALIZED (
       SELECT queue.id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN exact_account AS account ON account.id = intent.account_id
         JOIN exact_money AS money ON money.intent_id = intent.id
         JOIN rithmic_batch_queue AS queue ON queue.id = $2
         JOIN rithmic_outgoing_files AS outgoing ON outgoing.id = $3
        WHERE intent.id = $1
          AND queue.status = 'pending'
          AND queue.submitted_filename IS NULL
          AND queue.submitted_at IS NULL
          AND queue.op_type = 'paid_reset'
          AND queue.account_id = intent.account_id
          AND queue.user_id = intent.user_id
          AND queue.payload_json ->> 'releaseCapability' = 'reset_purchase'
          AND queue.payload_json ->> 'filename' = $4
          AND queue.payload_json ->> 'externalAccountId' =
                intent.external_account_id
          AND queue.payload_json ->> 'csvSha256' = $7
          AND queue.payload_json #>>
                '{acknowledgementProjection,kind}' =
                '${TRADESEA_PAID_RESET_PROJECTION_KIND}'
          AND queue.payload_json #>>
                '{acknowledgementProjection,intentId}' = intent.id
          AND queue.payload_json #>>
                '{acknowledgementProjection,accountId}' = intent.account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,externalAccountId}' =
                intent.external_account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetGeneration}' =
                intent.reset_generation::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanVersion}' =
                intent.reset_plan_version::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanSha256}' = $6
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanCsvSha256}' = $7
          AND queue.payload_json #>>
                '{acknowledgementProjection,authnetTransId}' =
                intent.authnet_trans_id
          AND outgoing.filename = $4
          AND outgoing.sftp_path = $5
          AND outgoing.ack_state = 'in_flight'
          AND BTRIM(outgoing.content_sha256) = $7
          AND outgoing.row_count = CASE
                WHEN JSONB_TYPEOF(intent.reset_plan_json -> 'ops') = 'array'
                  THEN JSONB_ARRAY_LENGTH(intent.reset_plan_json -> 'ops')
                ELSE -1
              END
        FOR UPDATE OF queue, outgoing
     )
     UPDATE tradesea_reset_purchase_intents AS intent
        SET state = 'dispatching',
            rithmic_batch_id = $2,
            rithmic_outgoing_file_id = $3,
            rithmic_filename = $4,
            rithmic_expected_sftp_path = $5,
            dispatch_attempts = dispatch_attempts + 1,
            last_error = NULL,
            row_version = row_version + 1,
            updated_at = NOW()
       FROM exact_account AS account,
            exact_transport AS transport,
            exact_money AS money
      WHERE intent.id = $1
        AND account.id = intent.account_id
        AND transport.id = $2
        AND money.intent_id = intent.id
        AND intent.state IN ('captured', 'vendor_retryable')
        AND intent.dispute_state = 'none'
        AND intent.refund_required_at IS NULL
        AND intent.refund_attempt_id IS NULL
        AND intent.refund_kind IS NULL
        AND intent.refund_trans_id IS NULL
        AND intent.authnet_trans_id IS NOT NULL
        AND intent.reset_plan_sha256 = $6
        AND intent.reset_plan_csv_sha256 = $7
        AND intent.rithmic_batch_id IS NULL
      RETURNING intent.id`,
    [
      input.intentId,
      input.batchId,
      input.outgoingFileId,
      input.filename,
      input.expectedSftpPath,
      input.expectedPlanSha256,
      input.expectedCsvSha256,
    ],
  )
  if (!rows[0]) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      'The TradeSea reset batch could not reserve the exact captured intent.',
    )
  }
}

export async function markTradeseaResetBatchSubmitted(input: {
  intentId: string
  batchId: string
  filename: string
}): Promise<boolean> {
  const { rows } = await sql.query(
    `WITH transitioned AS (
       UPDATE tradesea_reset_purchase_intents
          SET state = 'vendor_submitted',
              vendor_submitted_at = NOW(),
              last_error = NULL,
              row_version = row_version + 1,
              updated_at = NOW()
        WHERE id = $1
          AND state IN ('dispatching', 'vendor_unknown')
          AND rithmic_batch_id = $2
          AND rithmic_filename = $3
        RETURNING id
     )
     SELECT id FROM transitioned
     UNION ALL
     SELECT existing.id
       FROM tradesea_reset_purchase_intents AS existing
      WHERE existing.id = $1
        AND existing.state = 'vendor_submitted'
        AND existing.rithmic_batch_id = $2
        AND existing.rithmic_filename = $3
        AND NOT EXISTS (SELECT 1 FROM transitioned)
     LIMIT 1`,
    [input.intentId, input.batchId, input.filename],
  )
  return Boolean(rows[0])
}

export async function recoverTradeseaResetPostRename(input: {
  intentId: string
  batchId: string
  filename: string
  evidence: 'coperations' | 'archive' | 'unprocessed'
}): Promise<boolean> {
  if (
    !input.intentId
    || !input.batchId
    || !/^[A-Za-z0-9.-]{1,200}$/.test(input.filename)
  ) {
    return false
  }
  const evidenceMessage =
    `Recovered exact paid-reset ${input.evidence} evidence after post-rename process interruption.`
  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT queue.id AS batch_id,
              intent.id AS intent_id,
              outgoing.id AS outgoing_file_id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN rithmic_batch_queue AS queue
           ON queue.id = intent.rithmic_batch_id
         JOIN rithmic_outgoing_files AS outgoing
           ON outgoing.id = intent.rithmic_outgoing_file_id
        WHERE intent.id = $1
          AND queue.id = $2
          AND queue.status IN ('pending', 'submitted')
          AND queue.op_type = 'paid_reset'
          AND queue.account_id = intent.account_id
          AND queue.user_id = intent.user_id
          AND queue.payload_json ->> 'releaseCapability' = 'reset_purchase'
          AND queue.payload_json ->> 'filename' = $3
          AND queue.payload_json ->> 'externalAccountId' =
                intent.external_account_id
          AND queue.payload_json ->> 'csvSha256' =
                BTRIM(intent.reset_plan_csv_sha256)
          AND queue.payload_json #>>
                '{acknowledgementProjection,kind}' =
                '${TRADESEA_PAID_RESET_PROJECTION_KIND}'
          AND queue.payload_json #>>
                '{acknowledgementProjection,intentId}' = intent.id
          AND queue.payload_json #>>
                '{acknowledgementProjection,accountId}' = intent.account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,externalAccountId}' =
                intent.external_account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetGeneration}' =
                intent.reset_generation::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanVersion}' =
                intent.reset_plan_version::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanSha256}' =
                BTRIM(intent.reset_plan_sha256)
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanCsvSha256}' =
                BTRIM(intent.reset_plan_csv_sha256)
          AND queue.payload_json #>>
                '{acknowledgementProjection,authnetTransId}' =
                intent.authnet_trans_id
          AND intent.rithmic_filename = $3
          AND intent.state IN (
            'dispatching', 'vendor_unknown', 'vendor_submitted'
          )
          AND outgoing.filename = intent.rithmic_filename
          AND outgoing.sftp_path = intent.rithmic_expected_sftp_path
          AND outgoing.ack_state IN (
            'in_flight', 'submitted', 'unknown_outcome'
          )
          AND BTRIM(outgoing.content_sha256) =
                BTRIM(intent.reset_plan_csv_sha256)
          AND outgoing.row_count = CASE
                WHEN JSONB_TYPEOF(intent.reset_plan_json -> 'ops') = 'array'
                  THEN JSONB_ARRAY_LENGTH(intent.reset_plan_json -> 'ops')
                ELSE -1
              END
        FOR UPDATE OF intent, queue, outgoing
     ),
     outgoing_transition AS (
       UPDATE rithmic_outgoing_files AS outgoing
          SET ack_state = 'submitted',
              last_polled_at = NOW(),
              last_error = LEFT($4, 1000)
         FROM exact
        WHERE outgoing.id = exact.outgoing_file_id
          AND outgoing.ack_state IN ('in_flight', 'unknown_outcome')
        RETURNING outgoing.id
     ),
     outgoing_ready AS MATERIALIZED (
       SELECT id FROM outgoing_transition
       UNION ALL
       SELECT outgoing.id
         FROM rithmic_outgoing_files AS outgoing
         JOIN exact ON exact.outgoing_file_id = outgoing.id
        WHERE outgoing.ack_state = 'submitted'
          AND NOT EXISTS (SELECT 1 FROM outgoing_transition)
     ),
     batch_transition AS (
       UPDATE rithmic_batch_queue AS queue
          SET status = 'submitted',
              submitted_at = COALESCE(queue.submitted_at, NOW()),
              submitted_filename = $3,
              attempts = CASE
                WHEN queue.status = 'pending' THEN queue.attempts + 1
                ELSE queue.attempts
              END,
              updated_at = NOW(),
              last_error = NULL
         FROM exact
        WHERE queue.id = exact.batch_id
          AND queue.status = 'pending'
          AND EXISTS (SELECT 1 FROM outgoing_ready)
        RETURNING queue.id
     ),
     batch_ready AS MATERIALIZED (
       SELECT id FROM batch_transition
       UNION ALL
       SELECT queue.id
         FROM rithmic_batch_queue AS queue
         JOIN exact ON exact.batch_id = queue.id
        WHERE queue.status = 'submitted'
          AND queue.submitted_filename = $3
          AND EXISTS (SELECT 1 FROM outgoing_ready)
          AND NOT EXISTS (SELECT 1 FROM batch_transition)
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'vendor_submitted',
              vendor_submitted_at =
                COALESCE(intent.vendor_submitted_at, NOW()),
              last_error = NULL,
              row_version = row_version + 1,
              updated_at = NOW()
         FROM exact
        WHERE intent.id = exact.intent_id
          AND intent.state IN ('dispatching', 'vendor_unknown')
          AND EXISTS (SELECT 1 FROM outgoing_ready)
          AND EXISTS (SELECT 1 FROM batch_ready)
        RETURNING intent.id
     ),
     intent_ready AS (
       SELECT id FROM intent_transition
       UNION ALL
       SELECT intent.id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN exact ON exact.intent_id = intent.id
        WHERE intent.state = 'vendor_submitted'
          AND EXISTS (SELECT 1 FROM outgoing_ready)
          AND EXISTS (SELECT 1 FROM batch_ready)
          AND NOT EXISTS (SELECT 1 FROM intent_transition)
     )
     SELECT intent_ready.id
       FROM intent_ready
       JOIN batch_ready ON TRUE
       JOIN outgoing_ready ON TRUE
      LIMIT 1`,
    [
      input.intentId,
      input.batchId,
      input.filename,
      evidenceMessage,
    ],
  )
  return Boolean(rows[0])
}

export async function markTradeseaResetBatchNotDispatched(input: {
  intentId: string
  transportProof: TradeseaResetNotDispatchedTransportProof
  error: string
}): Promise<'vendor_retryable' | 'refund_pending' | null> {
  if (
    input.transportProof.contract !== 'rithmic_sftp_not_dispatched_v1'
    || !['connect', 'prepare', 'upload'].includes(
      input.transportProof.phase,
    )
    || input.transportProof.renameAttempted !== false
  ) {
    return null
  }
  await ensureSchemaStrict()
  const proof = input.transportProof
  const queueError = input.error.slice(0, 1_000)
  const outgoingError = input.error.slice(0, 500)
  const intentError = input.error.slice(0, 2_000)
  const { rows } = await sql.query(
    `WITH locked_owner AS MATERIALIZED (
       SELECT owner.id,
              owner.case_frozen_at,
              owner.case_unfreeze_token,
              COALESCE(owner.purchase_blocked, FALSE) AS purchase_blocked,
              COALESCE(owner.awareness_flag, FALSE) AS awareness_flag,
              COALESCE(owner.case_vendor_generation, 0)
                AS case_vendor_generation
         FROM tradesea_reset_purchase_intents AS intent
         JOIN users AS owner ON owner.id = intent.user_id
        WHERE intent.id = $1
        FOR UPDATE OF owner
     ),
     locked_account AS MATERIALIZED (
       SELECT account.*
         FROM tradesea_reset_purchase_intents AS intent
         JOIN locked_owner AS owner ON owner.id = intent.user_id
         JOIN accounts AS account
           ON account.id = intent.account_id
          AND account.user_id = intent.user_id
        WHERE intent.id = $1
        FOR UPDATE OF account
     ),
     locked_payment AS MATERIALIZED (
       SELECT payment.id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'captured'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
        FOR UPDATE OF payment
     ),
     exact_transport AS MATERIALIZED (
       SELECT queue.id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN rithmic_batch_queue AS queue
           ON queue.id = intent.rithmic_batch_id
          AND queue.id = $2
         JOIN rithmic_outgoing_files AS outgoing
           ON outgoing.id = intent.rithmic_outgoing_file_id
          AND outgoing.id = $3
        WHERE intent.id = $1
          AND intent.rithmic_filename = $4
          AND intent.rithmic_expected_sftp_path = $5
          AND queue.status = 'failed'
          AND queue.failed_at IS NOT NULL
          AND queue.last_error = $6
          AND queue.op_type = 'paid_reset'
          AND queue.account_id = intent.account_id
          AND queue.user_id = intent.user_id
          AND queue.submitted_filename IS NULL
          AND queue.submitted_at IS NULL
          AND queue.payload_json ->> 'releaseCapability' = 'reset_purchase'
          AND queue.payload_json ->> 'filename' = $4
          AND queue.payload_json ->> 'externalAccountId' =
                intent.external_account_id
          AND queue.payload_json ->> 'csvSha256' =
                intent.reset_plan_csv_sha256
          AND queue.payload_json #>>
                '{acknowledgementProjection,kind}' =
                '${TRADESEA_PAID_RESET_PROJECTION_KIND}'
          AND queue.payload_json #>>
                '{acknowledgementProjection,intentId}' = intent.id
          AND queue.payload_json #>>
                '{acknowledgementProjection,accountId}' =
                intent.account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,externalAccountId}' =
                intent.external_account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetGeneration}' =
                intent.reset_generation::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanVersion}' =
                intent.reset_plan_version::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanSha256}' =
                intent.reset_plan_sha256
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanCsvSha256}' =
                intent.reset_plan_csv_sha256
          AND queue.payload_json #>>
                '{acknowledgementProjection,authnetTransId}' =
                intent.authnet_trans_id
          AND outgoing.filename = $4
          AND outgoing.sftp_path = $5
          AND outgoing.ack_state = 'not_dispatched'
          AND outgoing.last_error = $7
          AND BTRIM(outgoing.content_sha256) =
                intent.reset_plan_csv_sha256
          AND outgoing.row_count = CASE
                WHEN JSONB_TYPEOF(intent.reset_plan_json -> 'ops') = 'array'
                  THEN JSONB_ARRAY_LENGTH(intent.reset_plan_json -> 'ops')
                ELSE -1
              END
        FOR UPDATE OF queue, outgoing
     ),
     classified AS MATERIALIZED (
       SELECT intent.id,
              intent.payment_id,
              CASE
                WHEN owner.case_frozen_at IS NULL
                  AND owner.case_unfreeze_token IS NULL
                  AND owner.purchase_blocked IS FALSE
                  AND owner.awareness_flag IS FALSE
                  AND owner.case_vendor_generation =
                        intent.case_vendor_generation
                  AND intent.dispute_state = 'none'
                  AND intent.chargeback_family_id IS NULL
                  AND intent.chargeback_observed_at IS NULL
                  AND intent.refund_required_at IS NULL
                  AND intent.refund_attempt_id IS NULL
                  AND intent.refund_kind IS NULL
                  AND intent.refund_trans_id IS NULL
                  AND intent.refund_unknown_at IS NULL
                  AND intent.voided_at IS NULL
                  AND intent.refunded_at IS NULL
                  AND intent.money_review_reason IS NULL
                  AND account.status = 'failed'
                  AND LOWER(BTRIM(COALESCE(account.provider, ''))) =
                        'tradesea'
                  AND account.external_account_id =
                        intent.external_account_id
                  AND account.account_size = intent.account_size
                  AND account.account_type = intent.account_type
                  AND COALESCE(account.billing_style, 'standard') =
                        intent.billing_style
                  AND COALESCE(account.account_style, 'track') =
                        intent.account_style
                  AND date_trunc('milliseconds', account.created_at)
                        AT TIME ZONE 'UTC' =
                        intent.account_created_at
                  AND date_trunc('milliseconds', account.updated_at)
                        AT TIME ZONE 'UTC' =
                        intent.account_updated_at
                  AND COALESCE(account.reset_count, 0) =
                        intent.reset_generation
                  AND date_trunc(
                        'milliseconds',
                        account.reset_eligible_until
                      ) = intent.eligibility_expires_at
                  AND intent.captured_at IS NOT NULL
                  AND intent.captured_at <= intent.eligibility_expires_at
                THEN 'vendor_retryable'
                ELSE 'refund_pending'
              END AS next_state
         FROM tradesea_reset_purchase_intents AS intent
         JOIN locked_owner AS owner ON owner.id = intent.user_id
         JOIN locked_payment AS payment ON payment.id = intent.payment_id
         JOIN exact_transport AS transport
           ON transport.id = intent.rithmic_batch_id
         LEFT JOIN locked_account AS account
           ON account.id = intent.account_id
        WHERE intent.id = $1
          AND intent.state = 'dispatching'
          AND intent.rithmic_batch_id = $2
        FOR UPDATE OF intent
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = classified.next_state,
              refund_required_at = CASE
                WHEN classified.next_state = 'refund_pending'
                  THEN COALESCE(intent.refund_required_at, NOW())
                ELSE intent.refund_required_at
              END,
              rithmic_batch_id = NULL,
              rithmic_filename = NULL,
              rithmic_outgoing_file_id = NULL,
              rithmic_expected_sftp_path = NULL,
              last_error = $8,
              row_version = row_version + 1,
              updated_at = NOW()
         FROM classified
        WHERE intent.id = classified.id
          AND intent.state = 'dispatching'
          AND intent.rithmic_batch_id = $2
          AND intent.rithmic_outgoing_file_id = $3
          AND intent.rithmic_filename = $4
          AND intent.rithmic_expected_sftp_path = $5
        RETURNING intent.state, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_pending',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM intent_transition AS transitioned
        WHERE payment.id = transitioned.payment_id
          AND transitioned.state = 'refund_pending'
          AND payment.status = 'captured'
        RETURNING payment.id
     )
     SELECT transitioned.state
       FROM intent_transition AS transitioned
      WHERE transitioned.state = 'vendor_retryable'
         OR EXISTS (
           SELECT 1
             FROM payment_transition
            WHERE payment_transition.id = transitioned.payment_id
         )`,
    [
      input.intentId,
      proof.batchId,
      proof.outgoingFileId,
      proof.filename,
      proof.expectedSftpPath,
      queueError,
      outgoingError,
      intentError,
    ],
  )
  const state = rows[0]?.state
  return state === 'vendor_retryable' || state === 'refund_pending'
    ? state
    : null
}

export async function markTradeseaResetPreBindNotDispatched(input: {
  intentId: string
  error: string
  transportProof: {
    contract: 'rithmic_sftp_not_dispatched_v1'
    outgoingFileId: string
    batchId: string
    filename: string
    expectedSftpPath: string
    phase: 'connect' | 'prepare' | 'upload'
    renameAttempted: false
  }
}): Promise<boolean> {
  if (
    input.transportProof.contract !== 'rithmic_sftp_not_dispatched_v1'
    || input.transportProof.phase !== 'prepare'
    || input.transportProof.renameAttempted !== false
  ) {
    return false
  }

  await ensureSchemaStrict()
  const proof = input.transportProof
  const queueError = input.error.slice(0, 1_000)
  const outgoingError = input.error.slice(0, 500)
  const intentError = input.error.slice(0, 2_000)
  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT intent.id,
              intent.payment_id,
              intent.reset_plan_csv_sha256
         FROM tradesea_reset_purchase_intents AS intent
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'captured'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
         JOIN rithmic_batch_queue AS queue ON queue.id = $2
         JOIN rithmic_outgoing_files AS outgoing ON outgoing.id = $3
        WHERE intent.id = $1
          AND intent.state IN ('captured', 'vendor_retryable')
          AND intent.authnet_trans_id IS NOT NULL
          AND intent.rithmic_batch_id IS NULL
          AND intent.rithmic_filename IS NULL
          AND intent.rithmic_outgoing_file_id IS NULL
          AND intent.rithmic_expected_sftp_path IS NULL
          AND queue.status = 'failed'
          AND queue.failed_at IS NOT NULL
          AND queue.last_error = $6
          AND queue.op_type = 'paid_reset'
          AND queue.account_id = intent.account_id
          AND queue.user_id = intent.user_id

          AND queue.submitted_filename IS NULL
          AND queue.submitted_at IS NULL
          AND queue.payload_json ->> 'releaseCapability' = 'reset_purchase'
          AND queue.payload_json ->> 'filename' = $4
          AND queue.payload_json ->> 'externalAccountId' =
                intent.external_account_id
          AND queue.payload_json ->> 'csvSha256' =
                intent.reset_plan_csv_sha256
          AND queue.payload_json #>>
                '{acknowledgementProjection,kind}' =
                '${TRADESEA_PAID_RESET_PROJECTION_KIND}'
          AND queue.payload_json #>>
                '{acknowledgementProjection,intentId}' = intent.id
          AND queue.payload_json #>>
                '{acknowledgementProjection,accountId}' = intent.account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,externalAccountId}' =
                intent.external_account_id
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetGeneration}' =
                intent.reset_generation::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanVersion}' =
                intent.reset_plan_version::text
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanSha256}' =
                intent.reset_plan_sha256
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanCsvSha256}' =
                intent.reset_plan_csv_sha256
          AND queue.payload_json #>>
                '{acknowledgementProjection,authnetTransId}' =
                intent.authnet_trans_id
          AND outgoing.filename = $4
          AND outgoing.sftp_path = $5
          AND outgoing.ack_state = 'not_dispatched'
          AND outgoing.last_error = $7
          AND BTRIM(outgoing.content_sha256) =
                intent.reset_plan_csv_sha256
          AND outgoing.row_count = CASE
                WHEN JSONB_TYPEOF(intent.reset_plan_json -> 'ops') = 'array'
                  THEN JSONB_ARRAY_LENGTH(intent.reset_plan_json -> 'ops')
                ELSE -1
              END
        FOR UPDATE OF intent, payment, queue, outgoing
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_pending',
              refund_required_at =
                COALESCE(intent.refund_required_at, NOW()),
              last_error = $8,
              row_version = intent.row_version + 1,
              updated_at = NOW()
         FROM exact
        WHERE intent.id = exact.id
          AND intent.state IN ('captured', 'vendor_retryable')
          AND intent.rithmic_batch_id IS NULL
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_pending',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM intent_transition AS transitioned
        WHERE payment.id = transitioned.payment_id
          AND payment.status = 'captured'
        RETURNING payment.id
     )
     SELECT intent_transition.id
       FROM intent_transition
       JOIN payment_transition
         ON payment_transition.id = intent_transition.payment_id`,
    [
      input.intentId,
      proof.batchId,
      proof.outgoingFileId,
      proof.filename,
      proof.expectedSftpPath,
      queueError,
      outgoingError,
      intentError,
    ],
  )
  return Boolean(rows[0])
}

export async function markTradeseaResetBatchUnknown(input: {
  intentId: string
  batchId: string
  error: string
}): Promise<boolean> {
  const { rows } = await sql.query(
    `UPDATE tradesea_reset_purchase_intents
        SET state = 'vendor_unknown',
            last_error = $3,
            row_version = row_version + 1,
            updated_at = NOW()
      WHERE id = $1
        AND state = 'dispatching'
        AND rithmic_batch_id = $2
      RETURNING id`,
    [input.intentId, input.batchId, input.error.slice(0, 2_000)],
  )
  return Boolean(rows[0])
}

interface PaidResetProjection {
  kind: typeof TRADESEA_PAID_RESET_PROJECTION_KIND
  intentId: string
  accountId: string
  externalAccountId: string
  resetGeneration: number
  resetPlanVersion: number
  resetPlanSha256: string
  resetPlanCsvSha256: string
  authnetTransId: string
}

function paidResetProjection(batch: RithmicBatchQueueRow): PaidResetProjection {
  const payload = batch.payloadJson as Record<string, any> | null
  const raw = payload?.acknowledgementProjection
  const projection: PaidResetProjection = {
    kind: raw?.kind,
    intentId: String(raw?.intentId ?? ''),
    accountId: String(raw?.accountId ?? ''),
    externalAccountId: String(raw?.externalAccountId ?? ''),
    resetGeneration: Number(raw?.resetGeneration),
    resetPlanVersion: Number(raw?.resetPlanVersion),
    resetPlanSha256: String(raw?.resetPlanSha256 ?? ''),
    resetPlanCsvSha256: String(raw?.resetPlanCsvSha256 ?? ''),
    authnetTransId: String(raw?.authnetTransId ?? ''),
  }
  const valid =
    batch.opType === 'paid_reset'
    && projection.kind === TRADESEA_PAID_RESET_PROJECTION_KIND
    && projection.intentId.length > 0
    && projection.accountId === batch.accountId
    && projection.externalAccountId.length > 0
    && Number.isInteger(projection.resetGeneration)
    && projection.resetGeneration >= 0
    && projection.resetPlanVersion === TRADESEA_RESET_PLAN_VERSION
    && /^[0-9a-f]{64}$/.test(projection.resetPlanSha256)
    && /^[0-9a-f]{64}$/.test(projection.resetPlanCsvSha256)
    && projection.authnetTransId.length > 0
  if (!valid) {
    throw new TradeseaResetPurchaseError(
      'projection_invalid',
      `Paid reset batch ${batch.id} has invalid acknowledgement references.`,
    )
  }
  return projection
}

export async function applyTradeseaPaidResetAcknowledgement(
  batch: RithmicBatchQueueRow,
): Promise<'vendor_acknowledged' | 'vendor_acknowledged_held'> {
  const projection = paidResetProjection(batch)
  const { rows } = await sql.query(
    `WITH exact_transport AS MATERIALIZED (
       SELECT queue.id
         FROM rithmic_batch_queue AS queue
         JOIN tradesea_reset_purchase_intents AS bound_intent
           ON bound_intent.id = $2
          AND bound_intent.rithmic_batch_id = queue.id
         JOIN rithmic_outgoing_files AS outgoing
           ON outgoing.id = bound_intent.rithmic_outgoing_file_id
        WHERE queue.id = $1
          AND queue.op_type = 'paid_reset'
          AND queue.status IN ('completing', 'completed')
          AND queue.account_id = $3
          AND queue.user_id = bound_intent.user_id
          AND queue.submitted_filename = bound_intent.rithmic_filename
          AND queue.payload_json ->> 'releaseCapability' = 'reset_purchase'
          AND queue.payload_json ->> 'filename' =
                bound_intent.rithmic_filename
          AND queue.payload_json ->> 'externalAccountId' = $4
          AND queue.payload_json ->> 'csvSha256' = $8
          AND queue.payload_json #>> '{acknowledgementProjection,kind}' =
                '${TRADESEA_PAID_RESET_PROJECTION_KIND}'
          AND queue.payload_json #>> '{acknowledgementProjection,intentId}' = $2
          AND queue.payload_json #>> '{acknowledgementProjection,accountId}' = $3
          AND queue.payload_json #>> '{acknowledgementProjection,externalAccountId}' = $4
          AND (
            queue.payload_json #>>
              '{acknowledgementProjection,resetGeneration}'
          )::integer = $5
          AND (
            queue.payload_json #>>
              '{acknowledgementProjection,resetPlanVersion}'
          )::integer = $6
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanSha256}' = $7
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanCsvSha256}' = $8
          AND queue.payload_json #>>
                '{acknowledgementProjection,authnetTransId}' = $9
          AND bound_intent.account_id = $3
          AND bound_intent.external_account_id = $4
          AND bound_intent.reset_generation = $5
          AND bound_intent.reset_plan_version = $6
          AND bound_intent.reset_plan_sha256 = $7
          AND bound_intent.reset_plan_csv_sha256 = $8
          AND bound_intent.authnet_trans_id = $9
          AND outgoing.filename = bound_intent.rithmic_filename
          AND outgoing.sftp_path =
                bound_intent.rithmic_expected_sftp_path
          AND outgoing.ack_state IN ('archive_observed', 'processed')
          AND BTRIM(outgoing.content_sha256) = $8
          AND outgoing.row_count = CASE
                WHEN JSONB_TYPEOF(
                  bound_intent.reset_plan_json -> 'ops'
                ) = 'array'
                  THEN JSONB_ARRAY_LENGTH(
                    bound_intent.reset_plan_json -> 'ops'
                  )
                ELSE -1
              END
        FOR UPDATE OF queue, outgoing
     ),
     exact_intent AS MATERIALIZED (
       SELECT intent.id,
              CASE
                WHEN owner.case_frozen_at IS NOT NULL
                  OR owner.case_unfreeze_token IS NOT NULL
                  OR COALESCE(owner.purchase_blocked, FALSE)
                  OR COALESCE(owner.awareness_flag, FALSE)
                  OR COALESCE(owner.case_vendor_generation, 0) <>
                       intent.case_vendor_generation
                THEN 'vendor_acknowledged_held'
                ELSE 'vendor_acknowledged'
              END AS next_state
         FROM tradesea_reset_purchase_intents AS intent
         JOIN users AS owner ON owner.id = intent.user_id
         JOIN accounts AS account
           ON account.id = intent.account_id
          AND account.user_id = intent.user_id
         JOIN exact_transport AS transport ON transport.id = intent.rithmic_batch_id
        WHERE intent.id = $2
          AND intent.account_id = $3
          AND intent.external_account_id = $4
          AND intent.reset_generation = $5
          AND intent.reset_plan_version = $6
          AND intent.reset_plan_sha256 = $7
          AND intent.reset_plan_csv_sha256 = $8
          AND intent.authnet_trans_id = $9
          AND intent.rithmic_batch_id = $1
          AND intent.state IN (
            'dispatching', 'vendor_submitted', 'vendor_unknown'
          )
          AND account.status = 'failed'
          AND LOWER(BTRIM(COALESCE(account.provider, ''))) = 'tradesea'
          AND account.external_account_id = intent.external_account_id
          AND account.account_size = intent.account_size
          AND account.account_type = intent.account_type
          AND COALESCE(account.billing_style, 'standard') =
                intent.billing_style
          AND COALESCE(account.account_style, 'track') =
                intent.account_style
          AND date_trunc('milliseconds', account.created_at)
                AT TIME ZONE 'UTC' =
                intent.account_created_at
          AND COALESCE(account.reset_count, 0) = intent.reset_generation
          AND date_trunc('milliseconds', account.updated_at)
                AT TIME ZONE 'UTC' =
                intent.account_updated_at
          AND date_trunc(
                'milliseconds',
                account.reset_eligible_until
              ) = intent.eligibility_expires_at
        FOR UPDATE OF intent, owner, account
     ),
     transitioned AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = exact.next_state,
              vendor_acknowledged_at = NOW(),
              last_error = CASE
                WHEN exact.next_state = 'vendor_acknowledged_held'
                  THEN 'Vendor accepted reset while owner authority is held; postcondition completion blocked.'
                ELSE NULL
              END,
              row_version = row_version + 1,
              updated_at = NOW()
         FROM exact_intent AS exact
        WHERE intent.id = exact.id
        RETURNING intent.id, intent.state
     ),
     acknowledged AS MATERIALIZED (
       SELECT id, state FROM transitioned
       UNION ALL
       SELECT intent.id, intent.state
         FROM tradesea_reset_purchase_intents AS intent
         JOIN exact_transport AS transport
           ON transport.id = intent.rithmic_batch_id
        WHERE intent.id = $2
          AND intent.rithmic_batch_id = $1
          AND intent.account_id = $3
          AND intent.external_account_id = $4
          AND intent.reset_generation = $5
          AND intent.reset_plan_version = $6
          AND intent.reset_plan_sha256 = $7
          AND intent.reset_plan_csv_sha256 = $8
          AND intent.authnet_trans_id = $9
          AND intent.state IN (
            'vendor_acknowledged', 'vendor_acknowledged_held'
          )
          AND NOT EXISTS (SELECT 1 FROM transitioned)
     ),
     terminal_transport AS (
       UPDATE rithmic_batch_queue AS queue
          SET status = 'completed',
              completed_at = COALESCE(queue.completed_at, NOW()),
              updated_at = NOW(),
              last_error = NULL
         FROM exact_transport AS transport
        WHERE queue.id = transport.id
          AND queue.status = 'completing'
          AND EXISTS (SELECT 1 FROM acknowledged)
        RETURNING queue.id
     ),
     settled_transport AS (
       SELECT id FROM terminal_transport
       UNION ALL
       SELECT queue.id
         FROM rithmic_batch_queue AS queue
         JOIN exact_transport AS transport ON transport.id = queue.id
        WHERE queue.status = 'completed'
          AND EXISTS (SELECT 1 FROM acknowledged)
          AND NOT EXISTS (SELECT 1 FROM terminal_transport)
     )
     SELECT acknowledged.state
       FROM acknowledged
       JOIN settled_transport ON TRUE
      LIMIT 1`,
    [
      batch.id,
      projection.intentId,
      projection.accountId,
      projection.externalAccountId,
      projection.resetGeneration,
      projection.resetPlanVersion,
      projection.resetPlanSha256,
      projection.resetPlanCsvSha256,
      projection.authnetTransId,
    ],
  )
  const state = rows[0]?.state
  if (
    state !== 'vendor_acknowledged'
    && state !== 'vendor_acknowledged_held'
  ) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      `Paid reset batch ${batch.id} acknowledgement did not match its live intent and account generation.`,
    )
  }
  return state
}

export async function applyTradeseaPaidResetReview(
  batch: RithmicBatchQueueRow,
  error: string,
): Promise<void> {
  const projection = paidResetProjection(batch)
  const { rows } = await sql.query(
    `WITH exact_transport AS MATERIALIZED (
       SELECT queue.id
         FROM rithmic_batch_queue AS queue
         JOIN tradesea_reset_purchase_intents AS bound_intent
           ON bound_intent.id = $2
          AND bound_intent.rithmic_batch_id = queue.id
         JOIN rithmic_outgoing_files AS outgoing
           ON outgoing.id = bound_intent.rithmic_outgoing_file_id
        WHERE queue.id = $1
          AND queue.op_type = 'paid_reset'
          AND queue.status IN ('completing', 'needs_review')
          AND queue.account_id = $4
          AND queue.user_id = bound_intent.user_id
          AND queue.submitted_filename = bound_intent.rithmic_filename
          AND queue.payload_json ->> 'releaseCapability' = 'reset_purchase'
          AND queue.payload_json ->> 'filename' =
                bound_intent.rithmic_filename
          AND queue.payload_json ->> 'externalAccountId' = $5
          AND queue.payload_json ->> 'csvSha256' = $9
          AND queue.payload_json #>> '{acknowledgementProjection,kind}' =
                '${TRADESEA_PAID_RESET_PROJECTION_KIND}'
          AND queue.payload_json #>> '{acknowledgementProjection,intentId}' = $2
          AND queue.payload_json #>> '{acknowledgementProjection,accountId}' = $4
          AND queue.payload_json #>> '{acknowledgementProjection,externalAccountId}' = $5
          AND (
            queue.payload_json #>>
              '{acknowledgementProjection,resetGeneration}'
          )::integer = $6
          AND (
            queue.payload_json #>>
              '{acknowledgementProjection,resetPlanVersion}'
          )::integer = $7
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanSha256}' = $8
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanCsvSha256}' = $9
          AND queue.payload_json #>>
                '{acknowledgementProjection,authnetTransId}' = $10
          AND bound_intent.account_id = $4
          AND bound_intent.external_account_id = $5
          AND bound_intent.reset_generation = $6
          AND bound_intent.reset_plan_version = $7
          AND bound_intent.reset_plan_sha256 = $8
          AND bound_intent.reset_plan_csv_sha256 = $9
          AND bound_intent.authnet_trans_id = $10
          AND outgoing.filename = bound_intent.rithmic_filename
          AND outgoing.sftp_path =
                bound_intent.rithmic_expected_sftp_path
          AND outgoing.ack_state IN ('archive_observed', 'processed')
          AND BTRIM(outgoing.content_sha256) = $9
          AND outgoing.row_count = CASE
                WHEN JSONB_TYPEOF(
                  bound_intent.reset_plan_json -> 'ops'
                ) = 'array'
                  THEN JSONB_ARRAY_LENGTH(
                    bound_intent.reset_plan_json -> 'ops'
                  )
                ELSE -1
              END
        FOR UPDATE OF queue, outgoing
     ),
     transitioned AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'vendor_needs_review',
              last_error = $3,
              row_version = row_version + 1,
              updated_at = NOW()
         FROM exact_transport AS transport
        WHERE intent.id = $2
          AND intent.rithmic_batch_id = transport.id
          AND intent.account_id = $4
          AND intent.external_account_id = $5
          AND intent.reset_generation = $6
          AND intent.reset_plan_version = $7
          AND intent.reset_plan_sha256 = $8
          AND intent.reset_plan_csv_sha256 = $9
          AND intent.authnet_trans_id = $10
          AND intent.state IN (
            'dispatching', 'vendor_submitted', 'vendor_unknown'
          )
        RETURNING intent.id
     ),
     projected AS MATERIALIZED (
       SELECT id FROM transitioned
       UNION ALL
       SELECT intent.id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN exact_transport AS transport
           ON transport.id = intent.rithmic_batch_id
        WHERE intent.id = $2
          AND intent.account_id = $4
          AND intent.external_account_id = $5
          AND intent.reset_generation = $6
          AND intent.reset_plan_version = $7
          AND intent.reset_plan_sha256 = $8
          AND intent.reset_plan_csv_sha256 = $9
          AND intent.authnet_trans_id = $10
          AND intent.state = 'vendor_needs_review'
          AND NOT EXISTS (SELECT 1 FROM transitioned)
     ),
     terminal_transport AS (
       UPDATE rithmic_batch_queue AS queue
          SET status = 'needs_review',
              review_required_at = COALESCE(queue.review_required_at, NOW()),
              updated_at = NOW(),
              last_error = LEFT($3, 1000)
         FROM exact_transport AS transport
        WHERE queue.id = transport.id
          AND queue.status = 'completing'
          AND EXISTS (SELECT 1 FROM projected)
        RETURNING queue.id
     ),
     settled_transport AS (
       SELECT id FROM terminal_transport
       UNION ALL
       SELECT queue.id
         FROM rithmic_batch_queue AS queue
         JOIN exact_transport AS transport ON transport.id = queue.id
        WHERE queue.status = 'needs_review'
          AND queue.last_error = LEFT($3, 1000)
          AND EXISTS (SELECT 1 FROM projected)
          AND NOT EXISTS (SELECT 1 FROM terminal_transport)
     )
     SELECT projected.id
       FROM projected
       JOIN settled_transport ON TRUE
     LIMIT 1`,
    [
      batch.id,
      projection.intentId,
      error.slice(0, 2_000),
      projection.accountId,
      projection.externalAccountId,
      projection.resetGeneration,
      projection.resetPlanVersion,
      projection.resetPlanSha256,
      projection.resetPlanCsvSha256,
      projection.authnetTransId,
    ],
  )
  if (!rows[0]) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      `Paid reset batch ${batch.id} row-error review did not match its intent.`,
    )
  }
}

export async function applyTradeseaPaidResetWholeFileFailure(
  batch: RithmicBatchQueueRow,
  error: string,
): Promise<void> {
  await ensureSchemaStrict()
  const projection = paidResetProjection(batch)
  const { rows } = await sql.query(
    `WITH exact_transport AS MATERIALIZED (
       SELECT queue.id
         FROM rithmic_batch_queue AS queue
         JOIN tradesea_reset_purchase_intents AS bound_intent
           ON bound_intent.id = $2
          AND bound_intent.rithmic_batch_id = queue.id
         JOIN rithmic_outgoing_files AS outgoing
           ON outgoing.id = bound_intent.rithmic_outgoing_file_id
        WHERE queue.id = $1
          AND queue.op_type = 'paid_reset'
          AND queue.status IN ('completing', 'failed')
          AND queue.account_id = $4
          AND queue.user_id = bound_intent.user_id
          AND queue.submitted_filename = bound_intent.rithmic_filename
          AND queue.payload_json ->> 'releaseCapability' = 'reset_purchase'
          AND queue.payload_json ->> 'filename' =
                bound_intent.rithmic_filename
          AND queue.payload_json ->> 'externalAccountId' = $5
          AND queue.payload_json ->> 'csvSha256' = $9
          AND queue.payload_json #>> '{acknowledgementProjection,kind}' =
                '${TRADESEA_PAID_RESET_PROJECTION_KIND}'
          AND queue.payload_json #>> '{acknowledgementProjection,intentId}' = $2
          AND queue.payload_json #>> '{acknowledgementProjection,accountId}' = $4
          AND queue.payload_json #>> '{acknowledgementProjection,externalAccountId}' = $5
          AND (
            queue.payload_json #>>
              '{acknowledgementProjection,resetGeneration}'
          )::integer = $6
          AND (
            queue.payload_json #>>
              '{acknowledgementProjection,resetPlanVersion}'
          )::integer = $7
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanSha256}' = $8
          AND queue.payload_json #>>
                '{acknowledgementProjection,resetPlanCsvSha256}' = $9
          AND queue.payload_json #>>
                '{acknowledgementProjection,authnetTransId}' = $10
          AND bound_intent.account_id = $4
          AND bound_intent.external_account_id = $5
          AND bound_intent.reset_generation = $6
          AND bound_intent.reset_plan_version = $7
          AND bound_intent.reset_plan_sha256 = $8
          AND bound_intent.reset_plan_csv_sha256 = $9
          AND bound_intent.authnet_trans_id = $10
          AND outgoing.filename = bound_intent.rithmic_filename
          AND outgoing.sftp_path =
                bound_intent.rithmic_expected_sftp_path
          AND outgoing.ack_state = 'rejected'
          AND BTRIM(outgoing.content_sha256) = $9
          AND outgoing.row_count = CASE
                WHEN JSONB_TYPEOF(
                  bound_intent.reset_plan_json -> 'ops'
                ) = 'array'
                  THEN JSONB_ARRAY_LENGTH(
                    bound_intent.reset_plan_json -> 'ops'
                  )
                ELSE -1
              END
        FOR UPDATE OF queue, outgoing
     ),
     exact_money AS MATERIALIZED (
       SELECT intent.id,
              intent.payment_id,
              intent.state,
              payment.status AS payment_status
         FROM tradesea_reset_purchase_intents AS intent
         JOIN exact_transport AS transport
           ON transport.id = intent.rithmic_batch_id
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $2
          AND intent.account_id = $4
          AND intent.external_account_id = $5
          AND intent.reset_generation = $6
          AND intent.reset_plan_version = $7
          AND intent.reset_plan_sha256 = $8
          AND intent.reset_plan_csv_sha256 = $9
          AND intent.authnet_trans_id = $10
          AND (
            (
              intent.state IN (
                'dispatching',
                'vendor_submitted',
                'vendor_unknown'
              )
              AND payment.status = 'captured'
            )
            OR (
              intent.state = 'refund_pending'
              AND payment.status = 'refund_pending'
            )
          )
        FOR UPDATE OF intent, payment
     ),
     transitioned AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_pending',
              refund_required_at =
                COALESCE(intent.refund_required_at, NOW()),
              last_error = $3,
              row_version = row_version + 1,
              updated_at = NOW()
         FROM exact_money AS exact
        WHERE intent.id = exact.id
          AND exact.state IN (
            'dispatching',
            'vendor_submitted',
            'vendor_unknown'
          )
          AND exact.payment_status = 'captured'
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_pending',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM transitioned
        WHERE payment.id = transitioned.payment_id
          AND payment.status = 'captured'
        RETURNING payment.id
     ),
     projected AS MATERIALIZED (
       SELECT transitioned.id
         FROM transitioned
         JOIN payment_transition
           ON payment_transition.id = transitioned.payment_id
       UNION ALL
       SELECT exact.id
         FROM exact_money AS exact
        WHERE exact.state = 'refund_pending'
          AND exact.payment_status = 'refund_pending'
          AND NOT EXISTS (SELECT 1 FROM transitioned)
     ),
     terminal_transport AS (
       UPDATE rithmic_batch_queue AS queue
          SET status = 'failed',
              failed_at = COALESCE(queue.failed_at, NOW()),
              updated_at = NOW(),
              last_error = LEFT($3, 1000)
         FROM exact_transport AS transport
        WHERE queue.id = transport.id
          AND queue.status = 'completing'
          AND EXISTS (SELECT 1 FROM projected)
        RETURNING queue.id
     ),
     settled_transport AS (
       SELECT id FROM terminal_transport
       UNION ALL
       SELECT queue.id
         FROM rithmic_batch_queue AS queue
         JOIN exact_transport AS transport ON transport.id = queue.id
        WHERE queue.status = 'failed'
          AND queue.last_error = LEFT($3, 1000)
          AND EXISTS (SELECT 1 FROM projected)
          AND NOT EXISTS (SELECT 1 FROM terminal_transport)
     )
     SELECT projected.id
       FROM projected
       JOIN settled_transport ON TRUE
     LIMIT 1`,
    [
      batch.id,
      projection.intentId,
      error.slice(0, 2_000),
      projection.accountId,
      projection.externalAccountId,
      projection.resetGeneration,
      projection.resetPlanVersion,
      projection.resetPlanSha256,
      projection.resetPlanCsvSha256,
      projection.authnetTransId,
    ],
  )
  if (!rows[0]) {
    throw new TradeseaResetPurchaseError(
      'state_conflict',
      `Paid reset batch ${batch.id} rejection did not match its captured intent.`,
    )
  }
}
