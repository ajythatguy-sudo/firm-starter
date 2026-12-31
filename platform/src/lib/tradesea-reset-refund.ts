import crypto from 'node:crypto'

import { sql, type VercelPoolClient } from '@vercel/postgres'

import { ensureSchemaStrict } from '@/lib/db'
import {
  deriveAuthnetReversalObservationId,
} from '@/lib/authnet-reversal-evidence'
import {
  deriveAuthnetSettledChargeEvidenceId,
  deriveAuthnetVoidRefusalEvidenceId,
  type NormalizedAuthnetSettledChargeEvidence,
  type NormalizedAuthnetVoidRefusalEvidence,
} from '@/lib/authnet-void-no-effect-evidence'

export type TradeseaResetRefundKind = 'void' | 'refund'

export type TradeseaResetRefundAttemptState =
  | 'claimed'
  | 'in_flight'
  | 'submitted'
  | 'unknown'
  | 'not_approved'
  | 'confirmed_no_effect'
  | 'succeeded'
  | 'needs_review'
  | 'abandoned'

export interface TradeseaResetRefundAttempt {
  id: string
  intentId: string
  ordinal: number
  kind: TradeseaResetRefundKind
  state: TradeseaResetRefundAttemptState
  processorEnvironment: 'sandbox' | 'production' | null
  parentAuthnetTransId: string
  amountCents: number
  currency: 'usd'
  claimToken: string
  claimedBy: string
  leaseExpiresAt: string
  requestSha256: string | null
  requestStartedAt: string | null
  responseTransId: string | null
  responseCode: string | null
  responseSha256: string | null
  submittedAt: string | null
  unknownAt: string | null
  terminalObservationId: string | null
  localResolutionId: string | null
  negativeResponseObservationId: string | null
  noEffectObservationId: string | null
  reconciledAt: string | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface TradeseaResetProcessorObservation {
  id: string
  processorEnvironment: 'sandbox' | 'production'
  source:
    | 'authnet_webhook'
    | 'authnet_reporting'
  sourceEventId: string
  eventType: string
  transactionId: string
  parentTransactionId: string
  merchantReferenceId: string
  transactionType: 'voidTransaction' | 'refundTransaction'
  transactionStatus: string
  amountCents: number
  currency: 'usd'
  payloadSha256: string
  evidence: Record<string, unknown>
  sourceObservedAt: string
}

export type TradeseaResetProcessorQuarantineReason =
  | 'observation_id_collision'
  | 'source_event_collision'
  | 'transaction_collision'
  | 'attempt_not_found'
  | 'request_not_issued'
  | 'observation_before_request'
  | 'processor_environment_mismatch'
  | 'aggregate_ownership_mismatch'
  | 'reversal_kind_mismatch'
  | 'parent_transaction_mismatch'
  | 'amount_mismatch'
  | 'currency_mismatch'
  | 'response_transaction_mismatch'
  | 'terminal_observation_collision'
  | 'payment_ownership_mismatch'

export type TradeseaResetProcessorIngestionResult =
  | {
      disposition: 'settled' | 'replayed'
      state: 'refunded' | 'voided'
      observationId: string
      candidateId: string
    }
  | {
      disposition: 'quarantined'
      reason: TradeseaResetProcessorQuarantineReason
      quarantineId: string
      candidateId: string
    }

export type TradeseaResetVoidRefusalResult =
  | 'recorded'
  | 'replayed'

export interface TradeseaResetVoidNoEffectProbePermit {
  id: string
  intentId: string
  attemptId: string
  processorEnvironment: 'sandbox' | 'production'
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  currency: 'usd'
  startedAt: string
}

export interface TradeseaResetRefundRequestPermit {
  intentId: string
  attemptId: string
  kind: TradeseaResetRefundKind
  processorEnvironment: 'sandbox' | 'production'
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  currency: 'usd'
  requestSha256: string
  claimedBy: string
  startedAt: string
}

export type TradeseaResetVoidNoEffectResult =
  | 'confirmed'
  | 'replayed'

const ATTEMPT_ID_RE = /^tsrr[0-9a-f]{16}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const AUTHNET_TRANSACTION_ID_RE = /^[1-9][0-9]{0,19}$/
const AUTHNET_OBSERVATION_ID_RE = /^anobs_[0-9a-f]{64}$/
const AUTHNET_VOID_REFUSAL_ID_RE = /^anvrsp_[0-9a-f]{64}$/
const AUTHNET_SETTLED_PARENT_ID_RE = /^anstl_[0-9a-f]{64}$/
const AUTHNET_NO_EFFECT_PROBE_ID_RE = /^anprb_[0-9a-f]{32}$/
const AUTHNET_REASON_CODE_RE = /^[0-9]{1,6}$/
const RESET_REFERENCE_ID_RE = /^rs[0-9a-f]{18}$/
const EXACT_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/

type TradeseaResetTransactionClient = Pick<VercelPoolClient, 'query'>

async function withTradeseaResetTransaction<T>(
  operation: (
    client: TradeseaResetTransactionClient,
  ) => Promise<T>,
): Promise<T> {
  const client = await sql.connect()
  let transactionOpen = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    transactionOpen = true
    const result = await operation(client)
    await client.query('COMMIT')
    transactionOpen = false
    return result
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK')
      } catch {

      }
    }
    throw error
  } finally {
    client.release()
  }
}

async function lockTradeseaResetAttemptEvidence(
  client: TradeseaResetTransactionClient,
  attemptId: string,
): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock(
       hashtextextended(
         'tradesea-reset-attempt:' || $1::text,
         0
       )
     )`,
    [attemptId],
  )
}

async function lockTradeseaResetIntentVoidEvidence(
  client: TradeseaResetTransactionClient,
  intentId: string,
): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock(
              hashtextextended(
                'tradesea-reset-attempt:' || prior.id,
                0
              )
            )
       FROM (
         SELECT attempt.id
           FROM tradesea_reset_refund_attempts AS attempt
          WHERE attempt.intent_id = $1
            AND attempt.kind = 'void'
          ORDER BY attempt.id
       ) AS prior`,
    [intentId],
  )
}

function requiredText(
  value: string,
  field: string,
  maxLength: number,
): string {
  const normalized = String(value ?? '').trim()
  if (!normalized || normalized.length > maxLength) {
    throw new Error(`${field} is invalid`)
  }
  return normalized
}

function exactRequiredText(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (
    typeof value !== 'string'
    || value.length < 1
    || value.length > maxLength
    || value.trim() !== value
  ) {
    throw new Error(`${field} is invalid`)
  }
  return value
}

function exactSha(value: string, field: string): string {
  const normalized = String(value ?? '').trim()
  if (!SHA256_RE.test(normalized)) {
    throw new Error(`${field} must be a lowercase SHA-256 digest`)
  }
  return normalized
}

function configuredAuthnetEnvironment(): 'sandbox' | 'production' {
  if (process.env.AUTHNET_SANDBOX === 'true') return 'sandbox'
  if (process.env.AUTHNET_SANDBOX === 'false') return 'production'
  throw new Error(
    'AUTHNET_SANDBOX must be exactly "true" or "false" for reversal writes',
  )
}

function exactUtc(value: string, field: string): string {
  if (typeof value !== 'string' || !EXACT_UTC_RE.test(value)) {
    throw new Error(`${field} is invalid`)
  }
  const parsed = new Date(value)
  if (
    !Number.isFinite(parsed.getTime())
    || parsed.toISOString().slice(0, 19) !== value.slice(0, 19)
  ) {
    throw new Error(`${field} is invalid`)
  }
  return value
}

function isEmptyRedactedEvidence(
  value: unknown,
): value is Record<string, never> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && Object.keys(value).length === 0
  )
}

function validateVoidRefusalEvidence(
  input: NormalizedAuthnetVoidRefusalEvidence,
): NormalizedAuthnetVoidRefusalEvidence {
  if (
    !AUTHNET_VOID_REFUSAL_ID_RE.test(input.id)
    || !ATTEMPT_ID_RE.test(input.attemptId)
    || !SHA256_RE.test(input.requestSha256)
    || !SHA256_RE.test(input.responseSha256)
    || !AUTHNET_REASON_CODE_RE.test(input.reasonCode)
    || !['sandbox', 'production'].includes(
      input.processorEnvironment,
    )
    || input.source !== 'authnet_sync'
    || input.eventType !== 'authnet.sync.void.not_approved'
    || (input.responseCode !== '2' && input.responseCode !== '3')
    || (
      input.responseTransactionId !== null
      && !AUTHNET_TRANSACTION_ID_RE.test(
        input.responseTransactionId,
      )
    )
    || !isEmptyRedactedEvidence(input.evidence)
    || input.id !== deriveAuthnetVoidRefusalEvidenceId(input)
  ) {
    throw new Error('void refusal evidence is not an exact normalized record')
  }
  return input
}

function validateSettledParentEvidence(
  input: NormalizedAuthnetSettledChargeEvidence,
): NormalizedAuthnetSettledChargeEvidence {
  if (
    !AUTHNET_SETTLED_PARENT_ID_RE.test(input.id)
    || !AUTHNET_NO_EFFECT_PROBE_ID_RE.test(input.probeId)
    || !AUTHNET_TRANSACTION_ID_RE.test(input.transactionId)
    || !RESET_REFERENCE_ID_RE.test(input.merchantReferenceId)
    || !AUTHNET_TRANSACTION_ID_RE.test(input.batchId)
    || !SHA256_RE.test(input.payloadSha256)
    || !['sandbox', 'production'].includes(
      input.processorEnvironment,
    )
    || input.source !== 'authnet_reporting'
    || input.eventType !== 'authnet.reporting.parent.settled'
    || input.transactionType !== 'authCaptureTransaction'
    || input.transactionStatus !== 'settledSuccessfully'
    || input.responseCode !== 1
    || !Number.isInteger(input.amountCents)
    || input.amountCents <= 0
    || input.amountCents > 2_147_483_647
    || input.currency !== 'usd'
    || !isEmptyRedactedEvidence(input.evidence)
    || input.id !== deriveAuthnetSettledChargeEvidenceId(input)
  ) {
    throw new Error(
      'settled parent evidence is not an exact normalized record',
    )
  }
  exactUtc(input.batchSettlementTime, 'batchSettlementTime')
  return input
}

function canonicalCandidateDigest(
  observation: TradeseaResetProcessorObservation,
): string {
  return crypto.createHash('sha256').update(JSON.stringify({
    version: 1,
    id: observation.id,
    processorEnvironment: observation.processorEnvironment,
    source: observation.source,
    sourceEventId: observation.sourceEventId,
    eventType: observation.eventType,
    transactionId: observation.transactionId,
    parentTransactionId: observation.parentTransactionId,
    merchantReferenceId: observation.merchantReferenceId,
    transactionType: observation.transactionType,
    transactionStatus: observation.transactionStatus,
    amountCents: observation.amountCents,
    currency: observation.currency,
    payloadSha256: observation.payloadSha256,
    evidence: observation.evidence,
    sourceObservedAt: observation.sourceObservedAt,
  })).digest('hex')
}

