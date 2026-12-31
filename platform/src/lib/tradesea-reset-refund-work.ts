import crypto from 'node:crypto'

import { sql, type VercelPoolClient } from '@vercel/postgres'

import { ensureSchemaStrict } from '@/lib/db'

export type TradeseaResetRefundWorkState =
  | 'pending'
  | 'claimed'
  | 'needs_review'
  | 'superseded'

export type TradeseaResetRefundWorkEnvironment =
  | 'sandbox'
  | 'production'

export interface TradeseaResetRefundWorkItem {
  id: string
  intentId: string
  ordinal: number
  expectedIntentRowVersion: number
  plannedAttemptId: string
  processorEnvironment: TradeseaResetRefundWorkEnvironment
  parentTransactionId: string
  merchantReferenceId: string
  amountCents: number
  currency: 'usd'
  state: TradeseaResetRefundWorkState
  availableAt: string
  failureCount: number
  workerId: string | null
  claimToken: string | null
  claimGeneration: number
  claimedAt: string | null
  leaseExpiresAt: string | null
  lastOutcomeCode: string | null
  resolvedAt: string | null
  createdAt: string
  updatedAt: string
}

export type TradeseaResetRefundWorkDeferClassification =
  | 'pending_final_settlement'
  | 'transient_preflight'

const WORK_ID_RE = /^tsrw_[0-9a-f]{32}$/
const ATTEMPT_ID_RE = /^tsrr[0-9a-f]{16}$/
const OUTCOME_CODE_RE = /^[a-z][a-z0-9_]{1,79}$/

type WorkTransactionClient = Pick<VercelPoolClient, 'query'>

async function withWorkTransaction<T>(
  operation: (client: WorkTransactionClient) => Promise<T>,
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

async function lockHistoricalVoidAttempts(
  client: WorkTransactionClient,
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

function exactText(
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

function exactEnvironment(
  value: unknown,
): TradeseaResetRefundWorkEnvironment {
  if (value !== 'sandbox' && value !== 'production') {
    throw new Error('processorEnvironment is invalid')
  }
  return value
}

function exactGeneration(value: unknown): number {
  if (
    !Number.isSafeInteger(value)
    || Number(value) < 1
  ) {
    throw new Error('claimGeneration is invalid')
  }
  return Number(value)
}

function exactOutcomeCode(value: unknown): string {
  if (typeof value !== 'string' || !OUTCOME_CODE_RE.test(value)) {
    throw new Error('outcomeCode is invalid')
  }
  return value
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value))
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error('TradeSea reset refund work timestamp is invalid')
  }
  return parsed.toISOString()
}

function mapWorkItem(row: Record<string, unknown>): TradeseaResetRefundWorkItem {
  return {
    id: String(row.id),
    intentId: String(row.intent_id),
    ordinal: Number(row.ordinal),
    expectedIntentRowVersion: Number(row.expected_intent_row_version),
    plannedAttemptId: String(row.planned_attempt_id),
    processorEnvironment:
      String(row.processor_environment) as
        TradeseaResetRefundWorkEnvironment,
    parentTransactionId: String(row.parent_transaction_id),
    merchantReferenceId: String(row.merchant_reference_id),
    amountCents: Number(row.amount_cents),
    currency: 'usd',
    state: String(row.state) as TradeseaResetRefundWorkState,
    availableAt: String(iso(row.available_at)),
    failureCount: Number(row.failure_count),
    workerId: row.worker_id == null ? null : String(row.worker_id),
    claimToken:
      row.claim_token == null ? null : String(row.claim_token),
    claimGeneration: Number(row.claim_generation),
    claimedAt: iso(row.claimed_at),
    leaseExpiresAt: iso(row.lease_expires_at),
    lastOutcomeCode:
      row.last_outcome_code == null
        ? null
        : String(row.last_outcome_code),
    resolvedAt: iso(row.resolved_at),
    createdAt: String(iso(row.created_at)),
    updatedAt: String(iso(row.updated_at)),
  }
}

export function generateTradeseaResetRefundWorkId(): string {
  return `tsrw_${crypto.randomBytes(16).toString('hex')}`
}