function deriveTradeseaResetLiveKey(
  accountId: string,
  resetGeneration: number,
): string {
  return crypto
    .createHash('sha256')
    .update(
      `tradesea-reset-v1|${accountId}|${resetGeneration}`,
      'utf8',
    )
    .digest('hex')
}

function isTradeseaResetLiveKeyCollision(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const postgresError = error as {
    code?: unknown
    constraint?: unknown
  }
  return postgresError.code === '23505'
    && postgresError.constraint === 'uq_tradesea_reset_intent_live'
}

function iso(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value))
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

function mapAttempt(row: any): TradeseaResetRefundAttempt {
  return {
    id: String(row.id),
    intentId: String(row.intent_id),
    ordinal: Number(row.ordinal),
    kind: String(row.kind) as TradeseaResetRefundKind,
    state: String(row.state) as TradeseaResetRefundAttemptState,
    processorEnvironment:
      row.processor_environment === 'sandbox'
      || row.processor_environment === 'production'
        ? row.processor_environment
        : null,
    parentAuthnetTransId: String(row.parent_authnet_trans_id),
    amountCents: Number(row.amount_cents),
    currency: 'usd',
    claimToken: String(row.claim_token),
    claimedBy: String(row.claimed_by),
    leaseExpiresAt: String(iso(row.lease_expires_at)),
    requestSha256:
      row.request_sha256 == null ? null : String(row.request_sha256).trim(),
    requestStartedAt: iso(row.request_started_at),
    responseTransId:
      row.response_trans_id == null ? null : String(row.response_trans_id),
    responseCode:
      row.response_code == null ? null : String(row.response_code),
    responseSha256:
      row.response_sha256 == null ? null : String(row.response_sha256).trim(),
    submittedAt: iso(row.submitted_at),
    unknownAt: iso(row.unknown_at),
    terminalObservationId:
      row.terminal_observation_id == null
        ? null
        : String(row.terminal_observation_id),
    localResolutionId:
      row.local_resolution_id == null
        ? null
        : String(row.local_resolution_id),
    negativeResponseObservationId:
      row.negative_response_observation_id == null
        ? null
        : String(row.negative_response_observation_id),
    noEffectObservationId:
      row.no_effect_observation_id == null
        ? null
        : String(row.no_effect_observation_id),
    reconciledAt: iso(row.reconciled_at),
    lastError: row.last_error == null ? null : String(row.last_error),
    createdAt: String(iso(row.created_at)),
    updatedAt: String(iso(row.updated_at)),
  }
}

export function generateTradeseaResetRefundAttemptId(): string {
  return `tsrr${crypto.randomBytes(8).toString('hex')}`
}

export async function claimTradeseaResetRefund(input: {
  intentId: string
  kind: TradeseaResetRefundKind
  claimToken: string
  claimedBy: string
  leaseSeconds?: number
  attemptId?: string
}): Promise<TradeseaResetRefundAttempt | null> {
  await ensureSchemaStrict()
  const intentId = requiredText(input.intentId, 'intentId', 50)
  const attemptId = input.attemptId ?? generateTradeseaResetRefundAttemptId()
  if (!ATTEMPT_ID_RE.test(attemptId)) {
    throw new Error('attemptId must be a 20-character TradeSea refund refId')
  }
  if (input.kind !== 'void' && input.kind !== 'refund') {
    throw new Error('refund kind must be void or refund')
  }
  const claimToken = requiredText(input.claimToken, 'claimToken', 64)
  const claimedBy = requiredText(input.claimedBy, 'claimedBy', 100)
  const leaseSeconds = Math.min(
    600,
    Math.max(30, Math.trunc(input.leaseSeconds ?? 120)),
  )

  const { rows } = await withTradeseaResetTransaction(async (client) => {

    await lockTradeseaResetIntentVoidEvidence(client, intentId)
    return client.query(
      `WITH predecessor AS MATERIALIZED (
       SELECT prior.id
         FROM tradesea_reset_refund_attempts AS prior
        WHERE prior.intent_id = $1
          AND prior.kind = 'void'
          AND prior.state = 'confirmed_no_effect'
        ORDER BY prior.ordinal DESC
        LIMIT 1
     ),
     exact AS MATERIALIZED (
       SELECT intent.*,
              payment.id AS exact_payment_id,
              COALESCE((
                SELECT MAX(prior.ordinal)
                  FROM tradesea_reset_refund_attempts AS prior
                 WHERE prior.intent_id = intent.id
              ), 0) + 1 AS next_ordinal
         FROM tradesea_reset_purchase_intents AS intent
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status IN ('captured', 'refund_pending')
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
         AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
          AND intent.state = 'refund_pending'
          AND intent.refund_required_at IS NOT NULL
          AND intent.refund_attempt_id IS NULL
          AND intent.refund_trans_id IS NULL
          AND intent.authnet_trans_id IS NOT NULL
          AND intent.captured_at IS NOT NULL
          AND intent.dispute_state = 'none'
          AND (
            $3 = 'refund'
            OR NOT EXISTS (SELECT 1 FROM predecessor)
          )
          AND NOT EXISTS (
            SELECT 1
              FROM predecessor AS prior_no_effect
              JOIN tradesea_reset_processor_candidates AS contradiction
                ON contradiction.merchant_reference_id =
                     prior_no_effect.id
          )
        FOR UPDATE OF intent, payment
     ),
     inserted AS (
       INSERT INTO tradesea_reset_refund_attempts (
         id,
         intent_id,
         ordinal,
         kind,
         state,
         parent_authnet_trans_id,
         amount_cents,
         currency,
         claim_token,
         claimed_by,
         lease_expires_at
       )
       SELECT
         $2,
         exact.id,
         exact.next_ordinal,
         $3,
         'claimed',
         exact.authnet_trans_id,
         exact.amount_cents,
         exact.currency,
         $4,
         $5,
         NOW() + ($6::integer * INTERVAL '1 second')
       FROM exact
       RETURNING *
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refunding',
              refund_attempt_id = inserted.id,
              refund_kind = inserted.kind,
              refund_unknown_at = NULL,
              money_review_reason = NULL,
              last_error = NULL,
              row_version = intent.row_version + 1,
              updated_at = NOW()
         FROM inserted
        WHERE intent.id = inserted.intent_id
          AND intent.state = 'refund_pending'
          AND intent.refund_attempt_id IS NULL
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refunding',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM intent_transition AS transitioned
        WHERE payment.id = transitioned.payment_id
          AND payment.status IN ('captured', 'refund_pending')
        RETURNING payment.id
     )
     SELECT inserted.*
       FROM inserted
       JOIN intent_transition
         ON intent_transition.id = inserted.intent_id
       JOIN payment_transition
         ON payment_transition.id = intent_transition.payment_id`,
      [
        intentId,
        attemptId,
        input.kind,
        claimToken,
        claimedBy,
        leaseSeconds,
      ],
    )
  })
  return rows[0] ? mapAttempt(rows[0]) : null
}

async function beginTradeseaResetRefundRequestAuthority(input: {
  intentId: string
  attemptId: string
  claimToken: string
  requestSha256: string
  expectedProcessorEnvironment: 'sandbox' | 'production'
  claimedBy: string | null
  expectedKind: TradeseaResetRefundKind | null
  expectedParentTransactionId: string | null
  expectedMerchantReferenceId: string | null
  expectedAmountCents: number | null
  expectedCurrency: 'usd' | null
}): Promise<Record<string, unknown> | null> {
  const intentId = requiredText(input.intentId, 'intentId', 50)
  const attemptId = requiredText(input.attemptId, 'attemptId', 20)
  const processorEnvironment = configuredAuthnetEnvironment()
  if (processorEnvironment !== input.expectedProcessorEnvironment) {
    throw new Error(
      'configured Authorize.net environment does not match the prepared reversal',
    )
  }
  const requestSha256 = exactSha(input.requestSha256, 'requestSha256')
  await ensureSchemaStrict()
  const { rows } = await withTradeseaResetTransaction(async (client) => {
    await lockTradeseaResetIntentVoidEvidence(client, intentId)
    return client.query(
      `WITH predecessor AS MATERIALIZED (
       SELECT prior.id,
              prior.processor_environment,
              prior.parent_authnet_trans_id
         FROM tradesea_reset_refund_attempts AS prior
        WHERE prior.intent_id = $1
          AND prior.kind = 'void'
          AND prior.state = 'confirmed_no_effect'
        ORDER BY prior.ordinal DESC
        LIMIT 1
     ),
     exact AS MATERIALIZED (
       SELECT attempt.id,
              intent.authnet_ref_id AS merchant_reference_id
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
          AND intent.refund_attempt_id = attempt.id
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'refunding'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
          AND intent.state = 'refunding'
          AND intent.dispute_state = 'none'
          AND attempt.id = $2
          AND attempt.state = 'claimed'
          AND attempt.claim_token = $3
          AND (
            $6::text IS NULL
            OR attempt.claimed_by = $6
          )
          AND (
            $7::VARCHAR IS NULL
            OR (
              attempt.kind = $7
              AND intent.refund_kind = $7
            )
          )
          AND (
            $8::VARCHAR IS NULL
            OR (
              attempt.parent_authnet_trans_id = $8
              AND intent.authnet_trans_id = $8
              AND payment.authnet_trans_id = $8
            )
          )
          AND (
            $9::INTEGER IS NULL
            OR (
              attempt.amount_cents = $9
              AND intent.amount_cents = $9
              AND payment.amount = $9
            )
          )
          AND (
            $10::VARCHAR IS NULL
            OR (
              attempt.currency = $10
              AND intent.currency = $10
              AND LOWER(COALESCE(payment.currency, '')) = $10
            )
          )
          AND (
            $11::VARCHAR IS NULL
            OR (
              intent.authnet_ref_id = $11
              AND payment.order_id = $11
              AND payment.authnet_ref_id = $11
            )
          )
          AND attempt.lease_expires_at > NOW()
          AND attempt.request_started_at IS NULL
          AND attempt.kind = intent.refund_kind
          AND attempt.parent_authnet_trans_id = intent.authnet_trans_id
          AND attempt.amount_cents = intent.amount_cents
          AND LOWER(attempt.currency) = LOWER(intent.currency)
          AND (
            NOT EXISTS (SELECT 1 FROM predecessor)
            OR (
              attempt.kind = 'refund'
              AND EXISTS (
                SELECT 1
                  FROM predecessor AS prior_no_effect
                 WHERE prior_no_effect.processor_environment = $5
                   AND prior_no_effect.parent_authnet_trans_id =
                         attempt.parent_authnet_trans_id
              )
            )
          )
          AND NOT EXISTS (
            SELECT 1
              FROM predecessor AS prior_no_effect
              JOIN tradesea_reset_processor_candidates AS contradiction
                ON contradiction.merchant_reference_id =
                     prior_no_effect.id
          )
        FOR UPDATE OF attempt, intent, payment
     )
     UPDATE tradesea_reset_refund_attempts AS attempt
        SET state = 'in_flight',
            processor_environment = $5,
            request_sha256 = $4,
            request_started_at = NOW(),
            updated_at = NOW()
       FROM exact
      WHERE attempt.id = exact.id
      RETURNING attempt.*, exact.merchant_reference_id`,
      [
        intentId,
        attemptId,
        requiredText(input.claimToken, 'claimToken', 64),
        requestSha256,
        processorEnvironment,
        input.claimedBy,
        input.expectedKind,
        input.expectedParentTransactionId,
        input.expectedAmountCents,
        input.expectedCurrency,
        input.expectedMerchantReferenceId,
      ],
    )
  })
  return rows[0] ?? null
}

export async function beginTradeseaResetRefundRequest(input: {
  intentId: string
  attemptId: string
  claimToken: string
  requestSha256: string
}): Promise<boolean> {
  const expectedProcessorEnvironment = configuredAuthnetEnvironment()
  return Boolean(await beginTradeseaResetRefundRequestAuthority({
    ...input,
    expectedProcessorEnvironment,
    claimedBy: null,
    expectedKind: null,
    expectedParentTransactionId: null,
    expectedMerchantReferenceId: null,
    expectedAmountCents: null,
    expectedCurrency: null,
  }))
}

export async function beginTradeseaResetRefundRequestPermit(input: {
  intentId: string
  attemptId: string
  claimToken: string
  claimedBy: string
  requestSha256: string
  processorEnvironment: 'sandbox' | 'production'
  kind: TradeseaResetRefundKind
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  currency: 'usd'
}): Promise<TradeseaResetRefundRequestPermit | null> {
  if (
    input.processorEnvironment !== 'sandbox'
    && input.processorEnvironment !== 'production'
  ) {
    throw new Error('processorEnvironment must be sandbox or production')
  }
  const intentId = exactRequiredText(input.intentId, 'intentId', 50)
  const attemptId = exactRequiredText(input.attemptId, 'attemptId', 20)
  const claimToken = exactRequiredText(
    input.claimToken,
    'claimToken',
    64,
  )
  const claimedBy = exactRequiredText(input.claimedBy, 'claimedBy', 100)
  const requestSha256 = exactRequiredText(
    input.requestSha256,
    'requestSha256',
    64,
  )
  if (!SHA256_RE.test(requestSha256)) {
    throw new Error(
      'requestSha256 must be a lowercase SHA-256 digest',
    )
  }
  if (input.kind !== 'void' && input.kind !== 'refund') {
    throw new Error('kind must be void or refund')
  }
  const parentTransactionId = exactRequiredText(
    input.parentTransactionId,
    'parentTransactionId',
    20,
  )
  if (!AUTHNET_TRANSACTION_ID_RE.test(parentTransactionId)) {
    throw new Error('parentTransactionId is invalid')
  }
  const merchantReferenceId = exactRequiredText(
    input.merchantReferenceId,
    'merchantReferenceId',
    20,
  )
  if (!RESET_REFERENCE_ID_RE.test(merchantReferenceId)) {
    throw new Error('merchantReferenceId is invalid')
  }
  if (
    !Number.isSafeInteger(input.amountCents)
    || input.amountCents <= 0
    || input.amountCents > 2_147_483_647
  ) {
    throw new Error('amountCents is invalid')
  }
  if (input.currency !== 'usd') {
    throw new Error('currency must be usd')
  }
  const row = await beginTradeseaResetRefundRequestAuthority({
    intentId,
    attemptId,
    claimToken,
    requestSha256,
    expectedProcessorEnvironment: input.processorEnvironment,
    claimedBy,
    expectedKind: input.kind,
    expectedParentTransactionId: parentTransactionId,
    expectedMerchantReferenceId: merchantReferenceId,
    expectedAmountCents: input.amountCents,
    expectedCurrency: input.currency,
  })
  if (!row) return null
  const attempt = mapAttempt(row)
  if (
    attempt.intentId !== intentId
    || attempt.id !== attemptId
    || attempt.kind !== input.kind
    || attempt.claimedBy !== claimedBy
    || attempt.processorEnvironment !== input.processorEnvironment
    || attempt.parentAuthnetTransId !== parentTransactionId
    || row.merchant_reference_id !== merchantReferenceId
    || attempt.amountCents !== input.amountCents
    || attempt.currency !== input.currency
    || attempt.requestSha256 !== requestSha256
    || attempt.state !== 'in_flight'
    || attempt.requestStartedAt === null
  ) {
    throw new Error(
      'Authorize.net reversal permit did not return its exact authority',
    )
  }
  return {
    intentId: attempt.intentId,
    attemptId: attempt.id,
    kind: attempt.kind,
    processorEnvironment: attempt.processorEnvironment,
    parentTransactionId: attempt.parentAuthnetTransId,
    merchantReferenceId,
    amountCents: attempt.amountCents,
    currency: attempt.currency,
    requestSha256: attempt.requestSha256,
    claimedBy: attempt.claimedBy,
    startedAt: attempt.requestStartedAt,
  }
}

export async function abandonUnstartedTradeseaResetRefund(input: {
  intentId: string
  attemptId: string
  reason: string
  localResolutionId: string
}): Promise<boolean> {
  await ensureSchemaStrict()
  const reason = requiredText(input.reason, 'reason', 2_000)
  const localResolutionId = requiredText(
    input.localResolutionId,
    'localResolutionId',
    100,
  )
  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT attempt.id,
              intent.id AS exact_intent_id,
              intent.payment_id
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
          AND intent.refund_attempt_id = attempt.id
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'refunding'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
          AND intent.state = 'refunding'
          AND attempt.id = $2
          AND attempt.state = 'claimed'
          AND attempt.request_started_at IS NULL
          AND attempt.lease_expires_at <= NOW()
        FOR UPDATE OF attempt, intent, payment
     ),
     abandoned AS (
       UPDATE tradesea_reset_refund_attempts AS attempt
          SET state = 'abandoned',
              local_resolution_id = $4,
              reconciled_at = NOW(),
              last_error = $3,
              updated_at = NOW()
         FROM exact
        WHERE attempt.id = exact.id
        RETURNING attempt.intent_id
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_pending',
              refund_attempt_id = NULL,
              refund_kind = NULL,
              last_error = $3,
              row_version = intent.row_version + 1,
              updated_at = NOW()
         FROM abandoned
        WHERE intent.id = abandoned.intent_id
          AND intent.state = 'refunding'
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_pending',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM intent_transition AS transitioned
        WHERE payment.id = transitioned.payment_id
          AND payment.status = 'refunding'
        RETURNING payment.id
     )
     SELECT intent_transition.id
       FROM intent_transition
       JOIN payment_transition
         ON payment_transition.id = intent_transition.payment_id`,
    [
      requiredText(input.intentId, 'intentId', 50),
      requiredText(input.attemptId, 'attemptId', 20),
      reason,
      localResolutionId,
    ],
  )
  return Boolean(rows[0])
}

export async function recordTradeseaResetRefundSubmitted(input: {
  intentId: string
  attemptId: string
  responseTransId: string
  responseCode: string
  responseSha256: string
}): Promise<boolean> {
  await ensureSchemaStrict()
  const responseCode = requiredText(
    input.responseCode,
    'responseCode',
    20,
  )
  if (responseCode !== '1') {
    throw new Error(
      'submitted reversal evidence requires Authorize.net response code 1',
    )
  }
  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT attempt.id
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
          AND intent.refund_attempt_id = attempt.id
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'refunding'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
          AND intent.state = 'refunding'
          AND attempt.id = $2
          AND attempt.state = 'in_flight'
        FOR UPDATE OF attempt, intent, payment
     )
     UPDATE tradesea_reset_refund_attempts AS attempt
        SET state = 'submitted',
            response_trans_id = $3,
            response_code = $4,
            response_sha256 = $5,
            submitted_at = NOW(),
            last_error = NULL,
            updated_at = NOW()
       FROM exact
      WHERE attempt.id = exact.id
      RETURNING attempt.id`,
    [
      requiredText(input.intentId, 'intentId', 50),
      requiredText(input.attemptId, 'attemptId', 20),
      requiredText(input.responseTransId, 'responseTransId', 64),
      responseCode,
      exactSha(input.responseSha256, 'responseSha256'),
    ],
  )
  return Boolean(rows[0])
}