export function generateTradeseaResetRefundPlannedAttemptId(): string {
  return `tsrr${crypto.randomBytes(8).toString('hex')}`
}

export async function planTradeseaResetRefundWorkItem(input: {
  intentId: string
  processorEnvironment: TradeseaResetRefundWorkEnvironment
  workItemId?: string
  plannedAttemptId?: string
}): Promise<TradeseaResetRefundWorkItem | null> {
  await ensureSchemaStrict()
  const intentId = exactText(input.intentId, 'intentId', 50)
  const processorEnvironment = exactEnvironment(
    input.processorEnvironment,
  )
  const workItemId = input.workItemId
    ?? generateTradeseaResetRefundWorkId()
  const plannedAttemptId = input.plannedAttemptId
    ?? generateTradeseaResetRefundPlannedAttemptId()
  if (!WORK_ID_RE.test(workItemId)) {
    throw new Error('workItemId is invalid')
  }
  if (!ATTEMPT_ID_RE.test(plannedAttemptId)) {
    throw new Error('plannedAttemptId is invalid')
  }

  const result = await withWorkTransaction(async (client) => {
    await lockHistoricalVoidAttempts(client, intentId)

    const existing = await client.query(
      `SELECT work.*
         FROM tradesea_reset_refund_work_items AS work
        WHERE work.intent_id = $1
          AND work.state IN (
            'pending',
            'claimed',
            'needs_review'
          )
        ORDER BY work.ordinal DESC
        LIMIT 1`,
      [intentId],
    )
    if (existing.rows[0]) {
      if (
        existing.rows[0].processor_environment
        !== processorEnvironment
      ) {
        throw new Error(
          'active TradeSea refund work environment mismatch',
        )
      }
      return existing
    }

    const inserted = await client.query(
      `WITH exact AS MATERIALIZED (
         SELECT intent.id,
                intent.row_version,
                intent.authnet_trans_id,
                intent.authnet_ref_id,
                intent.amount_cents,
                intent.currency,
                COALESCE((
                  SELECT MAX(prior_work.ordinal)
                    FROM tradesea_reset_refund_work_items AS prior_work
                   WHERE prior_work.intent_id = intent.id
                ), 0) + 1 AS next_ordinal
           FROM tradesea_reset_purchase_intents AS intent
           JOIN payments AS payment
             ON payment.id = intent.payment_id
            AND payment.user_id = intent.user_id
            AND payment.account_id = intent.account_id
            AND payment.amount = intent.amount_cents
            AND LOWER(BTRIM(COALESCE(payment.currency, ''))) =
                  intent.currency
            AND payment.status = 'refund_pending'
            AND payment.payment_type = 'eval_reset'
            AND LOWER(BTRIM(COALESCE(payment.provider, ''))) =
                  'tradesea'
            AND payment.order_id = intent.authnet_ref_id
            AND payment.authnet_ref_id = intent.authnet_ref_id
            AND payment.authnet_trans_id = intent.authnet_trans_id
          WHERE intent.id = $1
            AND intent.state = 'refund_pending'
            AND intent.refund_required_at IS NOT NULL
            AND intent.refund_attempt_id IS NULL
            AND intent.refund_kind IS NULL
            AND intent.refund_trans_id IS NULL
            AND intent.authnet_trans_id IS NOT NULL
            AND intent.authnet_environment = $4
            AND intent.captured_at IS NOT NULL
            AND intent.dispute_state = 'none'
            AND NOT EXISTS (
              SELECT 1
                FROM tradesea_reset_refund_attempts AS reserved_attempt
               WHERE reserved_attempt.id = $3
            )
            AND NOT EXISTS (
              SELECT 1
                FROM tradesea_reset_refund_attempts AS active_attempt
               WHERE active_attempt.intent_id = intent.id
                 AND active_attempt.state IN (
                   'claimed',
                   'in_flight',
                   'submitted',
                   'unknown',
                   'not_approved',
                   'needs_review'
                 )
            )
            AND NOT EXISTS (
              SELECT 1
                FROM tradesea_reset_refund_attempts AS prior_void
                JOIN tradesea_reset_processor_candidates AS contradiction
                  ON contradiction.merchant_reference_id = prior_void.id
               WHERE prior_void.intent_id = intent.id
                 AND prior_void.kind = 'void'
                 AND prior_void.state = 'confirmed_no_effect'
                 AND contradiction.transaction_type =
                       'voidTransaction'
                 AND contradiction.transaction_status = 'voided'
                 AND contradiction.processor_environment =
                       prior_void.processor_environment
                 AND contradiction.parent_transaction_id =
                       prior_void.parent_authnet_trans_id
                 AND contradiction.amount_cents =
                       prior_void.amount_cents
                 AND contradiction.currency = prior_void.currency
                 AND contradiction.received_at >=
                       prior_void.reconciled_at
            )
          FOR UPDATE OF intent, payment
       )
       INSERT INTO tradesea_reset_refund_work_items (
         id,
         intent_id,
         ordinal,
         expected_intent_row_version,
         planned_attempt_id,
         processor_environment,
         parent_transaction_id,
         merchant_reference_id,
         amount_cents,
         currency
       )
       SELECT
         $2,
         exact.id,
         exact.next_ordinal,
         exact.row_version,
         $3,
         $4,
         exact.authnet_trans_id,
         exact.authnet_ref_id,
         exact.amount_cents,
         exact.currency
       FROM exact
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [
        intentId,
        workItemId,
        plannedAttemptId,
        processorEnvironment,
      ],
    )
    if (inserted.rows[0]) return inserted

    return client.query(
      `SELECT work.*
         FROM tradesea_reset_refund_work_items AS work
        WHERE work.intent_id = $1
          AND work.state IN (
            'pending',
            'claimed',
            'needs_review'
          )
          AND work.processor_environment = $2
        ORDER BY work.ordinal DESC
        LIMIT 1`,
      [intentId, processorEnvironment],
    )
  })

  return result.rows[0] ? mapWorkItem(result.rows[0]) : null
}

export async function claimNextTradeseaResetRefundWorkItem(input: {
  processorEnvironment: TradeseaResetRefundWorkEnvironment
  workerId: string
  claimToken: string
  leaseSeconds?: number
}): Promise<TradeseaResetRefundWorkItem | null> {
  await ensureSchemaStrict()
  const processorEnvironment = exactEnvironment(
    input.processorEnvironment,
  )
  const workerId = exactText(input.workerId, 'workerId', 100)
  const claimToken = exactText(input.claimToken, 'claimToken', 64)
  const leaseSeconds = Math.min(
    600,
    Math.max(60, Math.trunc(input.leaseSeconds ?? 120)),
  )

  const result = await withWorkTransaction(async (client) => {
    const candidate = await client.query(
      `SELECT work.id, work.intent_id
         FROM tradesea_reset_refund_work_items AS work
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = work.intent_id
          AND intent.state = 'refund_pending'
          AND intent.row_version = work.expected_intent_row_version
          AND intent.refund_required_at IS NOT NULL
          AND intent.refund_attempt_id IS NULL
          AND intent.refund_kind IS NULL
          AND intent.refund_trans_id IS NULL
          AND intent.authnet_trans_id = work.parent_transaction_id
          AND intent.authnet_ref_id = work.merchant_reference_id
          AND intent.authnet_environment =
                work.processor_environment
          AND intent.amount_cents = work.amount_cents
          AND intent.currency = work.currency
          AND intent.captured_at IS NOT NULL
          AND intent.dispute_state = 'none'
         JOIN payments AS payment
           ON payment.id = intent.payment_id
          AND payment.user_id = intent.user_id
          AND payment.account_id = intent.account_id
          AND payment.amount = work.amount_cents
          AND LOWER(BTRIM(COALESCE(payment.currency, ''))) =
                work.currency
          AND payment.status = 'refund_pending'
          AND payment.payment_type = 'eval_reset'
          AND LOWER(BTRIM(COALESCE(payment.provider, ''))) =
                'tradesea'
          AND payment.order_id = work.merchant_reference_id
          AND payment.authnet_ref_id = work.merchant_reference_id
          AND payment.authnet_trans_id = work.parent_transaction_id
        WHERE work.processor_environment = $1
          AND work.available_at <= clock_timestamp()
          AND (
            work.state = 'pending'
            OR (
              work.state = 'claimed'
              AND work.lease_expires_at <= clock_timestamp()
            )
          )
          AND NOT EXISTS (
            SELECT 1
              FROM tradesea_reset_refund_attempts AS attempt
             WHERE attempt.id = work.planned_attempt_id
                OR (
                  attempt.intent_id = work.intent_id
                  AND attempt.state IN (
                    'claimed',
                    'in_flight',
                    'submitted',
                    'unknown',
                    'not_approved',
                    'needs_review'
                  )
                )
          )
          AND NOT EXISTS (
            SELECT 1
              FROM tradesea_reset_refund_attempts AS prior_void
              JOIN tradesea_reset_processor_candidates AS contradiction
                ON contradiction.merchant_reference_id = prior_void.id
             WHERE prior_void.intent_id = work.intent_id
               AND prior_void.kind = 'void'
               AND prior_void.state = 'confirmed_no_effect'
               AND contradiction.transaction_type =
                     'voidTransaction'
               AND contradiction.transaction_status = 'voided'
               AND contradiction.processor_environment =
                     prior_void.processor_environment
               AND contradiction.parent_transaction_id =
                     prior_void.parent_authnet_trans_id
               AND contradiction.amount_cents =
                     prior_void.amount_cents
               AND contradiction.currency = prior_void.currency
               AND contradiction.received_at >=
                     prior_void.reconciled_at
          )
        ORDER BY work.available_at, work.created_at, work.id
        FOR UPDATE OF work SKIP LOCKED
        LIMIT 1`,
      [processorEnvironment],
    )
    if (!candidate.rows[0]) return candidate

    await lockHistoricalVoidAttempts(
      client,
      String(candidate.rows[0].intent_id),
    )

    return client.query(
      `WITH exact AS MATERIALIZED (
         SELECT work.id
           FROM tradesea_reset_refund_work_items AS work
           JOIN tradesea_reset_purchase_intents AS intent
             ON intent.id = work.intent_id
            AND intent.state = 'refund_pending'
            AND intent.row_version = work.expected_intent_row_version
            AND intent.refund_required_at IS NOT NULL
            AND intent.refund_attempt_id IS NULL
            AND intent.refund_kind IS NULL
            AND intent.refund_trans_id IS NULL
            AND intent.authnet_trans_id = work.parent_transaction_id
            AND intent.authnet_ref_id = work.merchant_reference_id
            AND intent.authnet_environment =
                  work.processor_environment
            AND intent.amount_cents = work.amount_cents
            AND intent.currency = work.currency
            AND intent.captured_at IS NOT NULL
            AND intent.dispute_state = 'none'
           JOIN payments AS payment
             ON payment.id = intent.payment_id
            AND payment.user_id = intent.user_id
            AND payment.account_id = intent.account_id
            AND payment.amount = work.amount_cents
            AND LOWER(BTRIM(COALESCE(payment.currency, ''))) =
                  work.currency
            AND payment.status = 'refund_pending'
            AND payment.payment_type = 'eval_reset'
            AND LOWER(BTRIM(COALESCE(payment.provider, ''))) =
                  'tradesea'
            AND payment.order_id = work.merchant_reference_id
            AND payment.authnet_ref_id = work.merchant_reference_id
            AND payment.authnet_trans_id = work.parent_transaction_id
          WHERE work.id = $5
            AND work.processor_environment = $1
            AND work.available_at <= clock_timestamp()
            AND (
              work.state = 'pending'
              OR (
                work.state = 'claimed'
                AND work.lease_expires_at <= clock_timestamp()
              )
            )
            AND NOT EXISTS (
              SELECT 1
                FROM tradesea_reset_refund_attempts AS attempt
               WHERE attempt.id = work.planned_attempt_id
                  OR (
                    attempt.intent_id = work.intent_id
                    AND attempt.state IN (
                      'claimed',
                      'in_flight',
                      'submitted',
                      'unknown',
                      'not_approved',
                      'needs_review'
                    )
                  )
            )
            AND NOT EXISTS (
              SELECT 1
                FROM tradesea_reset_refund_attempts AS prior_void
                JOIN tradesea_reset_processor_candidates AS contradiction
                  ON contradiction.merchant_reference_id = prior_void.id
               WHERE prior_void.intent_id = work.intent_id
                 AND prior_void.kind = 'void'
                 AND prior_void.state = 'confirmed_no_effect'
                 AND contradiction.transaction_type =
                       'voidTransaction'
                 AND contradiction.transaction_status = 'voided'
                 AND contradiction.processor_environment =
                       prior_void.processor_environment
                 AND contradiction.parent_transaction_id =
                       prior_void.parent_authnet_trans_id
                 AND contradiction.amount_cents =
                       prior_void.amount_cents
                 AND contradiction.currency = prior_void.currency
                 AND contradiction.received_at >=
                       prior_void.reconciled_at
            )
          FOR UPDATE OF work, intent, payment
       ),
       stamp AS MATERIALIZED (
         SELECT clock_timestamp() AS claimed_at
       )
       UPDATE tradesea_reset_refund_work_items AS work
          SET state = 'claimed',
              worker_id = $2,
              claim_token = $3,
              claim_generation = work.claim_generation + 1,
              claimed_at = stamp.claimed_at,
              lease_expires_at =
                stamp.claimed_at
                + ($4::integer * INTERVAL '1 second'),
              last_outcome_code = NULL,
              resolved_at = NULL,
              updated_at = stamp.claimed_at
         FROM exact,
              stamp
        WHERE work.id = exact.id
        RETURNING work.*`,
      [
        processorEnvironment,
        workerId,
        claimToken,
        leaseSeconds,
        String(candidate.rows[0].id),
      ],
    )
  })
  return result.rows[0] ? mapWorkItem(result.rows[0]) : null
}

export async function deferTradeseaResetRefundWorkItem(input: {
  workItemId: string
  workerId: string
  claimToken: string
  claimGeneration: number
  classification: TradeseaResetRefundWorkDeferClassification
  outcomeCode?: string
}): Promise<TradeseaResetRefundWorkItem | null> {
  await ensureSchemaStrict()
  const workItemId = exactText(input.workItemId, 'workItemId', 37)
  if (!WORK_ID_RE.test(workItemId)) {
    throw new Error('workItemId is invalid')
  }
  const workerId = exactText(input.workerId, 'workerId', 100)
  const claimToken = exactText(input.claimToken, 'claimToken', 64)
  const claimGeneration = exactGeneration(input.claimGeneration)
  if (
    input.classification !== 'pending_final_settlement'
    && input.classification !== 'transient_preflight'
  ) {
    throw new Error('classification is invalid')
  }
  const outcomeCode =
    input.classification === 'pending_final_settlement'
      ? 'pending_final_settlement'
      : exactOutcomeCode(input.outcomeCode)
  if (
    input.classification === 'transient_preflight'
    && outcomeCode === 'pending_final_settlement'
  ) {
    throw new Error(
      'outcomeCode is reserved for pending_final_settlement',
    )
  }

  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT work.id,
              work.failure_count,
              clock_timestamp() AS resolved_now,
              MOD(
                (
                  ('x' || SUBSTRING(
                    MD5(work.id || ':' || work.claim_generation::text),
                    1,
                    8
                  ))::bit(32)::bigint
                ),
                201
              )::double precision / 1000.0 AS jitter
         FROM tradesea_reset_refund_work_items AS work
        WHERE work.id = $1
          AND work.state = 'claimed'
          AND work.worker_id = $2
          AND work.claim_token = $3
          AND work.claim_generation = $4
          AND work.lease_expires_at > clock_timestamp()
          AND NOT EXISTS (
            SELECT 1
              FROM tradesea_reset_refund_attempts AS attempt
             WHERE attempt.id = work.planned_attempt_id
                OR (
                  attempt.intent_id = work.intent_id
                  AND attempt.state IN (
                    'claimed',
                    'in_flight',
                    'submitted',
                    'unknown',
                    'not_approved',
                    'needs_review'
                  )
                )
          )
        FOR UPDATE OF work
     )
     UPDATE tradesea_reset_refund_work_items AS work
        SET state = CASE
              WHEN $5 = 'transient_preflight'
               AND exact.failure_count + 1 >= 8
                THEN 'needs_review'
              ELSE 'pending'
            END,
            failure_count = CASE
              WHEN $5 = 'transient_preflight'
                THEN exact.failure_count + 1
              ELSE exact.failure_count
            END,
            available_at = CASE
              WHEN $5 = 'pending_final_settlement'
                THEN exact.resolved_now + INTERVAL '5 minutes'
              WHEN exact.failure_count + 1 >= 8
                THEN work.available_at
              ELSE exact.resolved_now + (
                LEAST(
                  900,
                  30 * POWER(2, exact.failure_count)
                ) * (1.0 + exact.jitter) * INTERVAL '1 second'
              )
            END,
            worker_id = NULL,
            claim_token = NULL,
            claimed_at = NULL,
            lease_expires_at = NULL,
            last_outcome_code = $6,
            resolved_at = CASE
              WHEN $5 = 'transient_preflight'
               AND exact.failure_count + 1 >= 8
                THEN exact.resolved_now
              ELSE NULL
            END,
            updated_at = exact.resolved_now
       FROM exact
      WHERE work.id = exact.id
      RETURNING work.*`,
    [
      workItemId,
      workerId,
      claimToken,
      claimGeneration,
      input.classification,
      outcomeCode,
    ],
  )
  return rows[0] ? mapWorkItem(rows[0]) : null
}

export async function markTradeseaResetRefundWorkNeedsReview(input: {
  workItemId: string
  workerId: string
  claimToken: string
  claimGeneration: number
  outcomeCode: string
}): Promise<TradeseaResetRefundWorkItem | null> {
  await ensureSchemaStrict()
  const workItemId = exactText(input.workItemId, 'workItemId', 37)
  if (!WORK_ID_RE.test(workItemId)) {
    throw new Error('workItemId is invalid')
  }
  const workerId = exactText(input.workerId, 'workerId', 100)
  const claimToken = exactText(input.claimToken, 'claimToken', 64)
  const claimGeneration = exactGeneration(input.claimGeneration)
  const outcomeCode = exactOutcomeCode(input.outcomeCode)

  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT work.id,
              clock_timestamp() AS resolved_now
         FROM tradesea_reset_refund_work_items AS work
        WHERE work.id = $1
          AND work.state = 'claimed'
          AND work.worker_id = $2
          AND work.claim_token = $3
          AND work.claim_generation = $4
          AND work.lease_expires_at > clock_timestamp()
          AND NOT EXISTS (
            SELECT 1
              FROM tradesea_reset_refund_attempts AS attempt
             WHERE attempt.id = work.planned_attempt_id
                OR (
                  attempt.intent_id = work.intent_id
                  AND attempt.state IN (
                    'claimed',
                    'in_flight',
                    'submitted',
                    'unknown',
                    'not_approved',
                    'needs_review'
                  )
                )
          )
        FOR UPDATE OF work
     )
     UPDATE tradesea_reset_refund_work_items AS work
        SET state = 'needs_review',
            worker_id = NULL,
            claim_token = NULL,
            claimed_at = NULL,
            lease_expires_at = NULL,
            last_outcome_code = $5,
            resolved_at = exact.resolved_now,
            updated_at = exact.resolved_now
       FROM exact
      WHERE work.id = exact.id
      RETURNING work.*`,
    [
      workItemId,
      workerId,
      claimToken,
      claimGeneration,
      outcomeCode,
    ],
  )
  return rows[0] ? mapWorkItem(rows[0]) : null
}

export async function supersedeStaleTradeseaResetRefundWorkItem(input: {
  workItemId: string
}): Promise<TradeseaResetRefundWorkItem | null> {
  await ensureSchemaStrict()
  const workItemId = exactText(input.workItemId, 'workItemId', 37)
  if (!WORK_ID_RE.test(workItemId)) {
    throw new Error('workItemId is invalid')
  }

  const { rows } = await sql.query(
    `WITH exact AS MATERIALIZED (
       SELECT work.id,
              clock_timestamp() AS resolved_now
         FROM tradesea_reset_refund_work_items AS work
         JOIN tradesea_reset_purchase_intents AS intent
           ON intent.id = work.intent_id
         LEFT JOIN payments AS payment
           ON payment.id = intent.payment_id
        WHERE work.id = $1
          AND (
            work.state = 'pending'
            OR (
              work.state = 'claimed'
              AND work.lease_expires_at <= clock_timestamp()
            )
          )
          AND (
            intent.state <> 'refund_pending'
            OR intent.row_version <>
                 work.expected_intent_row_version
            OR intent.refund_required_at IS NULL
            OR intent.refund_attempt_id IS NOT NULL
            OR intent.refund_kind IS NOT NULL
            OR intent.refund_trans_id IS NOT NULL
            OR intent.authnet_trans_id IS DISTINCT FROM
                 work.parent_transaction_id
            OR intent.authnet_ref_id IS DISTINCT FROM
                 work.merchant_reference_id
            OR intent.authnet_environment IS DISTINCT FROM
                 work.processor_environment
            OR intent.amount_cents <> work.amount_cents
            OR intent.currency <> work.currency
            OR intent.captured_at IS NULL
            OR intent.dispute_state <> 'none'
            OR payment.id IS NULL
            OR payment.user_id IS DISTINCT FROM intent.user_id
            OR payment.account_id IS DISTINCT FROM intent.account_id
            OR payment.amount IS DISTINCT FROM work.amount_cents
            OR LOWER(BTRIM(COALESCE(payment.currency, ''))) <>
                 work.currency
            OR payment.status IS DISTINCT FROM 'refund_pending'
            OR payment.payment_type IS DISTINCT FROM 'eval_reset'
            OR LOWER(BTRIM(COALESCE(payment.provider, ''))) <>
                 'tradesea'
            OR payment.order_id IS DISTINCT FROM
                 work.merchant_reference_id
            OR payment.authnet_ref_id IS DISTINCT FROM
                 work.merchant_reference_id
            OR payment.authnet_trans_id IS DISTINCT FROM
                 work.parent_transaction_id
            OR EXISTS (
              SELECT 1
                FROM tradesea_reset_refund_attempts AS attempt
               WHERE attempt.id = work.planned_attempt_id
                  OR (
                    attempt.intent_id = work.intent_id
                    AND attempt.state IN (
                      'claimed',
                      'in_flight',
                      'submitted',
                      'unknown',
                      'not_approved',
                      'needs_review'
                    )
                  )
            )
            OR EXISTS (
              SELECT 1
                FROM tradesea_reset_refund_attempts AS prior_void
                JOIN tradesea_reset_processor_candidates AS contradiction
                  ON contradiction.merchant_reference_id = prior_void.id
               WHERE prior_void.intent_id = work.intent_id
                 AND prior_void.kind = 'void'
                 AND prior_void.state = 'confirmed_no_effect'
                 AND contradiction.transaction_type =
                       'voidTransaction'
                 AND contradiction.transaction_status = 'voided'
                 AND contradiction.processor_environment =
                       prior_void.processor_environment
                 AND contradiction.parent_transaction_id =
                       prior_void.parent_authnet_trans_id
                 AND contradiction.amount_cents =
                       prior_void.amount_cents
                 AND contradiction.currency = prior_void.currency
                 AND contradiction.received_at >=
                       prior_void.reconciled_at
            )
          )
        FOR UPDATE OF work
     )
     UPDATE tradesea_reset_refund_work_items AS work
        SET state = 'superseded',
            worker_id = NULL,
            claim_token = NULL,
            claimed_at = NULL,
            lease_expires_at = NULL,
            last_outcome_code = 'authority_drift',
            resolved_at = exact.resolved_now,
            updated_at = exact.resolved_now
       FROM exact
      WHERE work.id = exact.id
      RETURNING work.*`,
    [workItemId],
  )
  return rows[0] ? mapWorkItem(rows[0]) : null
}