export async function recordTradeseaResetVoidRefusal(input: {
  intentId: string
  attemptId: string
  evidence: NormalizedAuthnetVoidRefusalEvidence
}): Promise<TradeseaResetVoidRefusalResult | null> {
  await ensureSchemaStrict()
  const intentId = requiredText(input.intentId, 'intentId', 50)
  const attemptId = requiredText(input.attemptId, 'attemptId', 20)
  const evidence = validateVoidRefusalEvidence(input.evidence)
  if (attemptId !== evidence.attemptId) {
    throw new Error('void refusal evidence identity is invalid')
  }
  const reason =
    `Authorize.net void was not approved (response `
    + `${evidence.responseCode}, reason ${evidence.reasonCode}); `
    + 'settled-parent proof is required before refund handoff.'

  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT attempt.id AS attempt_id,
              attempt.intent_id,
              attempt.state AS attempt_state,
              attempt.processor_environment,
              BTRIM(attempt.request_sha256) AS request_sha256,
              attempt.parent_authnet_trans_id,
              attempt.amount_cents,
              attempt.currency,
              attempt.negative_response_observation_id,
              intent.authnet_ref_id,
              intent.payment_id
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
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
        WHERE attempt.id = $2
          AND attempt.intent_id = $1
          AND attempt.kind = 'void'
          AND attempt.processor_environment = $4
          AND BTRIM(attempt.request_sha256) = $5
          AND attempt.request_started_at IS NOT NULL
          AND attempt.parent_authnet_trans_id = intent.authnet_trans_id
          AND attempt.amount_cents = intent.amount_cents
          AND attempt.currency = intent.currency
          AND (
            (
              attempt.state = 'in_flight'
              AND attempt.negative_response_observation_id IS NULL
              AND attempt.no_effect_observation_id IS NULL
              AND attempt.terminal_observation_id IS NULL
              AND attempt.local_resolution_id IS NULL
              AND attempt.reconciled_at IS NULL
              AND intent.refund_attempt_id = attempt.id
              AND intent.refund_kind = 'void'
              AND intent.state = 'refunding'
              AND payment.status = 'refunding'
            )
            OR (
              attempt.state IN (
                'not_approved',
                'needs_review',
                'succeeded',
                'confirmed_no_effect'
              )
              AND attempt.negative_response_observation_id = $3
            )
          )
        FOR UPDATE OF attempt, intent, payment
     ),
     inserted AS (
       INSERT INTO tradesea_reset_void_refusal_observations (
         id,
         intent_id,
         attempt_id,
         processor_environment,
         request_sha256,
         parent_transaction_id,
         merchant_reference_id,
         amount_cents,
         currency,
         source,
         event_type,
         response_code,
         response_transaction_id,
         reason_code,
         response_sha256,
         evidence_json
       )
       SELECT
         $3,
         exact.intent_id,
         exact.attempt_id,
         $4,
         $5,
         exact.parent_authnet_trans_id,
         exact.authnet_ref_id,
         exact.amount_cents,
         exact.currency,
         'authnet_sync',
         'authnet.sync.void.not_approved',
         $6,
         $7,
         $8,
         $9,
         '{}'::jsonb
       FROM exact
       WHERE exact.attempt_state = 'in_flight'
       ON CONFLICT DO NOTHING
       RETURNING *
     ),
     ready AS MATERIALIZED (
       SELECT * FROM inserted
       UNION ALL
       SELECT existing.*
         FROM tradesea_reset_void_refusal_observations AS existing
         JOIN exact
           ON existing.id = $3
          AND existing.intent_id = exact.intent_id
          AND existing.attempt_id = exact.attempt_id
          AND existing.processor_environment = $4
          AND BTRIM(existing.request_sha256) = $5
          AND existing.parent_transaction_id =
                exact.parent_authnet_trans_id
          AND existing.merchant_reference_id = exact.authnet_ref_id
          AND existing.amount_cents = exact.amount_cents
          AND existing.currency = exact.currency
          AND existing.source = 'authnet_sync'
          AND existing.event_type =
                'authnet.sync.void.not_approved'
          AND existing.response_code = $6
          AND existing.response_transaction_id IS NOT DISTINCT FROM $7
          AND existing.reason_code = $8
          AND BTRIM(existing.response_sha256) = $9
          AND existing.evidence_json = '{}'::jsonb
        WHERE NOT EXISTS (SELECT 1 FROM inserted)
     ),
     attempt_transition AS (
       UPDATE tradesea_reset_refund_attempts AS attempt
          SET state = 'not_approved',
              negative_response_observation_id = ready.id,
              last_error = $10,
              updated_at = clock_timestamp()
         FROM exact,
              ready
        WHERE attempt.id = exact.attempt_id
          AND attempt.intent_id = exact.intent_id
          AND attempt.state = 'in_flight'
          AND attempt.negative_response_observation_id IS NULL
        RETURNING attempt.intent_id
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_review',
              refund_unknown_at = NULL,
              money_review_reason = $10,
              last_error = $10,
              row_version = intent.row_version + 1,
              updated_at = clock_timestamp()
         FROM attempt_transition
        WHERE intent.id = attempt_transition.intent_id
          AND intent.state = 'refunding'
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_review',
              updated_at = clock_timestamp() AT TIME ZONE 'UTC'
         FROM intent_transition
        WHERE payment.id = intent_transition.payment_id
          AND payment.status = 'refunding'
        RETURNING payment.id
     ),
     result AS (
       SELECT 'recorded'::VARCHAR AS disposition
         FROM attempt_transition
         JOIN intent_transition
           ON intent_transition.id = attempt_transition.intent_id
         JOIN payment_transition
           ON payment_transition.id = intent_transition.payment_id
       UNION ALL
       SELECT 'replayed'::VARCHAR AS disposition
         FROM exact
         JOIN ready
           ON ready.id = exact.negative_response_observation_id
        WHERE exact.attempt_state IN (
          'not_approved',
          'needs_review',
          'succeeded',
          'confirmed_no_effect'
        )
          AND NOT EXISTS (SELECT 1 FROM attempt_transition)
     )
     SELECT disposition
       FROM result
      LIMIT 1`,
    [
      intentId,
      attemptId,
      evidence.id,
      evidence.processorEnvironment,
      evidence.requestSha256,
      evidence.responseCode,
      evidence.responseTransactionId,
      evidence.reasonCode,
      evidence.responseSha256,
      reason,
    ],
  )
  if (rows[0]?.disposition === 'recorded') return 'recorded'
  if (rows[0]?.disposition === 'replayed') return 'replayed'

  const replay = await sql.query(
    `SELECT existing.id
       FROM tradesea_reset_void_refusal_observations AS existing
       JOIN tradesea_reset_refund_attempts AS attempt
         ON attempt.id = existing.attempt_id
        AND attempt.intent_id = existing.intent_id
       JOIN tradesea_reset_purchase_intents AS intent
         ON intent.id = existing.intent_id
        AND intent.authnet_ref_id = existing.merchant_reference_id
        AND intent.authnet_trans_id =
              existing.parent_transaction_id
        AND intent.amount_cents = existing.amount_cents
        AND intent.currency = existing.currency
      WHERE existing.id = $3
        AND existing.intent_id = $1
        AND existing.attempt_id = $2
        AND existing.processor_environment = $4
        AND BTRIM(existing.request_sha256) = $5
        AND existing.parent_transaction_id =
              attempt.parent_authnet_trans_id
        AND existing.amount_cents = attempt.amount_cents
        AND existing.currency = attempt.currency
        AND existing.source = 'authnet_sync'
        AND existing.event_type =
              'authnet.sync.void.not_approved'
        AND existing.response_code = $6
        AND existing.response_transaction_id IS NOT DISTINCT FROM $7
        AND existing.reason_code = $8
        AND BTRIM(existing.response_sha256) = $9
        AND existing.evidence_json = '{}'::jsonb
      LIMIT 1`,
    [
      intentId,
      attemptId,
      evidence.id,
      evidence.processorEnvironment,
      evidence.requestSha256,
      evidence.responseCode,
      evidence.responseTransactionId,
      evidence.reasonCode,
      evidence.responseSha256,
    ],
  )
  if (replay.rows[0]) return 'replayed'
  return null
}

export function generateTradeseaResetVoidNoEffectProbeId(): string {
  return `anprb_${crypto.randomBytes(16).toString('hex')}`
}

export async function beginTradeseaResetVoidNoEffectProbe(input: {
  intentId: string
  attemptId: string
  probeId?: string
}): Promise<TradeseaResetVoidNoEffectProbePermit | null> {
  await ensureSchemaStrict()
  const intentId = requiredText(input.intentId, 'intentId', 50)
  const attemptId = requiredText(input.attemptId, 'attemptId', 20)
  const probeId =
    input.probeId ?? generateTradeseaResetVoidNoEffectProbeId()
  if (!AUTHNET_NO_EFFECT_PROBE_ID_RE.test(probeId)) {
    throw new Error('probeId is invalid')
  }

  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT attempt.id AS attempt_id,
              attempt.intent_id,
              attempt.processor_environment,
              BTRIM(attempt.request_sha256) AS request_sha256,
              attempt.parent_authnet_trans_id,
              attempt.amount_cents,
              attempt.currency,
              attempt.negative_response_observation_id,
              intent.authnet_ref_id,
              refusal.recorded_txid
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
          AND intent.refund_attempt_id = attempt.id
          AND intent.refund_kind = 'void'
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'refund_review'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
         JOIN tradesea_reset_void_refusal_observations AS refusal
           ON refusal.id =
                attempt.negative_response_observation_id
          AND refusal.attempt_id = attempt.id
          AND refusal.intent_id = attempt.intent_id
          AND refusal.processor_environment =
                attempt.processor_environment
          AND BTRIM(refusal.request_sha256) =
                BTRIM(attempt.request_sha256)
          AND refusal.parent_transaction_id =
                attempt.parent_authnet_trans_id
          AND refusal.merchant_reference_id = intent.authnet_ref_id
          AND refusal.amount_cents = attempt.amount_cents
          AND refusal.currency = attempt.currency
        WHERE attempt.id = $2
          AND attempt.intent_id = $1
          AND attempt.kind = 'void'
          AND attempt.state = 'not_approved'
          AND attempt.no_effect_observation_id IS NULL
          AND attempt.terminal_observation_id IS NULL
          AND attempt.local_resolution_id IS NULL
          AND attempt.reconciled_at IS NULL
          AND intent.state = 'refund_review'
          AND intent.dispute_state = 'none'
          AND intent.authnet_trans_id =
                attempt.parent_authnet_trans_id
          AND intent.amount_cents = attempt.amount_cents
          AND intent.currency = attempt.currency
          AND NOT EXISTS (
            SELECT 1
              FROM tradesea_reset_processor_candidates AS contradiction
             WHERE contradiction.merchant_reference_id = attempt.id
          )
        FOR UPDATE OF attempt, intent, payment
     ),
     inserted AS (
       INSERT INTO tradesea_reset_void_no_effect_probes (
         id,
         refusal_observation_id,
         intent_id,
         attempt_id,
         processor_environment,
         request_sha256,
         parent_transaction_id,
         merchant_reference_id,
         amount_cents,
         currency,
         refusal_recorded_txid
       )
       SELECT
         $3,
         exact.negative_response_observation_id,
         exact.intent_id,
         exact.attempt_id,
         exact.processor_environment,
         exact.request_sha256,
         exact.parent_authnet_trans_id,
         exact.authnet_ref_id,
         exact.amount_cents,
         exact.currency,
         exact.recorded_txid
       FROM exact
       ON CONFLICT DO NOTHING
       RETURNING *
     ),
     ready AS MATERIALIZED (
       SELECT * FROM inserted
       UNION ALL
       SELECT existing.*
         FROM tradesea_reset_void_no_effect_probes AS existing
         JOIN exact
           ON existing.refusal_observation_id =
                exact.negative_response_observation_id
          AND existing.intent_id = exact.intent_id
          AND existing.attempt_id = exact.attempt_id
          AND existing.processor_environment =
                exact.processor_environment
          AND BTRIM(existing.request_sha256) = exact.request_sha256
          AND existing.parent_transaction_id =
                exact.parent_authnet_trans_id
          AND existing.merchant_reference_id = exact.authnet_ref_id
          AND existing.amount_cents = exact.amount_cents
          AND existing.currency = exact.currency
          AND existing.refusal_recorded_txid = exact.recorded_txid
        WHERE NOT EXISTS (SELECT 1 FROM inserted)
     )
     SELECT id,
            intent_id,
            attempt_id,
            processor_environment,
            parent_transaction_id,
            merchant_reference_id,
            amount_cents,
            currency,
            started_at
       FROM ready
      LIMIT 1`,
    [intentId, attemptId, probeId],
  )
  let row = rows[0]
  if (!row) {

    const replay = await sql.query(
      `SELECT probe.id,
              probe.intent_id,
              probe.attempt_id,
              probe.processor_environment,
              probe.parent_transaction_id,
              probe.merchant_reference_id,
              probe.amount_cents,
              probe.currency,
              probe.started_at
         FROM tradesea_reset_void_no_effect_probes AS probe
         JOIN tradesea_reset_void_refusal_observations AS refusal
           ON refusal.id = probe.refusal_observation_id
          AND refusal.intent_id = probe.intent_id
          AND refusal.attempt_id = probe.attempt_id
          AND refusal.recorded_txid = probe.refusal_recorded_txid
         JOIN tradesea_reset_refund_attempts AS attempt
           ON attempt.id = probe.attempt_id
          AND attempt.intent_id = probe.intent_id
          AND attempt.negative_response_observation_id = refusal.id
          AND attempt.state = 'not_approved'
          AND attempt.no_effect_observation_id IS NULL
          AND attempt.terminal_observation_id IS NULL
          AND attempt.local_resolution_id IS NULL
          AND attempt.reconciled_at IS NULL
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = probe.intent_id
          AND intent.refund_attempt_id = attempt.id
          AND intent.refund_kind = 'void'
          AND intent.state = 'refund_review'
          AND intent.dispute_state = 'none'
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.status = 'refund_review'
        WHERE probe.intent_id = $1
          AND probe.attempt_id = $2
          AND NOT EXISTS (
            SELECT 1
              FROM tradesea_reset_processor_candidates AS contradiction
             WHERE contradiction.merchant_reference_id = probe.attempt_id
          )
        LIMIT 1`,
      [intentId, attemptId],
    )
    row = replay.rows[0]
  }
  if (!row) return null
  return {
    id: String(row.id),
    intentId: String(row.intent_id),
    attemptId: String(row.attempt_id),
    processorEnvironment: row.processor_environment,
    parentTransactionId: String(row.parent_transaction_id),
    merchantReferenceId: String(row.merchant_reference_id),
    amountCents: Number(row.amount_cents),
    currency: 'usd',
    startedAt: String(iso(row.started_at)),
  }
}

export async function confirmTradeseaResetVoidNoEffect(input: {
  intentId: string
  attemptId: string
  evidence: NormalizedAuthnetSettledChargeEvidence
}): Promise<TradeseaResetVoidNoEffectResult | null> {
  await ensureSchemaStrict()
  const intentId = requiredText(input.intentId, 'intentId', 50)
  const attemptId = requiredText(input.attemptId, 'attemptId', 20)
  const evidence = validateSettledParentEvidence(input.evidence)

  const { rows } = await withTradeseaResetTransaction(async (client) => {
    await lockTradeseaResetAttemptEvidence(client, attemptId)
    const replay = await client.query(
      `SELECT existing.id,
              EXISTS (
                SELECT 1
                  FROM tradesea_reset_processor_candidates AS contradiction
                 WHERE contradiction.merchant_reference_id =
                       existing.attempt_id
              ) AS has_contradiction
         FROM tradesea_reset_settled_parent_observations AS existing
         JOIN tradesea_reset_void_no_effect_probes AS probe
           ON probe.id = existing.probe_id
          AND probe.id = $3
          AND probe.attempt_id = existing.attempt_id
          AND probe.intent_id = existing.intent_id
         JOIN tradesea_reset_void_refusal_observations AS refusal
           ON refusal.id = existing.refusal_observation_id
          AND refusal.id = probe.refusal_observation_id
          AND refusal.attempt_id = existing.attempt_id
          AND refusal.intent_id = existing.intent_id
        WHERE existing.id = $8
          AND existing.intent_id = $1
          AND existing.attempt_id = $2
          AND existing.processor_environment = $4
          AND existing.parent_transaction_id = $5
          AND existing.transaction_id = $5
          AND existing.merchant_reference_id = $6
          AND existing.amount_cents = $7
          AND existing.currency = 'usd'
          AND existing.source = 'authnet_reporting'
          AND existing.event_type =
                'authnet.reporting.parent.settled'
          AND existing.transaction_type = 'authCaptureTransaction'
          AND existing.transaction_status = 'settledSuccessfully'
          AND existing.response_code = 1
          AND existing.batch_id = $9
          AND existing.batch_settlement_time = $10::timestamptz
          AND BTRIM(existing.payload_sha256) = $11
          AND existing.evidence_json = '{}'::jsonb
        LIMIT 1`,
      [
        intentId,
        attemptId,
        evidence.probeId,
        evidence.processorEnvironment,
        evidence.transactionId,
        evidence.merchantReferenceId,
        evidence.amountCents,
        evidence.id,
        evidence.batchId,
        evidence.batchSettlementTime,
        evidence.payloadSha256,
      ],
    )
    if (replay.rows[0]) {
      return {
        rows: [{
          disposition:
            replay.rows[0].has_contradiction === true
              ? 'conflicted'
              : 'replayed',
        }],
      }
    }
    return client.query(
      `WITH exact AS MATERIALIZED (
       SELECT attempt.id AS attempt_id,
              attempt.intent_id,
              attempt.state AS attempt_state,
              attempt.processor_environment,
              BTRIM(attempt.request_sha256) AS request_sha256,
              attempt.parent_authnet_trans_id,
              attempt.amount_cents,
              attempt.currency,
              attempt.negative_response_observation_id,
              attempt.no_effect_observation_id,
              intent.authnet_ref_id,
              intent.payment_id,
              refusal.recorded_txid AS refusal_recorded_txid,
              probe.id AS probe_id,
              probe.issued_txid AS probe_issued_txid
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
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
         JOIN tradesea_reset_void_refusal_observations AS refusal
           ON refusal.id =
                attempt.negative_response_observation_id
          AND refusal.attempt_id = attempt.id
          AND refusal.intent_id = attempt.intent_id
         JOIN tradesea_reset_void_no_effect_probes AS probe
           ON probe.id = $3
          AND probe.refusal_observation_id = refusal.id
          AND probe.attempt_id = attempt.id
          AND probe.intent_id = attempt.intent_id
          AND probe.processor_environment =
                attempt.processor_environment
          AND BTRIM(probe.request_sha256) =
                BTRIM(attempt.request_sha256)
          AND probe.parent_transaction_id =
                attempt.parent_authnet_trans_id
          AND probe.merchant_reference_id = intent.authnet_ref_id
          AND probe.amount_cents = attempt.amount_cents
          AND probe.currency = attempt.currency
          AND probe.refusal_recorded_txid = refusal.recorded_txid
        WHERE attempt.id = $2
          AND attempt.intent_id = $1
          AND attempt.kind = 'void'
          AND attempt.processor_environment = $4
          AND attempt.parent_authnet_trans_id = $5
          AND intent.authnet_ref_id = $6
          AND attempt.amount_cents = $7
          AND attempt.currency = 'usd'
          AND attempt.state = 'not_approved'
          AND attempt.no_effect_observation_id IS NULL
          AND attempt.terminal_observation_id IS NULL
          AND attempt.local_resolution_id IS NULL
          AND attempt.reconciled_at IS NULL
          AND intent.refund_attempt_id = attempt.id
          AND intent.refund_kind = 'void'
          AND intent.state = 'refund_review'
          AND intent.dispute_state = 'none'
          AND payment.status = 'refund_review'
          AND NOT EXISTS (
            SELECT 1
              FROM tradesea_reset_processor_candidates AS contradiction
             WHERE contradiction.merchant_reference_id = attempt.id
          )
        FOR UPDATE OF attempt, intent, payment
     ),
     inserted AS (
       INSERT INTO tradesea_reset_settled_parent_observations (
         id,
         probe_id,
         refusal_observation_id,
         intent_id,
         attempt_id,
         processor_environment,
         request_sha256,
         parent_transaction_id,
         merchant_reference_id,
         amount_cents,
         currency,
         refusal_recorded_txid,
         probe_issued_txid,
         source,
         event_type,
         transaction_id,
         transaction_type,
         transaction_status,
         response_code,
         batch_id,
         batch_settlement_time,
         payload_sha256,
         evidence_json
       )
       SELECT
         $8,
         exact.probe_id,
         exact.negative_response_observation_id,
         exact.intent_id,
         exact.attempt_id,
         exact.processor_environment,
         exact.request_sha256,
         exact.parent_authnet_trans_id,
         exact.authnet_ref_id,
         exact.amount_cents,
         exact.currency,
         exact.refusal_recorded_txid,
         exact.probe_issued_txid,
         'authnet_reporting',
         'authnet.reporting.parent.settled',
         $5,
         'authCaptureTransaction',
         'settledSuccessfully',
         1,
         $9,
         $10::timestamptz,
         $11,
         '{}'::jsonb
       FROM exact
       WHERE exact.attempt_state = 'not_approved'
       ON CONFLICT DO NOTHING
       RETURNING *
     ),
     ready AS MATERIALIZED (
       SELECT * FROM inserted
       UNION ALL
       SELECT existing.*
         FROM tradesea_reset_settled_parent_observations AS existing
         JOIN exact
           ON existing.id = $8
          AND existing.probe_id = exact.probe_id
          AND existing.refusal_observation_id =
                exact.negative_response_observation_id
          AND existing.intent_id = exact.intent_id
          AND existing.attempt_id = exact.attempt_id
          AND existing.processor_environment =
                exact.processor_environment
          AND BTRIM(existing.request_sha256) = exact.request_sha256
          AND existing.parent_transaction_id =
                exact.parent_authnet_trans_id
          AND existing.merchant_reference_id = exact.authnet_ref_id
          AND existing.amount_cents = exact.amount_cents
          AND existing.currency = exact.currency
          AND existing.refusal_recorded_txid =
                exact.refusal_recorded_txid
          AND existing.probe_issued_txid = exact.probe_issued_txid
          AND existing.source = 'authnet_reporting'
          AND existing.event_type =
                'authnet.reporting.parent.settled'
          AND existing.transaction_id = $5
          AND existing.transaction_type = 'authCaptureTransaction'
          AND existing.transaction_status = 'settledSuccessfully'
          AND existing.response_code = 1
          AND existing.batch_id = $9
          AND existing.batch_settlement_time = $10::timestamptz
          AND BTRIM(existing.payload_sha256) = $11
          AND existing.evidence_json = '{}'::jsonb
        WHERE NOT EXISTS (SELECT 1 FROM inserted)
     ),
     attempt_transition AS (
       UPDATE tradesea_reset_refund_attempts AS attempt
          SET state = 'confirmed_no_effect',
              no_effect_observation_id = ready.id,
              reconciled_at = clock_timestamp(),
              updated_at = clock_timestamp()
         FROM exact,
              ready
        WHERE attempt.id = exact.attempt_id
          AND attempt.intent_id = exact.intent_id
          AND attempt.state = 'not_approved'
          AND attempt.no_effect_observation_id IS NULL
        RETURNING attempt.intent_id
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_pending',
              refund_attempt_id = NULL,
              refund_kind = NULL,
              refund_unknown_at = NULL,
              money_review_reason = NULL,
              last_error = NULL,
              row_version = intent.row_version + 1,
              updated_at = clock_timestamp()
         FROM attempt_transition
        WHERE intent.id = attempt_transition.intent_id
          AND intent.state = 'refund_review'
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_pending',
              updated_at = clock_timestamp() AT TIME ZONE 'UTC'
         FROM intent_transition
        WHERE payment.id = intent_transition.payment_id
          AND payment.status = 'refund_review'
        RETURNING payment.id
     ),
     result AS (
       SELECT 'confirmed'::VARCHAR AS disposition
         FROM attempt_transition
         JOIN intent_transition
           ON intent_transition.id = attempt_transition.intent_id
         JOIN payment_transition
           ON payment_transition.id = intent_transition.payment_id
     )
     SELECT disposition
       FROM result
      LIMIT 1`,
      [
        intentId,
        attemptId,
        evidence.probeId,
        evidence.processorEnvironment,
        evidence.transactionId,
        evidence.merchantReferenceId,
        evidence.amountCents,
        evidence.id,
        evidence.batchId,
        evidence.batchSettlementTime,
        evidence.payloadSha256,
      ],
    )
  })
  if (rows[0]?.disposition === 'confirmed') return 'confirmed'
  if (rows[0]?.disposition === 'replayed') return 'replayed'
  return null
}

export async function recordTradeseaResetRefundUnknown(input: {
  intentId: string
  attemptId: string
  reason: string
}): Promise<boolean> {
  await ensureSchemaStrict()
  const reason = requiredText(input.reason, 'reason', 2_000)
  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT attempt.id,
              intent.id AS exact_intent_id,
              intent.payment_id
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
          AND intent.refund_attempt_id = attempt.id
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status = 'refunding'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
          AND intent.state = 'refunding'
          AND attempt.id = $2
          AND attempt.state = 'in_flight'
        FOR UPDATE OF attempt, intent, payment
     ),
     attempt_transition AS (
       UPDATE tradesea_reset_refund_attempts AS attempt
          SET state = 'unknown',
              unknown_at = NOW(),
              last_error = $3,
              updated_at = NOW()
         FROM exact
        WHERE attempt.id = exact.id
        RETURNING attempt.intent_id
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_unknown',
              refund_unknown_at = NOW(),
              money_review_reason = $3,
              last_error = $3,
              row_version = intent.row_version + 1,
              updated_at = NOW()
         FROM attempt_transition AS transitioned
        WHERE intent.id = transitioned.intent_id
          AND intent.state = 'refunding'
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_unknown',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM intent_transition AS transitioned
        WHERE payment.id = transitioned.payment_id
          AND payment.status = 'refunding'
        RETURNING payment.id
     )
     SELECT intent_transition.id
       FROM intent_transition
       JOIN payment_transition
         ON payment_transition.id = intent_transition.payment_id`,
    [
      requiredText(input.intentId, 'intentId', 50),
      requiredText(input.attemptId, 'attemptId', 20),
      reason,
    ],
  )
  return Boolean(rows[0])
}

export async function markTradeseaResetRefundNeedsReview(input: {
  intentId: string
  attemptId: string
  reason: string
}): Promise<boolean> {
  await ensureSchemaStrict()
  const reason = requiredText(input.reason, 'reason', 2_000)
  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT attempt.id,
              intent.id AS exact_intent_id,
              intent.payment_id
         FROM tradesea_reset_refund_attempts AS attempt
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
          AND intent.refund_attempt_id = attempt.id
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = intent.amount_cents
          AND LOWER(COALESCE(payment.currency, '')) =
                LOWER(intent.currency)
          AND payment.status IN ('refunding', 'refund_unknown')
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) = 'tradesea'
          AND payment.order_id = intent.authnet_ref_id
          AND payment.authnet_ref_id = intent.authnet_ref_id
          AND payment.authnet_trans_id = intent.authnet_trans_id
        WHERE intent.id = $1
          AND intent.state IN ('refunding', 'refund_unknown')
          AND attempt.id = $2
          AND attempt.state IN ('in_flight', 'submitted', 'unknown')
        FOR UPDATE OF attempt, intent, payment
     ),
     attempt_transition AS (
       UPDATE tradesea_reset_refund_attempts AS attempt
          SET state = 'needs_review',
              last_error = $3,
              updated_at = NOW()
         FROM exact
        WHERE attempt.id = exact.id
        RETURNING attempt.intent_id
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_review',
              refund_unknown_at = CASE
                WHEN intent.state = 'refund_unknown'
                  THEN intent.refund_unknown_at
                ELSE NULL
              END,
              money_review_reason = $3,
              last_error = $3,
              row_version = intent.row_version + 1,
              updated_at = NOW()
         FROM attempt_transition AS transitioned
        WHERE intent.id = transitioned.intent_id
          AND intent.state IN ('refunding', 'refund_unknown')
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_review',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM intent_transition AS transitioned
        WHERE payment.id = transitioned.payment_id
          AND payment.status IN ('refunding', 'refund_unknown')
        RETURNING payment.id
     )
     SELECT intent_transition.id
       FROM intent_transition
       JOIN payment_transition
         ON payment_transition.id = intent_transition.payment_id`,
    [
      requiredText(input.intentId, 'intentId', 50),
      requiredText(input.attemptId, 'attemptId', 20),
      reason,
    ],
  )
  return Boolean(rows[0])
}

function terminalStatusFor(kind: TradeseaResetRefundKind): string {
  return kind === 'refund' ? 'refundSettledSuccessfully' : 'voided'
}

function validateProcessorObservation(
  input: TradeseaResetProcessorObservation,
): TradeseaResetProcessorObservation {
  const observation: TradeseaResetProcessorObservation = {
    ...input,
    id: requiredText(input.id, 'observation.id', 100),
    sourceEventId: requiredText(
      input.sourceEventId,
      'sourceEventId',
      150,
    ),
    eventType: requiredText(input.eventType, 'eventType', 80),
    transactionId: requiredText(
      input.transactionId,
      'transactionId',
      64,
    ),
    parentTransactionId: requiredText(
      input.parentTransactionId,
      'parentTransactionId',
      64,
    ),
    merchantReferenceId: requiredText(
      input.merchantReferenceId,
      'merchantReferenceId',
      20,
    ),
    payloadSha256: exactSha(input.payloadSha256, 'payloadSha256'),
    sourceObservedAt: exactUtc(
      input.sourceObservedAt,
      'sourceObservedAt',
    ),
  }
  if (
    observation.id !== input.id
    || observation.sourceEventId !== input.sourceEventId
    || observation.eventType !== input.eventType
    || observation.transactionId !== input.transactionId
    || observation.parentTransactionId !== input.parentTransactionId
    || observation.merchantReferenceId !== input.merchantReferenceId
    || !AUTHNET_OBSERVATION_ID_RE.test(observation.id)
    || !ATTEMPT_ID_RE.test(observation.merchantReferenceId)
    || !AUTHNET_TRANSACTION_ID_RE.test(observation.transactionId)
    || !AUTHNET_TRANSACTION_ID_RE.test(
      observation.parentTransactionId,
    )
    || !['sandbox', 'production'].includes(
      observation.processorEnvironment,
    )
    || !observation.sourceEventId.startsWith(
      `${observation.processorEnvironment}:`,
    )
    || ![
      'authnet_webhook',
      'authnet_reporting',
    ].includes(observation.source)
    || !Number.isInteger(observation.amountCents)
    || observation.amountCents <= 0
    || observation.currency !== 'usd'
    || !['voidTransaction', 'refundTransaction'].includes(
      observation.transactionType,
    )
  ) {
    throw new Error('processor observation identity is invalid')
  }
  if (
    !observation.evidence
    || typeof observation.evidence !== 'object'
    || Array.isArray(observation.evidence)
    || Object.keys(observation.evidence).length !== 0
  ) {
    throw new Error(
      'processor observation evidence must be an empty redacted projection',
    )
  }
  const sourceObservedAt = new Date(observation.sourceObservedAt)
  const expectedKind: TradeseaResetRefundKind =
    observation.transactionType === 'refundTransaction' ? 'refund' : 'void'
  if (
    !Number.isFinite(sourceObservedAt.getTime())
    || observation.transactionStatus !== terminalStatusFor(expectedKind)
    || (
      expectedKind === 'refund'
      && (
        observation.transactionId === observation.parentTransactionId
        || (
          observation.source === 'authnet_webhook'
          && observation.eventType
            !== 'net.authorize.payment.refund.created'
        )
        || (
          observation.source === 'authnet_reporting'
          && observation.eventType
            !== 'authnet.reporting.refund.settled'
        )
      )
    )
    || (
      expectedKind === 'void'
      && (
        observation.source !== 'authnet_webhook'
        || observation.eventType
          !== 'net.authorize.payment.void.created'
        || observation.transactionId
          !== observation.parentTransactionId
      )
    )
  ) {
    throw new Error('processor observation is not terminal reversal evidence')
  }

  const expectedObservationId = deriveAuthnetReversalObservationId({
    source: observation.source,
    sourceEventId: observation.sourceEventId,
    transactionId: observation.transactionId,
    parentTransactionId: observation.parentTransactionId,
    merchantReferenceId: observation.merchantReferenceId,
    payloadSha256: observation.payloadSha256,
  })
  if (observation.id !== expectedObservationId) {
    throw new Error('processor observation canonical ID is invalid')
  }
  return observation
}

async function persistProcessorCandidate(
  observation: TradeseaResetProcessorObservation,
): Promise<{
  candidateId: string
  candidateSha256: string
}> {
  const candidateSha256 = canonicalCandidateDigest(observation)
  const candidateId = `ancand_${candidateSha256}`
  return withTradeseaResetTransaction(async (client) => {
    await lockTradeseaResetAttemptEvidence(
      client,
      observation.merchantReferenceId,
    )
    await client.query(
      `INSERT INTO tradesea_reset_processor_candidates (
       id,
       candidate_sha256,
       normalized_observation_id,
       processor_environment,
       source,
       source_event_id,
       event_type,
       transaction_id,
       parent_transaction_id,
       merchant_reference_id,
       transaction_type,
       transaction_status,
       amount_cents,
       currency,
       payload_sha256,
       evidence_json,
       source_observed_at
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9,
       $10, $11, $12, $13, $14, $15, $16::jsonb,
       $17::timestamptz
     )
     ON CONFLICT (id) DO NOTHING`,
      [
        candidateId,
        candidateSha256,
        observation.id,
        observation.processorEnvironment,
        observation.source,
        observation.sourceEventId,
        observation.eventType,
        observation.transactionId,
        observation.parentTransactionId,
        observation.merchantReferenceId,
        observation.transactionType,
        observation.transactionStatus,
        observation.amountCents,
        observation.currency,
        observation.payloadSha256,
        JSON.stringify(observation.evidence),

        observation.sourceObservedAt,
      ],
    )

    const exact = await client.query(
      `SELECT id
       FROM tradesea_reset_processor_candidates
      WHERE id = $1
        AND BTRIM(candidate_sha256) = $2
        AND normalized_observation_id = $3
        AND processor_environment = $4
        AND source = $5
        AND source_event_id = $6
        AND event_type = $7
        AND transaction_id = $8
        AND parent_transaction_id = $9
        AND merchant_reference_id = $10
        AND transaction_type = $11
        AND transaction_status = $12
        AND amount_cents = $13
        AND currency = $14
        AND BTRIM(payload_sha256) = $15
        AND evidence_json = $16::jsonb
        AND source_observed_at = $17::timestamptz
      LIMIT 1`,
      [
        candidateId,
        candidateSha256,
        observation.id,
        observation.processorEnvironment,
        observation.source,
        observation.sourceEventId,
        observation.eventType,
        observation.transactionId,
        observation.parentTransactionId,
        observation.merchantReferenceId,
        observation.transactionType,
        observation.transactionStatus,
        observation.amountCents,
        observation.currency,
        observation.payloadSha256,
        JSON.stringify(observation.evidence),
        observation.sourceObservedAt,
      ],
    )
    if (!exact.rows[0]) {
      throw new Error('processor candidate identity collision')
    }
    return { candidateId, candidateSha256 }
  })
}

async function claimProcessorCandidateIdentity(
  candidateId: string,
): Promise<'owned' | 'conflicted'> {
  for (let attempt = 0; attempt < 4; attempt++) {
    await sql.query(
      `INSERT INTO tradesea_reset_processor_identity_claims (
         candidate_id,
         normalized_observation_id,
         processor_environment,
         source,
         source_event_id,
         transaction_id
       )
       SELECT
         candidate.id,
         candidate.normalized_observation_id,
         candidate.processor_environment,
         candidate.source,
         candidate.source_event_id,
         candidate.transaction_id
       FROM tradesea_reset_processor_candidates AS candidate
       WHERE candidate.id = $1
       ON CONFLICT DO NOTHING`,
      [candidateId],
    )

    const resolved = await sql.query(
      `SELECT EXISTS (
                SELECT 1
                  FROM tradesea_reset_processor_identity_claims AS own
                 WHERE own.candidate_id = candidate.id
              ) AS owns_identity,
              EXISTS (
                SELECT 1
                  FROM tradesea_reset_processor_identity_claims AS conflict
                 WHERE conflict.candidate_id <> candidate.id
                   AND (
                     conflict.normalized_observation_id =
                       candidate.normalized_observation_id
                     OR (
                       conflict.processor_environment =
                         candidate.processor_environment
                       AND conflict.source = candidate.source
                       AND (
                         conflict.source_event_id =
                           candidate.source_event_id
                         OR conflict.transaction_id =
                           candidate.transaction_id
                       )
                     )
                   )
              ) AS has_conflict
         FROM tradesea_reset_processor_candidates AS candidate
        WHERE candidate.id = $1
        LIMIT 1`,
      [candidateId],
    )
    if (resolved.rows[0]?.owns_identity === true) return 'owned'
    if (resolved.rows[0]?.has_conflict === true) return 'conflicted'
  }
  throw new Error('processor candidate identity claim did not converge')
}

async function claimProcessorTransactionFamily(
  candidateId: string,
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {

    await sql.query(
      `INSERT INTO tradesea_reset_processor_transaction_claims (
         processor_environment,
         transaction_id,
         parent_transaction_id,
         merchant_reference_id,
         transaction_type,
         transaction_status,
         amount_cents,
         currency,
         first_candidate_id
       )
       SELECT
         candidate.processor_environment,
         candidate.transaction_id,
         candidate.parent_transaction_id,
         candidate.merchant_reference_id,
         candidate.transaction_type,
         candidate.transaction_status,
         candidate.amount_cents,
         candidate.currency,
         candidate.id
       FROM tradesea_reset_processor_candidates AS candidate
       JOIN tradesea_reset_processor_identity_claims AS identity
         ON identity.candidate_id = candidate.id
       WHERE candidate.id = $1
       ON CONFLICT DO NOTHING`,
      [candidateId],
    )
    const resolved = await sql.query(
      `SELECT family.first_candidate_id
         FROM tradesea_reset_processor_candidates AS candidate
         JOIN tradesea_reset_processor_transaction_claims AS family
           ON family.processor_environment =
                candidate.processor_environment
          AND family.transaction_id = candidate.transaction_id
        WHERE candidate.id = $1
        LIMIT 1`,
      [candidateId],
    )
    if (resolved.rows[0]) return
  }
  throw new Error('processor transaction family claim did not converge')
}

async function reduceProcessorCandidate(
  candidateId: string,
): Promise<{
  id: string
  disposition: 'accepted' | 'quarantined'
  reasonCode: string
  state: 'refunded' | 'voided' | null
  transitioned: boolean
} | null> {
  const { rows } = await sql.query(
    `SELECT outcome_id,
            disposition,
            reason_code,
            terminal_state,
            transitioned
       FROM reduce_tradesea_reset_processor_candidate($1)`,
    [candidateId],
  )
  const row = rows[0]
  if (!row) return null
  if (
    row.disposition !== 'accepted'
    && row.disposition !== 'quarantined'
  ) {
    throw new Error('processor candidate outcome is invalid')
  }
  const state =
    row.terminal_state === 'refunded' || row.terminal_state === 'voided'
      ? row.terminal_state
      : null
  if (row.disposition === 'accepted' && state === null) {
    throw new Error('accepted processor candidate lacks terminal state')
  }
  return {
    id: String(row.outcome_id),
    disposition: row.disposition,
    reasonCode: String(row.reason_code),
    state,
    transitioned: row.transitioned === true,
  }
}

async function containQuarantinedProcessorCandidate(input: {
  candidateId: string
  reasonCode: string
}): Promise<boolean> {
  const reason = requiredText(
    `processor evidence quarantine: ${input.reasonCode}`,
    'processor quarantine reason',
    2_000,
  )
  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT attempt.id AS attempt_id,
              intent.id AS intent_id,
              intent.payment_id
         FROM tradesea_reset_processor_candidates AS candidate
         JOIN tradesea_reset_processor_candidate_outcomes AS outcome
           ON outcome.candidate_id = candidate.id
          AND outcome.disposition = 'quarantined'
          AND outcome.reason_code = $2
         JOIN tradesea_reset_refund_attempts AS attempt
           ON attempt.id = outcome.matched_attempt_id
          AND attempt.intent_id = outcome.matched_intent_id
          AND attempt.id = candidate.merchant_reference_id
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = attempt.intent_id
          AND intent.refund_attempt_id = attempt.id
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
        WHERE candidate.id = $1
          AND attempt.state IN (
            'in_flight',
            'submitted',
            'unknown',
            'not_approved'
          )
          AND intent.state IN (
            'refunding',
            'refund_unknown',
            'refund_review'
          )
          AND payment.status IN (
            'refunding',
            'refund_unknown',
            'refund_review'
          )
        FOR UPDATE OF attempt, intent, payment
     ),
     attempt_transition AS (
       UPDATE tradesea_reset_refund_attempts AS attempt
          SET state = 'needs_review',
              last_error = $3,
              updated_at = NOW()
         FROM exact
        WHERE attempt.id = exact.attempt_id
        RETURNING attempt.intent_id
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_review',
              refund_unknown_at = CASE
                WHEN intent.state = 'refund_unknown'
                  THEN intent.refund_unknown_at
                ELSE NULL
              END,
              money_review_reason = $3,
              last_error = $3,
              row_version = intent.row_version + 1,
              updated_at = NOW()
         FROM attempt_transition
        WHERE intent.id = attempt_transition.intent_id
          AND intent.state IN (
            'refunding',
            'refund_unknown',
            'refund_review'
          )
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_review',
              updated_at = NOW() AT TIME ZONE 'UTC'
         FROM intent_transition
        WHERE payment.id = intent_transition.payment_id
          AND payment.status IN (
            'refunding',
            'refund_unknown',
            'refund_review'
          )
        RETURNING payment.id
     )
     SELECT payment_transition.id
       FROM payment_transition`,
    [input.candidateId, input.reasonCode, reason],
  )
  return Boolean(rows[0])
}

async function containLateConfirmedNoEffectVoid(input: {
  candidateId: string
  reasonCode: string
}): Promise<boolean> {
  if (input.reasonCode !== 'aggregate_ownership_mismatch') return false
  const reason = requiredText(
    `late terminal void contradicts settled-parent proof; `
      + `candidate ${input.candidateId} requires money review`,
    'late void review reason',
    2_000,
  )
  const liveKeyCollisionReason = requiredText(
    `late terminal void live-key collision; candidate `
      + `${input.candidateId} could not restore the purchase fence`,
    'late void live-key collision reason',
    2_000,
  )

  const result = await withTradeseaResetTransaction(async (client) => {
    const resolved = await client.query(
      `SELECT prior_void.id AS prior_void_attempt_id,
              prior_void.intent_id
         FROM tradesea_reset_processor_candidate_outcomes AS outcome
         JOIN tradesea_reset_processor_candidates AS candidate
           ON candidate.id = outcome.candidate_id
          AND candidate.merchant_reference_id =
                outcome.matched_attempt_id
         JOIN tradesea_reset_refund_attempts AS prior_void
           ON prior_void.id = outcome.matched_attempt_id
          AND prior_void.intent_id = outcome.matched_intent_id
          AND prior_void.kind = 'void'
          AND prior_void.state = 'confirmed_no_effect'
          AND prior_void.negative_response_observation_id IS NOT NULL
          AND prior_void.no_effect_observation_id IS NOT NULL
          AND prior_void.reconciled_at IS NOT NULL
        WHERE candidate.id = $1
          AND outcome.disposition = 'quarantined'
          AND outcome.reason_code = $2
          AND candidate.processor_environment =
                prior_void.processor_environment
          AND candidate.parent_transaction_id =
                prior_void.parent_authnet_trans_id
          AND candidate.amount_cents = prior_void.amount_cents
          AND candidate.currency = prior_void.currency
          AND candidate.transaction_type = 'voidTransaction'
          AND candidate.transaction_status = 'voided'
          AND candidate.received_at >= prior_void.reconciled_at
        LIMIT 1`,
      [input.candidateId, input.reasonCode],
    )
    const priorVoidAttemptId =
      resolved.rows[0]?.prior_void_attempt_id == null
        ? null
        : String(resolved.rows[0].prior_void_attempt_id)
    const intentId =
      resolved.rows[0]?.intent_id == null
        ? null
        : String(resolved.rows[0].intent_id)
    if (!priorVoidAttemptId || !intentId) return { rows: [] }

    await lockTradeseaResetAttemptEvidence(client, priorVoidAttemptId)
    const owner = await client.query(
      `SELECT intent.refund_attempt_id,
              intent.account_id,
              intent.reset_generation
         FROM tradesea_reset_purchase_intents AS intent
        WHERE intent.id = $1`,
      [intentId],
    )
    const currentAttemptId =
      owner.rows[0]?.refund_attempt_id == null
        ? null
        : String(owner.rows[0].refund_attempt_id)
    const accountId =
      owner.rows[0]?.account_id == null
        ? null
        : String(owner.rows[0].account_id).trim()
    const resetGeneration = Number(
      owner.rows[0]?.reset_generation,
    )
    if (
      !accountId
      || !Number.isSafeInteger(resetGeneration)
      || resetGeneration < 0
    ) {
      return { rows: [] }
    }
    const expectedLiveKey = deriveTradeseaResetLiveKey(
      accountId,
      resetGeneration,
    )

    if (
      currentAttemptId
      && currentAttemptId !== priorVoidAttemptId
    ) {
      await client.query(
        `SELECT attempt.id
           FROM tradesea_reset_refund_attempts AS attempt
          WHERE attempt.id = $1
            AND attempt.intent_id = $2
          FOR UPDATE OF attempt`,
        [currentAttemptId, intentId],
      )
    }
    await client.query(
      `SELECT intent.id
         FROM tradesea_reset_purchase_intents AS intent
         JOIN payments AS payment
           ON payment.id = intent.payment_id
        WHERE intent.id = $1
        FOR UPDATE OF intent, payment`,
      [intentId],
    )

    const containmentSql = `WITH exact AS MATERIALIZED (
       SELECT prior_void.id AS prior_void_attempt_id,
              intent.id AS intent_id,
              intent.payment_id,
              intent.state AS intent_state,
              intent.refund_attempt_id AS current_attempt_id,
              intent.refund_kind AS current_kind,
              intent.live_key,
              intent.money_review_reason,
              intent.last_error,
              payment.status AS payment_status,
              current_attempt.state AS current_attempt_state,
              current_attempt.kind AS current_attempt_kind
         FROM tradesea_reset_processor_candidates AS candidate
         JOIN tradesea_reset_processor_candidate_outcomes AS outcome
           ON outcome.candidate_id = candidate.id
          AND outcome.disposition = 'quarantined'
          AND outcome.reason_code = $2
         JOIN tradesea_reset_refund_attempts AS prior_void
           ON prior_void.id = outcome.matched_attempt_id
          AND prior_void.intent_id = outcome.matched_intent_id
          AND prior_void.id = candidate.merchant_reference_id
          AND prior_void.kind = 'void'
          AND prior_void.state = 'confirmed_no_effect'
          AND prior_void.negative_response_observation_id IS NOT NULL
          AND prior_void.no_effect_observation_id IS NOT NULL
          AND prior_void.reconciled_at IS NOT NULL
          AND prior_void.processor_environment =
                candidate.processor_environment
          AND prior_void.parent_authnet_trans_id =
                candidate.parent_transaction_id
          AND prior_void.amount_cents = candidate.amount_cents
          AND prior_void.currency = candidate.currency
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = prior_void.intent_id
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
         LEFT JOIN tradesea_reset_refund_attempts AS current_attempt
           ON current_attempt.id = intent.refund_attempt_id
          AND current_attempt.intent_id = intent.id
        WHERE candidate.id = $1
          AND candidate.transaction_type = 'voidTransaction'
          AND candidate.transaction_status = 'voided'
          AND candidate.received_at >= prior_void.reconciled_at
          AND intent.account_id = $7
          AND intent.reset_generation = $8
          AND (
            (
              intent.refund_attempt_id IS NULL
              AND intent.refund_kind IS NULL
              AND intent.state = 'refund_pending'
              AND payment.status = 'refund_pending'
            )
            OR (
              current_attempt.id = prior_void.id
              AND current_attempt.state = 'confirmed_no_effect'
              AND intent.refund_kind = 'void'
              AND intent.state = 'refund_review'
              AND payment.status = 'refund_review'
            )
            OR (
              current_attempt.id IS NOT NULL
              AND current_attempt.id <> prior_void.id
              AND current_attempt.kind = intent.refund_kind
              AND current_attempt.kind = 'refund'
              AND (
                (
                  current_attempt.state IN (
                    'claimed',
                    'in_flight',
                    'submitted'
                  )
                  AND intent.state = 'refunding'
                  AND payment.status = 'refunding'
                )
                OR (
                  current_attempt.state = 'unknown'
                  AND intent.state = 'refund_unknown'
                  AND payment.status = 'refund_unknown'
                )
                OR (
                  current_attempt.state IN (
                    'not_approved',
                    'needs_review'
                  )
                  AND intent.state = 'refund_review'
                  AND payment.status = 'refund_review'
                )
                OR (
                  current_attempt.state = 'succeeded'
                  AND intent.state IN ('refunded', 'refund_review')
                  AND payment.status = intent.state
                )
              )
            )
          )
     ),
     live_key_collision AS MATERIALIZED (
       SELECT conflicting.id
         FROM exact
         JOIN tradesea_reset_purchase_intents AS conflicting
           ON conflicting.live_key = $4
          AND conflicting.id <> exact.intent_id
        LIMIT 1
     ),
     already_contained AS MATERIALIZED (
       SELECT exact.intent_id
         FROM exact
        WHERE exact.intent_state = 'refund_review'
          AND exact.payment_status = 'refund_review'
          AND exact.money_review_reason = $3
          AND (
            exact.live_key = $4
            OR (
              exact.live_key IS NULL
              AND exact.last_error = $5
              AND (
                NOT $6::boolean
                OR EXISTS (SELECT 1 FROM live_key_collision)
              )
            )
          )
     ),
     successor_transition AS (
       UPDATE tradesea_reset_refund_attempts AS attempt
          SET state = 'needs_review',
              last_error = $3,
              updated_at = clock_timestamp()
         FROM exact
        WHERE attempt.id = exact.current_attempt_id
          AND attempt.id <> exact.prior_void_attempt_id
          AND attempt.kind = 'refund'
          AND attempt.state IN (
            'claimed',
            'in_flight',
            'submitted',
            'unknown',
            'not_approved'
          )
        RETURNING attempt.id
     ),
     intent_transition AS (
       UPDATE tradesea_reset_purchase_intents AS intent
          SET state = 'refund_review',
              refund_attempt_id = COALESCE(
                exact.current_attempt_id,
                exact.prior_void_attempt_id
              ),
              refund_kind = COALESCE(exact.current_kind, 'void'),
              refund_unknown_at = CASE
                WHEN exact.current_attempt_state = 'unknown'
                  THEN intent.refund_unknown_at
                ELSE NULL
              END,
              live_key = CASE
                WHEN intent.live_key IS NULL
                  AND $6::boolean
                  AND NOT EXISTS (
                    SELECT 1 FROM live_key_collision
                  )
                  THEN $4
                ELSE intent.live_key
              END,
              money_review_reason = $3,
              last_error = CASE
                WHEN intent.live_key IS NULL
                  AND (
                    NOT $6::boolean
                    OR EXISTS (SELECT 1 FROM live_key_collision)
                  )
                  THEN $5
                ELSE $3
              END,
              row_version = intent.row_version + 1,
              updated_at = clock_timestamp()
         FROM exact
        WHERE intent.id = exact.intent_id
          AND NOT EXISTS (SELECT 1 FROM already_contained)
          AND (
            exact.current_attempt_id IS NULL
            OR exact.current_attempt_id = exact.prior_void_attempt_id
            OR exact.current_attempt_state IN (
              'needs_review',
              'succeeded'
            )
            OR EXISTS (SELECT 1 FROM successor_transition)
          )
        RETURNING intent.id, intent.payment_id
     ),
     payment_transition AS (
       UPDATE payments AS payment
          SET status = 'refund_review',
              updated_at = clock_timestamp() AT TIME ZONE 'UTC'
         FROM intent_transition
        WHERE payment.id = intent_transition.payment_id
          AND payment.status IN (
            'refund_pending',
            'refunding',
            'refund_unknown',
            'refund_review',
            'refunded'
          )
        RETURNING payment.id
     ),
     contained AS (
       SELECT already_contained.intent_id
         FROM already_contained
       UNION ALL
       SELECT intent_transition.id
         FROM intent_transition
         JOIN payment_transition
           ON payment_transition.id = intent_transition.payment_id
     )
     SELECT intent_id
       FROM contained
      LIMIT 1`

    const runContainment = (restoreLiveKey: boolean) => client.query(
      containmentSql,
      [
        input.candidateId,
        input.reasonCode,
        reason,
        expectedLiveKey,
        liveKeyCollisionReason,
        restoreLiveKey,
        accountId,
        resetGeneration,
      ],
    )

    await client.query('SAVEPOINT restore_tradesea_reset_live_key')
    try {
      const contained = await runContainment(true)
      await client.query('RELEASE SAVEPOINT restore_tradesea_reset_live_key')
      return contained
    } catch (error) {
      if (!isTradeseaResetLiveKeyCollision(error)) throw error
      await client.query('ROLLBACK TO SAVEPOINT restore_tradesea_reset_live_key')
      const contained = await runContainment(false)
      await client.query('RELEASE SAVEPOINT restore_tradesea_reset_live_key')
      return contained
    }
  })
  return Boolean(result.rows[0])
}

export async function ingestTradeseaResetProcessorObservation(
  input: TradeseaResetProcessorObservation,
): Promise<TradeseaResetProcessorIngestionResult> {
  await ensureSchemaStrict()
  const observation = validateProcessorObservation(input)
  const candidate = await persistProcessorCandidate(observation)
  const identity = await claimProcessorCandidateIdentity(
    candidate.candidateId,
  )
  if (identity === 'owned') {
    await claimProcessorTransactionFamily(candidate.candidateId)
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const outcome = await reduceProcessorCandidate(
      candidate.candidateId,
    )
    if (!outcome) continue
    if (outcome.disposition === 'quarantined') {
      try {
        const contained = await containQuarantinedProcessorCandidate({
          candidateId: candidate.candidateId,
          reasonCode: outcome.reasonCode,
        })
        if (!contained) {
          await containLateConfirmedNoEffectVoid({
            candidateId: candidate.candidateId,
            reasonCode: outcome.reasonCode,
          })
        }
      } catch (error) {
        console.error(
          '[tradesea-reset-refund] durable quarantine containment failed',
          error,
        )
      }
      return {
        disposition: 'quarantined',
        reason:
          outcome.reasonCode as TradeseaResetProcessorQuarantineReason,
        quarantineId: outcome.id,
        candidateId: candidate.candidateId,
      }
    }

    if (outcome.state) {
      return {
        disposition: outcome.transitioned ? 'settled' : 'replayed',
        state: outcome.state,
        observationId: observation.id,
        candidateId: candidate.candidateId,
      }
    }
  }

  throw new Error(
    'processor candidate could not converge after durable ingestion',
  )
}

export async function settleTradeseaResetRefundObservation(input: {
  intentId: string
  attemptId: string
  observation: TradeseaResetProcessorObservation
}): Promise<'refunded' | 'voided' | null> {
  const attemptId = requiredText(input.attemptId, 'attemptId', 20)
  const intentId = requiredText(input.intentId, 'intentId', 50)
  if (attemptId !== input.observation.merchantReferenceId) {
    throw new Error('processor observation identity is invalid')
  }
  const observation = validateProcessorObservation(input.observation)
  await ensureSchemaStrict()
  const owner = await sql.query(
    `SELECT 1
       FROM tradesea_reset_refund_attempts
      WHERE id = $1
        AND intent_id = $2
      LIMIT 1`,
    [attemptId, intentId],
  )
  if (!owner.rows[0]) {
    throw new Error('processor observation identity is invalid')
  }
  const result = await ingestTradeseaResetProcessorObservation(
    observation,
  )
  return result.disposition === 'quarantined' ? null : result.state
}
