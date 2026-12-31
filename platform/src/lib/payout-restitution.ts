import crypto from 'crypto'
import { sql } from '@vercel/postgres'

import {
  PAYOUT_EVALUATOR_REVISION,
  PAYOUT_EVIDENCE_SCHEMA_VERSION,
} from './payout-evaluator-revision'
import {
  buildPayoutPaymentTerms,
  payoutJsonSha256,
  type PayoutPaymentTerms,
} from './payout-dispatch-terms'

export const PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS = [
  'strict_deny_data_unverifiable',
  'strict_deny_integrity',
] as const

export type PayoutStrictDataGapCorrectionReason =
  (typeof PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS)[number]

export const PAYOUT_STRICT_DATA_GAP_CORRECTION_ACTION =
  'strict_data_gap_requeue_v1'

export const PAYOUT_STRICT_DATA_GAP_INVALID_SNAPSHOT_ACTION =
  'strict_data_gap_invalid_snapshot_v1'

export const PAYOUT_SYSTEM_REMEDIATION_REASON =
  'system_remediation_missing_snapshot'

export const PAYOUT_SYSTEM_REMEDIATION_CUSTOMER_MESSAGE =
  'We found a legacy Pilot data record that cannot be reconstructed from the post-request account state. '
  + 'This is not a trading-rule violation or payout denial, and no manual compliance sign-off is waiting. '
  + 'Your original request remains preserved for corrective resolution.'

export const PAYOUT_PAYMENT_TERMS_REMEDIATION_REASON =
  'system_remediation_missing_payment_terms'

export const PAYOUT_PAYMENT_TERMS_REMEDIATION_CUSTOMER_MESSAGE =
  'We found a legacy Pilot payout record whose exact signed payment contract cannot be reconstructed. '
  + 'This is not a trading-rule violation or payout denial, and no manual compliance sign-off is waiting. '
  + 'Your original request and payment details remain preserved for corrective resolution.'

export const PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS = [
  '2026-07-31-r1',
] as const

export function assertPayoutCorrectionTargetRevision(
  targetRevision: string,
): void {
  const normalized = targetRevision.trim()
  if (!normalized) {
    throw new Error('payout correction target revision is required')
  }
  if (
    (PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS as readonly string[])
      .includes(normalized)
  ) {
    throw new Error(
      'payout correction target revision must differ from the known-bad source revision',
    )
  }
}

export type IrretrievablePayoutSnapshotKind =
  | 'missing'
  | 'non_object'
  | 'empty_object'

export function classifyIrretrievablePayoutSnapshot(
  snapshot: unknown,
): IrretrievablePayoutSnapshotKind | null {
  if (snapshot == null) return 'missing'
  if (
    typeof snapshot !== 'object'
    || Array.isArray(snapshot)
  ) {
    return 'non_object'
  }
  return Object.keys(snapshot as Record<string, unknown>).length === 0
    ? 'empty_object'
    : null
}

export interface LegacyPayoutPaymentTermsSource {
  payoutId: unknown
  accountId: unknown
  requestCreatedAt: unknown
  grossAmountUsd: unknown
  paymentMethod: unknown
  paymentDetails: unknown
  tradeDataSnapshot: unknown
  payoutTosVersion: unknown
  payoutTosSha256: unknown
  payoutTosSnapshot: unknown
}

export type LegacyPayoutPaymentTermsReconstruction =
  | { ok: true; terms: PayoutPaymentTerms }
  | { ok: false; reason: string }

export function reconstructLegacyPayoutPaymentTerms(
  input: LegacyPayoutPaymentTermsSource,
): LegacyPayoutPaymentTermsReconstruction {
  const snapshot = input.tradeDataSnapshot
  if (
    classifyIrretrievablePayoutSnapshot(snapshot) !== null
    || snapshot == null
    || typeof snapshot !== 'object'
    || Array.isArray(snapshot)
  ) {
    return { ok: false, reason: 'legacy payout snapshot is irretrievable' }
  }
  const record = snapshot as Record<string, unknown>
  if (
    record.evidenceContractVersion != null
    || record.payoutPaymentTerms != null
  ) {
    return {
      ok: false,
      reason:
        record.payoutPaymentTerms != null
          ? 'payment terms already exist and cannot be overwritten'
          : 'current-contract snapshot cannot be post-request reconstructed',
    }
  }

  const built = buildPayoutPaymentTerms({
    payoutId: input.payoutId,
    accountId: input.accountId,
    requestCreatedAt: input.requestCreatedAt,
    grossAmountUsd: input.grossAmountUsd,
    paymentMethod: input.paymentMethod,
    paymentDetails: input.paymentDetails,
    tradeDataSnapshot: record,
    payoutTosVersion: input.payoutTosVersion,
    payoutTosSha256: input.payoutTosSha256,
    payoutTosSnapshot: input.payoutTosSnapshot,
  })
  return built.ok
    ? { ok: true, terms: built.terms }
    : { ok: false, reason: built.reason }
}

export const PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL = `(
  jsonb_typeof(pr.trade_data_snapshot) IS DISTINCT FROM 'object'
  OR pr.trade_data_snapshot = '{}'::jsonb
)`

const PAYOUT_REMEDIATION_IN_FLIGHT_STATUSES = [
  'pending',
  'awaiting_kyc',
  'pending_review',
  'approved',
  'processing',
] as const

export interface PayoutSystemRemediationResult {
  payoutRequestId: string
  accountId: string
  userId: string
  evalGeneration: number
  snapshotKind: IrretrievablePayoutSnapshotKind
}

export async function markIrretrievablePayoutSnapshotsForSystemRemediation(
  limit = 20,
  payoutRequestId?: string,
  expectedEvalGeneration?: number,
): Promise<PayoutSystemRemediationResult[]> {
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)))
  const exactPayoutId = String(payoutRequestId ?? '').trim() || null
  const exactGeneration =
    Number.isInteger(expectedEvalGeneration)
    && Number(expectedEvalGeneration) >= 1
      ? Number(expectedEvalGeneration)
      : null

  try {
    const { rows } = await sql.query(
      `WITH candidates AS MATERIALIZED (
         SELECT pr.id,
                pr.account_id,
                pr.user_id,
                pr.created_at,
                pr.status AS source_status,
                COALESCE(pr.ai_eval_generation, 0) + 1 AS next_generation,
                CASE
                  WHEN pr.trade_data_snapshot IS NULL
                    OR pr.trade_data_snapshot = 'null'::jsonb
                    THEN 'missing'
                  WHEN jsonb_typeof(pr.trade_data_snapshot)
                         IS DISTINCT FROM 'object'
                    THEN 'non_object'
                  ELSE 'empty_object'
                END AS snapshot_kind
           FROM payout_requests AS pr
          WHERE ${PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL}
            AND ($5::text IS NULL OR pr.id = $5)
            AND (
              $6::int IS NULL
              OR pr.ai_eval_generation = $6
            )
            AND pr.status IN ('pending', 'pending_review', 'awaiting_kyc')
            AND pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
            AND (
              pr.ai_eval_status IS NULL
              OR pr.ai_eval_status IN ('pending', 'failed')
              OR (
                pr.ai_eval_status = 'running'
                AND (
                  pr.updated_at < NOW() - INTERVAL '8 minutes'
                  OR (
                    $6::int IS NOT NULL
                    AND pr.ai_eval_generation = $6
                  )
                )
              )
              OR (
                pr.ai_eval_status = 'complete'
                AND UPPER(COALESCE(pr.ai_eval_decision, ''))
                      NOT IN ('APPROVE', 'DENY')
              )
            )
            AND pr.paid_at IS NULL
            AND pr.mercury_recipient_id IS NULL
            AND pr.mercury_transaction_id IS NULL
            AND pr.mercury_request_id IS NULL
            AND pr.mercury_execution_attempt_id IS NULL
            AND pr.mercury_send_status IS NULL
            AND pr.wise_recipient_id IS NULL
            AND pr.wise_quote_id IS NULL
            AND pr.wise_transfer_id IS NULL
            AND pr.wise_execution_attempt_id IS NULL
            AND pr.wise_send_status IS NULL
            AND NOT EXISTS (
              SELECT 1
                FROM payout_action_commands AS command
               WHERE command.payout_request_id = pr.id
                 AND command.status IN ('pending', 'executing', 'applied')
            )
          ORDER BY pr.created_at ASC, pr.id ASC
          LIMIT $1
          FOR UPDATE OF pr SKIP LOCKED
       ),
       remediated AS (
         UPDATE payout_requests AS pr
            SET ai_eval_status = 'remediation',
                ai_eval_decision = NULL,
                ai_eval_reason_code = $8::text,
                ai_eval_reasoning =
                  'The immutable request-time payout snapshot is absent or structurally empty. Positive payout entitlement cannot be reconstructed or truthfully approved/denied from mutable post-reset data. This is a Pilot-owned legacy data defect.',
                ai_eval_message = $7,
                ai_eval_flags = '[]'::jsonb,
                ai_eval_evidence = jsonb_build_object(
                  'v', $2::int,
                  'run', jsonb_build_object(
                    'payout_request_id', pr.id,
                    'user_id', pr.user_id,
                    'account_id', pr.account_id,
                    'generation', candidate.next_generation,
                    'requested_at', pr.created_at,
                    'evaluated_at', NOW(),
                    'evaluator_rev', $3::text,
                    'mode', 'system_remediation'
                  ),
                  'adjudication', jsonb_build_object(
                    'decision', NULL,
                    'authority', 'system_remediation',
                    'reason_code', $8::text
                  ),
                  'evidence_contract', jsonb_build_object(
                    'version', $4::int,
                    'generatedAt', NOW(),
                    'evaluatorRevision', $3::text,
                    'claims', jsonb_build_array(
                      jsonb_build_object(
                        'id',
                          'legacy_positive_entitlement_snapshot_unavailable',
                        'state', 'PERMANENTLY_UNAVAILABLE',
                        'cause', 'PERMANENT_LEGACY',
                        'owner', 'PILOT',
                        'affectedRules', jsonb_build_array(
                          'min_trading_days',
                          'min_winning_days',
                          'min_profit_per_win',
                          'payout_cap',
                          'profit_share_limit',
                          'drawdown',
                          'open_positions',
                          'contracted_holds'
                        ),
                        'sourceRefs', jsonb_build_array(
                          'payout_requests.trade_data_snapshot'
                        ),
                        'asOf', NOW(),
                        'retryAt', NULL,
                        'attempts', COALESCE(pr.ai_eval_attempts, 0),
                        'nonEnforceableFirmGap', FALSE
                      )
                    )
                  ),
                  'remediation', jsonb_build_object(
                    'kind', 'UNDECIDABLE_LEGACY_POSITIVE_FACT',
                    'snapshot_kind', candidate.snapshot_kind,
                    'owner', 'PILOT',
                    'automatic_reconstruction',
                      'not_possible_from_mutable_post_reset_state',
                    'compensation_authority', 'not_configured'
                  )
                ),
                ai_eval_evaluated_at = NOW(),
                ai_eval_error = NULL,
                ai_eval_next_retry_at = NULL,
                ai_eval_attempts = COALESCE(pr.ai_eval_attempts, 0) + 1,
                ai_eval_generation = candidate.next_generation,
                status = CASE
                  WHEN pr.status = 'pending_review' THEN 'pending'
                  ELSE pr.status
                END,
                review_reason = NULL,
                reviewed_at = CASE
                  WHEN pr.status = 'pending_review' THEN NULL
                  ELSE pr.reviewed_at
                END,
                updated_at = NOW()
           FROM candidates AS candidate
          WHERE pr.id = candidate.id
          RETURNING pr.id,
                    pr.account_id,
                    pr.user_id,
                    pr.ai_eval_generation,
                    pr.status,
                    candidate.source_status,
                    candidate.snapshot_kind
       ),
       notices AS (
         INSERT INTO payout_customer_notice_outbox (
           payout_request_id, eval_generation, notice_type, status,
           reason_code, customer_message, provider_idempotency_key,
           attempts, claimed_at, next_attempt_at, created_at, updated_at
         )
         SELECT remediated.id,
                remediated.ai_eval_generation,
                'system_correction',
                'pending',
                $8::text,
                $7,
                'payout-system-correction-' || remediated.id
                  || '-g' || remediated.ai_eval_generation::text,
                0,
                NULL,
                NOW(),
                NOW(),
                NOW()
           FROM remediated
         ON CONFLICT (payout_request_id, eval_generation, notice_type)
         DO NOTHING
       ),
       events AS (
         INSERT INTO payout_events (
           id, payout_request_id, event_type, stage, from_status, to_status,
           actor, actor_kind, visibility, message, payload, dedupe_key,
           created_at
         )
         SELECT 'pevt_' || SUBSTRING(
                  MD5(
                    remediated.id
                    || ':system-correction:'
                    || remediated.ai_eval_generation::text
                  ),
                  1,
                  24
                ),
                remediated.id,
                'system_correction',
                'automated_checks',
                remediated.source_status,
                remediated.status,
                'system',
                'system',
                'trader',
                'A legacy Pilot data record requires corrective resolution. This is not a rule violation or denial.',
                jsonb_build_object(
                  'eval_generation', remediated.ai_eval_generation,
                  'reason_code', $8::text,
                  'owner', 'PILOT',
                  'snapshot_kind', remediated.snapshot_kind
                ),
                remediated.id || ':system-correction:generation:'
                  || remediated.ai_eval_generation::text,
                NOW()
           FROM remediated
         ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       )
       SELECT id,
              account_id,
              user_id,
              ai_eval_generation,
              snapshot_kind
         FROM remediated`,
      [
        boundedLimit,
        PAYOUT_EVIDENCE_SCHEMA_VERSION,
        PAYOUT_EVALUATOR_REVISION,
        PAYOUT_EVIDENCE_SCHEMA_VERSION,
        exactPayoutId,
        exactGeneration,
        PAYOUT_SYSTEM_REMEDIATION_CUSTOMER_MESSAGE,
        PAYOUT_SYSTEM_REMEDIATION_REASON,
      ],
    )

    return rows.map(row => ({
      payoutRequestId: String(row.id),
      accountId: String(row.account_id),
      userId: String(row.user_id),
      evalGeneration: Number(row.ai_eval_generation),
      snapshotKind:
        String(row.snapshot_kind) as IrretrievablePayoutSnapshotKind,
    }))
  } catch (error) {
    console.error(
      '[payout-restitution] invalid-snapshot remediation failed:',
      error,
    )
    return []
  }
}

export const PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL = `
  SELECT pr.*
    FROM payout_requests AS pr
    LEFT JOIN accounts AS account ON account.id = pr.account_id
   WHERE jsonb_typeof(pr.trade_data_snapshot) = 'object'
     AND pr.trade_data_snapshot <> '{}'::jsonb
     AND (
       pr.trade_data_snapshot->'payoutPaymentTerms' IS NULL
       OR pr.trade_data_snapshot->'payoutPaymentTerms' = 'null'::jsonb
       OR (
         $3::boolean
         AND $1::text IS NOT NULL
       )
     )
     AND LOWER(BTRIM(COALESCE(
           NULLIF(pr.trade_data_snapshot->>'provider', ''),
           NULLIF(pr.provider, ''),
           NULLIF(account.provider, ''),
           ''
         ))) IN ('wealthcharts', 'volumetrica')
     AND ($1::text IS NULL OR pr.id = $1)
     AND ($2::int IS NULL OR pr.ai_eval_generation = $2)
     AND pr.status IN ('pending', 'pending_review', 'awaiting_kyc')
     AND pr.paid_at IS NULL
     AND pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
     AND (
       pr.ai_eval_status IS NULL
       OR pr.ai_eval_status IN ('pending', 'failed')
       OR (
         pr.ai_eval_status = 'running'
         AND (
           pr.updated_at < NOW() - INTERVAL '8 minutes'
           OR (
             $2::int IS NOT NULL
             AND pr.ai_eval_generation = $2
           )
         )
       )
       OR (
         pr.ai_eval_status = 'complete'
         AND UPPER(COALESCE(pr.ai_eval_decision, ''))
               NOT IN ('APPROVE', 'DENY')
       )
     )
     AND pr.reviewed_by IS NULL
     AND pr.mercury_recipient_id IS NULL
     AND pr.mercury_transaction_id IS NULL
     AND pr.mercury_status IS NULL
     AND pr.mercury_request_id IS NULL
     AND pr.mercury_execution_attempt_id IS NULL
     AND pr.mercury_send_status IS NULL
     AND pr.mercury_send_proposed_at IS NULL
     AND pr.mercury_send_terminal_at IS NULL
     AND pr.wise_recipient_id IS NULL
     AND pr.wise_quote_id IS NULL
     AND pr.wise_transfer_id IS NULL
     AND pr.wise_execution_attempt_id IS NULL
     AND pr.wise_send_status IS NULL
     AND pr.wise_send_proposed_at IS NULL
     AND pr.wise_send_terminal_at IS NULL
     AND NOT EXISTS (
       SELECT 1
         FROM payout_action_commands AS command
        WHERE command.payout_request_id = pr.id
     )
     AND NOT EXISTS (
       SELECT 1
         FROM webhook_logs AS audit
        WHERE audit.entity_id = pr.id
          AND audit.entity_type = 'payout_request'
          AND audit.source = 'admin-payout-eval-pin-override'
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_events AS event
        WHERE event.payout_request_id = pr.id
          AND event.actor_kind = 'admin'
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_coverage_exceptions AS coverage_exception
        WHERE coverage_exception.payout_request_id = pr.id
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_coverage_adjudications AS coverage_adjudication
        WHERE coverage_adjudication.payout_id = pr.id
     )
   ORDER BY pr.created_at ASC, pr.id ASC
   LIMIT 1
   FOR UPDATE OF pr SKIP LOCKED
`

export type LegacyPayoutPaymentTermsConvergence =
  | {
      outcome: 'migrated'
      payoutRequestId: string
      accountId: string
      evalGeneration: number
      tradeDataSnapshot: Record<string, unknown>
      terms: PayoutPaymentTerms
      sourceSnapshotSha256: string
    }
  | {
      outcome: 'system_remediation'
      payoutRequestId: string
      accountId: string
      evalGeneration: number
      failureReason: string
      sourceSnapshotSha256: string
    }
  | { outcome: 'none' }

function dbIso(value: unknown): string | null {
  if (value == null) return null
  const parsed = value instanceof Date ? value : new Date(String(value))
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

function dbJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

export async function convergeLegacyPayoutPaymentTerms(
  payoutRequestId?: string,
  expectedEvalGeneration?: number,
  includeExistingInvalidTerms = false,
): Promise<LegacyPayoutPaymentTermsConvergence> {
  const exactPayoutId = String(payoutRequestId ?? '').trim() || null
  const exactGeneration =
    Number.isInteger(expectedEvalGeneration)
    && Number(expectedEvalGeneration) >= 1
      ? Number(expectedEvalGeneration)
      : null
  const client = await sql.connect()
  let transactionOpen = false
  let discardClient = false
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
    transactionOpen = true
    await client.query(`SET LOCAL lock_timeout = '10s'`)

    const candidate = await client.query(
      PAYOUT_LEGACY_PAYMENT_TERMS_CANDIDATE_SQL,
      [
        exactPayoutId,
        exactGeneration,
        includeExistingInvalidTerms === true,
      ],
    )
    const row = candidate.rows[0]
    if (!row) {
      await client.query('COMMIT')
      transactionOpen = false
      return { outcome: 'none' }
    }

    const sourceSnapshot = dbJson(row.trade_data_snapshot)
    if (
      sourceSnapshot == null
      || typeof sourceSnapshot !== 'object'
      || Array.isArray(sourceSnapshot)
    ) {
      throw new Error(
        'locked legacy payment-terms candidate lost its object snapshot',
      )
    }
    const sourceSnapshotRecord =
      sourceSnapshot as Record<string, unknown>
    const sourceSnapshotSha256 = payoutJsonSha256(sourceSnapshotRecord)
    const sourceGeneration = Number(row.ai_eval_generation ?? 0)
    if (!Number.isInteger(sourceGeneration) || sourceGeneration < 0) {
      throw new Error(
        'locked legacy payment-terms candidate has invalid eval generation',
      )
    }
    const requestCreatedAt = dbIso(row.created_at)
    const reconstruction = reconstructLegacyPayoutPaymentTerms({
      payoutId: row.id,
      accountId: row.account_id,
      requestCreatedAt,
      grossAmountUsd: Number(row.amount),
      paymentMethod: row.payment_method,
      paymentDetails: dbJson(row.payment_details),
      tradeDataSnapshot: sourceSnapshotRecord,
      payoutTosVersion: row.tos_ack_version,
      payoutTosSha256: row.tos_ack_sha256,
      payoutTosSnapshot: dbJson(row.tos_ack_snapshot),
    })

    if (reconstruction.ok) {
      const keepRunning =
        exactGeneration !== null
        && row.ai_eval_status === 'running'
        && sourceGeneration === exactGeneration
      const migrated = await client.query(
        `UPDATE payout_requests AS pr
            SET trade_data_snapshot = jsonb_set(
                  pr.trade_data_snapshot,
                  '{payoutPaymentTerms}',
                  $4::jsonb,
                  TRUE
                ),
                ai_eval_status = CASE
                  WHEN $7::boolean THEN 'running'
                  ELSE 'pending'
                END,
                ai_eval_decision = NULL,
                ai_eval_reason_code = NULL,
                ai_eval_reasoning = NULL,
                ai_eval_message = NULL,
                ai_eval_flags = NULL,
                ai_eval_error = NULL,
                ai_eval_next_retry_at = CASE
                  WHEN $7::boolean THEN NULL
                  ELSE NOW()
                END,
                ai_eval_evaluated_at = CASE
                  WHEN $7::boolean THEN pr.ai_eval_evaluated_at
                  ELSE NULL
                END,
                status = CASE
                  WHEN pr.status = 'pending_review' THEN 'pending'
                  ELSE pr.status
                END,
                review_reason = NULL,
                reviewed_at = CASE
                  WHEN pr.status = 'pending_review' THEN NULL
                  ELSE pr.reviewed_at
                END,
                updated_at = NOW()
          WHERE pr.id = $1
            AND pr.trade_data_snapshot = $2::jsonb
            AND pr.ai_eval_generation IS NOT DISTINCT FROM $3::int
            AND pr.ai_eval_status IS NOT DISTINCT FROM $5::text
            AND pr.status = $6::text
            AND pr.reviewed_by IS NULL
            AND pr.paid_at IS NULL
            AND pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
            AND pr.mercury_recipient_id IS NULL
            AND pr.mercury_transaction_id IS NULL
            AND pr.mercury_status IS NULL
            AND pr.mercury_request_id IS NULL
            AND pr.mercury_execution_attempt_id IS NULL
            AND pr.mercury_send_status IS NULL
            AND pr.mercury_send_proposed_at IS NULL
            AND pr.mercury_send_terminal_at IS NULL
            AND pr.wise_recipient_id IS NULL
            AND pr.wise_quote_id IS NULL
            AND pr.wise_transfer_id IS NULL
            AND pr.wise_execution_attempt_id IS NULL
            AND pr.wise_send_status IS NULL
            AND pr.wise_send_proposed_at IS NULL
            AND pr.wise_send_terminal_at IS NULL
            AND (
              pr.trade_data_snapshot->'payoutPaymentTerms' IS NULL
              OR pr.trade_data_snapshot->'payoutPaymentTerms' = 'null'::jsonb
            )
            AND NOT EXISTS (
              SELECT 1
                FROM payout_action_commands AS command
               WHERE command.payout_request_id = pr.id
            )
            AND NOT EXISTS (
              SELECT 1
                FROM webhook_logs AS audit
               WHERE audit.entity_id = pr.id
                 AND audit.entity_type = 'payout_request'
                 AND audit.source = 'admin-payout-eval-pin-override'
            )
            AND NOT EXISTS (
              SELECT 1
                FROM payout_events AS event
               WHERE event.payout_request_id = pr.id
                 AND event.actor_kind = 'admin'
            )
            AND NOT EXISTS (
              SELECT 1
                FROM payout_coverage_exceptions AS coverage_exception
               WHERE coverage_exception.payout_request_id = pr.id
            )
            AND NOT EXISTS (
              SELECT 1
                FROM payout_coverage_adjudications AS coverage_adjudication
               WHERE coverage_adjudication.payout_id = pr.id
            )
          RETURNING pr.id, pr.account_id, pr.ai_eval_generation,
                    pr.trade_data_snapshot`,
        [
          String(row.id),
          JSON.stringify(sourceSnapshotRecord),
          sourceGeneration,
          JSON.stringify(reconstruction.terms),
          row.ai_eval_status ?? null,
          String(row.status),
          keepRunning,
        ],
      )
      const migratedRow = migrated.rows[0]
      if (!migratedRow) {
        throw new Error(
          'legacy payment-terms migration lost its snapshot/generation/audit fence',
        )
      }

      await client.query(
        `INSERT INTO payout_events (
           id, payout_request_id, event_type, stage, from_status, to_status,
           actor, actor_kind, visibility, message, payload, dedupe_key,
           created_at
         )
         VALUES (
           $1, $2, 'legacy_payment_terms_reconstructed',
           'automated_checks', $3, $4, 'system', 'system', 'internal',
           'Exact request-time payout payment terms were reconstructed from the immutable legacy snapshot, signed terms, and payout row.',
           jsonb_build_object(
             'eval_generation', $5::int,
             'source_snapshot_sha256', $6::text,
             'payment_terms_sha256', $7::text,
             'snapshot_mutation', 'append_payoutPaymentTerms_only',
             'evidence_contract_version_added', FALSE,
             'sibling_universe_markers_added', FALSE
           ),
           $8,
           NOW()
         )
         ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
        [
          `pevt_${crypto
            .createHash('md5')
            .update(`${String(row.id)}:legacy-payment-terms:v1`, 'utf8')
            .digest('hex')
            .slice(0, 24)}`,
          String(row.id),
          String(row.status),
          row.status === 'pending_review' ? 'pending' : String(row.status),
          sourceGeneration,
          sourceSnapshotSha256,
          reconstruction.terms.termsSha256,
          `${String(row.id)}:legacy-payment-terms:v1`,
        ],
      )
      const migratedSnapshot = dbJson(migratedRow.trade_data_snapshot)
      if (
        migratedSnapshot == null
        || typeof migratedSnapshot !== 'object'
        || Array.isArray(migratedSnapshot)
      ) {
        throw new Error(
          'legacy payment-terms migration returned a malformed snapshot',
        )
      }
      await client.query('COMMIT')
      transactionOpen = false
      return {
        outcome: 'migrated',
        payoutRequestId: String(migratedRow.id),
        accountId: String(migratedRow.account_id),
        evalGeneration: Number(migratedRow.ai_eval_generation ?? 0),
        tradeDataSnapshot:
          migratedSnapshot as Record<string, unknown>,
        terms: reconstruction.terms,
        sourceSnapshotSha256,
      }
    }

    const targetGeneration = sourceGeneration + 1
    const failureReason = reconstruction.reason.slice(0, 500)
    const remediated = await client.query(
      `UPDATE payout_requests AS pr
          SET ai_eval_status = 'remediation',
              ai_eval_decision = NULL,
              ai_eval_reason_code = $7,
              ai_eval_reasoning =
                'The exact signed payment contract for this legacy request cannot be reconstructed from its immutable snapshot and payout row. This is a Pilot-owned data defect, not a trader violation.',
              ai_eval_message = $8,
              ai_eval_flags = '[]'::jsonb,
              ai_eval_evidence = jsonb_build_object(
                'v', $9::int,
                'run', jsonb_build_object(
                  'payout_request_id', pr.id,
                  'user_id', pr.user_id,
                  'account_id', pr.account_id,
                  'eval_generation', $6::int,
                  'requested_at', pr.created_at,
                  'evaluated_at', NOW(),
                  'evaluator_rev', $10::text,
                  'mode', 'system_remediation'
                ),
                'adjudication', jsonb_build_object(
                  'decision', NULL,
                  'authority', 'system_remediation',
                  'reason_code', $7::text
                ),
                'evidence_contract', jsonb_build_object(
                  'version', $11::int,
                  'generatedAt', NOW(),
                  'evaluatorRevision', $10::text,
                  'claims', jsonb_build_array(
                    jsonb_build_object(
                      'id', 'legacy_payment_terms_unavailable',
                      'state', 'PERMANENTLY_UNAVAILABLE',
                      'cause', 'PERMANENT_LEGACY',
                      'owner', 'PILOT',
                      'affectedRules', jsonb_build_array(
                        'payment_destination',
                        'payout_amount',
                        'profit_split',
                        'signed_payout_terms'
                      ),
                      'sourceRefs', jsonb_build_array(
                        'payout_requests.trade_data_snapshot',
                        'payout_requests.payment_details',
                        'payout_requests.tos_ack_snapshot'
                      ),
                      'asOf', NOW(),
                      'retryAt', NULL,
                      'attempts', COALESCE(pr.ai_eval_attempts, 0),
                      'nonEnforceableFirmGap', FALSE
                    )
                  )
                ),
                'remediation', jsonb_build_object(
                  'kind', 'UNDECIDABLE_LEGACY_PAYMENT_CONTRACT',
                  'owner', 'PILOT',
                  'source_snapshot_sha256', $12::text,
                  'reconstruction_failure', $13::text,
                  'automatic_reconstruction', 'exact_inputs_failed',
                  'compensation_authority', 'not_configured'
                )
              ),
              ai_eval_evaluated_at = NOW(),
              ai_eval_error = NULL,
              ai_eval_next_retry_at = NULL,
              ai_eval_attempts = COALESCE(pr.ai_eval_attempts, 0) + 1,
              ai_eval_generation = $6,
              status = CASE
                WHEN pr.status = 'pending_review' THEN 'pending'
                ELSE pr.status
              END,
              rejection_reason = NULL,
              review_reason = NULL,
              reviewed_at = CASE
                WHEN pr.status = 'pending_review' THEN NULL
                ELSE pr.reviewed_at
              END,
              updated_at = NOW()
        WHERE pr.id = $1
          AND pr.trade_data_snapshot = $2::jsonb
          AND pr.ai_eval_generation IS NOT DISTINCT FROM $3::int
          AND pr.ai_eval_status IS NOT DISTINCT FROM $4::text
          AND pr.status = $5::text
          AND pr.reviewed_by IS NULL
          AND pr.paid_at IS NULL
          AND pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
          AND pr.mercury_recipient_id IS NULL
          AND pr.mercury_transaction_id IS NULL
          AND pr.mercury_status IS NULL
          AND pr.mercury_request_id IS NULL
          AND pr.mercury_execution_attempt_id IS NULL
          AND pr.mercury_send_status IS NULL
          AND pr.mercury_send_proposed_at IS NULL
          AND pr.mercury_send_terminal_at IS NULL
          AND pr.wise_recipient_id IS NULL
          AND pr.wise_quote_id IS NULL
          AND pr.wise_transfer_id IS NULL
          AND pr.wise_execution_attempt_id IS NULL
          AND pr.wise_send_status IS NULL
          AND pr.wise_send_proposed_at IS NULL
          AND pr.wise_send_terminal_at IS NULL
          AND (
            pr.trade_data_snapshot->'payoutPaymentTerms' IS NULL
            OR pr.trade_data_snapshot->'payoutPaymentTerms' = 'null'::jsonb
            OR $14::boolean
          )
          AND NOT EXISTS (
            SELECT 1
              FROM payout_action_commands AS command
             WHERE command.payout_request_id = pr.id
          )
          AND NOT EXISTS (
            SELECT 1
              FROM webhook_logs AS audit
             WHERE audit.entity_id = pr.id
               AND audit.entity_type = 'payout_request'
               AND audit.source = 'admin-payout-eval-pin-override'
          )
          AND NOT EXISTS (
            SELECT 1
              FROM payout_events AS event
             WHERE event.payout_request_id = pr.id
               AND event.actor_kind = 'admin'
          )
          AND NOT EXISTS (
            SELECT 1
              FROM payout_coverage_exceptions AS coverage_exception
             WHERE coverage_exception.payout_request_id = pr.id
          )
          AND NOT EXISTS (
            SELECT 1
              FROM payout_coverage_adjudications AS coverage_adjudication
             WHERE coverage_adjudication.payout_id = pr.id
          )
        RETURNING pr.id, pr.account_id, pr.user_id,
                  pr.ai_eval_generation, pr.status`,
      [
        String(row.id),
        JSON.stringify(sourceSnapshotRecord),
        sourceGeneration,
        row.ai_eval_status ?? null,
        String(row.status),
        targetGeneration,
        PAYOUT_PAYMENT_TERMS_REMEDIATION_REASON,
        PAYOUT_PAYMENT_TERMS_REMEDIATION_CUSTOMER_MESSAGE,
        PAYOUT_EVIDENCE_SCHEMA_VERSION,
        PAYOUT_EVALUATOR_REVISION,
        PAYOUT_EVIDENCE_SCHEMA_VERSION,
        sourceSnapshotSha256,
        failureReason,
        includeExistingInvalidTerms === true,
      ],
    )
    const remediatedRow = remediated.rows[0]
    if (!remediatedRow) {
      throw new Error(
        'legacy payment-terms remediation lost its snapshot/generation/audit fence',
      )
    }

    await client.query(
      `INSERT INTO payout_customer_notice_outbox (
         payout_request_id, eval_generation, notice_type, status,
         reason_code, customer_message, provider_idempotency_key,
         attempts, claimed_at, next_attempt_at, created_at, updated_at
       )
       VALUES (
         $1, $2, 'system_correction', 'pending',
         $3, $4, $5, 0, NULL, NOW(), NOW(), NOW()
       )
       ON CONFLICT (payout_request_id, eval_generation, notice_type)
       DO NOTHING`,
      [
        String(row.id),
        targetGeneration,
        PAYOUT_PAYMENT_TERMS_REMEDIATION_REASON,
        PAYOUT_PAYMENT_TERMS_REMEDIATION_CUSTOMER_MESSAGE,
        `payout-system-correction-${String(row.id)}-g${targetGeneration}`,
      ],
    )
    await client.query(
      `INSERT INTO payout_events (
         id, payout_request_id, event_type, stage, from_status, to_status,
         actor, actor_kind, visibility, message, payload, dedupe_key,
         created_at
       )
       VALUES (
         $1, $2, 'system_correction', 'automated_checks',
         $3, $4, 'system', 'system', 'trader',
         'A legacy signed payout payment contract could not be reconstructed. This is a Pilot-owned correction state, not a rule violation or denial.',
         jsonb_build_object(
           'eval_generation', $5::int,
           'reason_code', $6::text,
           'owner', 'PILOT',
           'source_snapshot_sha256', $7::text
         ),
         $8,
         NOW()
       )
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [
        `pevt_${crypto
          .createHash('md5')
          .update(
            `${String(row.id)}:payment-terms-remediation:${targetGeneration}`,
            'utf8',
          )
          .digest('hex')
          .slice(0, 24)}`,
        String(row.id),
        String(row.status),
        row.status === 'pending_review' ? 'pending' : String(row.status),
        targetGeneration,
        PAYOUT_PAYMENT_TERMS_REMEDIATION_REASON,
        sourceSnapshotSha256,
        `${String(row.id)}:payment-terms-remediation:generation:${targetGeneration}`,
      ],
    )
    await client.query('COMMIT')
    transactionOpen = false
    return {
      outcome: 'system_remediation',
      payoutRequestId: String(remediatedRow.id),
      accountId: String(remediatedRow.account_id),
      evalGeneration: Number(remediatedRow.ai_eval_generation),
      failureReason,
      sourceSnapshotSha256,
    }
  } catch (error: any) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discardClient = true
      }
    }
    throw error
  } finally {
    client.release(discardClient)
  }
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalJsonValue)
  }
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((result, key) => {
        const child = (value as Record<string, unknown>)[key]
        if (child !== undefined) {
          result[key] = canonicalJsonValue(child)
        }
        return result
      }, {})
  }
  return value
}

export function hashPayoutCorrectionEvidence(evidence: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalJsonValue(evidence ?? null)), 'utf8')
    .digest('hex')
}

export const PAYOUT_INVALID_SNAPSHOT_CORRECTION_CANDIDATE_SQL = `
  WITH eligible AS (
    SELECT pr.id, pr.account_id, pr.created_at,
           ROW_NUMBER() OVER (
             PARTITION BY pr.account_id
             ORDER BY pr.created_at ASC, pr.id ASC
           ) AS account_rank
      FROM payout_requests AS pr
     WHERE pr.status = 'rejected'
       AND pr.paid_at IS NULL
       AND pr.ai_eval_status = 'complete'
       AND UPPER(COALESCE(pr.ai_eval_decision, '')) = 'DENY'
       AND pr.ai_eval_reason_code = ANY($2::text[])
       AND COALESCE(pr.ai_eval_generation, 0) > 0
       AND COALESCE(pr.ai_eval_evidence->'run'->>'evaluator_rev', '')
             = ANY($3::text[])
       AND COALESCE(pr.ai_eval_evidence->'run'->>'eval_generation', '')
             = pr.ai_eval_generation::text
       AND CASE
             WHEN jsonb_typeof(pr.ai_eval_evidence->'coverage_missing')
                    = 'array'
               THEN jsonb_array_length(
                 pr.ai_eval_evidence->'coverage_missing'
               )
             ELSE 0
           END > 0
       AND CASE
             WHEN pr.ai_eval_flags IS NULL THEN 0
             WHEN jsonb_typeof(pr.ai_eval_flags) = 'array'
               THEN jsonb_array_length(pr.ai_eval_flags)
             ELSE 1
           END = 0
       AND ${PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL}
       AND pr.reviewed_by IS NULL
       AND POSITION(
             '[auto-rejected by AI eval at '
             IN COALESCE(pr.admin_notes, '')
           ) > 0
       AND pr.ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'
       AND pr.fraud_denial_email_status IS NULL
       AND pr.fraud_denial_email_claimed_at IS NULL
       AND pr.fraud_denial_email_sent_at IS NULL
       AND pr.mercury_recipient_id IS NULL
       AND pr.mercury_transaction_id IS NULL
       AND pr.mercury_status IS NULL
       AND pr.mercury_request_id IS NULL
       AND pr.mercury_execution_attempt_id IS NULL
       AND pr.mercury_send_status IS NULL
       AND pr.mercury_send_proposed_at IS NULL
       AND pr.mercury_send_terminal_at IS NULL
       AND pr.wise_recipient_id IS NULL
       AND pr.wise_quote_id IS NULL
       AND pr.wise_transfer_id IS NULL
       AND pr.wise_execution_attempt_id IS NULL
       AND pr.wise_send_status IS NULL
       AND pr.wise_send_proposed_at IS NULL
       AND pr.wise_send_terminal_at IS NULL
       AND NOT EXISTS (
         SELECT 1
           FROM payout_action_commands AS command
          WHERE command.payout_request_id = pr.id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM payout_restitution_actions AS prior
          WHERE prior.payout_request_id = pr.id
            AND prior.action = $1
       )
       AND NOT EXISTS (
         SELECT 1
           FROM webhook_logs AS audit
          WHERE audit.entity_id = pr.id
            AND audit.entity_type = 'payout_request'
            AND audit.source = 'admin-payout-eval-pin-override'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM payout_events AS event
          WHERE event.payout_request_id = pr.id
            AND event.actor_kind = 'admin'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM payout_coverage_exceptions AS coverage_exception
          WHERE coverage_exception.payout_request_id = pr.id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM payout_coverage_adjudications AS coverage_adjudication
          WHERE coverage_adjudication.payout_id = pr.id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM payout_requests AS active
          WHERE active.account_id = pr.account_id
            AND active.id <> pr.id
            AND active.status = ANY($4::text[])
       )
  )
  SELECT pr.*
    FROM eligible
    JOIN payout_requests AS pr ON pr.id = eligible.id
   WHERE eligible.account_rank = 1
   ORDER BY pr.created_at ASC, pr.id ASC
   LIMIT 1
   FOR UPDATE OF pr SKIP LOCKED
`

export const PAYOUT_INVALID_SNAPSHOT_REMEDIATION_SQL = `
  UPDATE payout_requests AS pr
     SET status = 'pending',
         ai_eval_status = 'remediation',
         ai_eval_decision = NULL,
         ai_eval_reason_code = $16,
         ai_eval_reasoning =
           'A known-bad strict data-gap denial was removed, but the immutable request-time payout snapshot is absent or structurally empty. Positive payout entitlement cannot be reconstructed or truthfully approved/denied from mutable post-reset data. This is a Pilot-owned legacy data defect.',
         ai_eval_message = $15,
         ai_eval_flags = '[]'::jsonb,
         ai_eval_error = NULL,
         ai_eval_attempts = COALESCE(pr.ai_eval_attempts, 0) + 1,
         ai_eval_next_retry_at = NULL,
         ai_eval_evaluated_at = NOW(),
         ai_eval_generation = $8,
         ai_eval_evidence = jsonb_build_object(
           'v', $13::int,
           'run', jsonb_build_object(
             'payout_request_id', pr.id,
             'user_id', pr.user_id,
             'account_id', pr.account_id,
             'generation', $8::int,
             'requested_at', pr.created_at,
             'evaluated_at', NOW(),
             'evaluator_rev', $7::text,
             'mode', 'system_remediation'
           ),
           'adjudication', jsonb_build_object(
             'decision', NULL,
             'authority', 'system_remediation',
             'reason_code', $16::text
           ),
           'evidence_contract', jsonb_build_object(
             'version', $14::int,
             'generatedAt', NOW(),
             'evaluatorRevision', $7::text,
             'claims', jsonb_build_array(
               jsonb_build_object(
                 'id', 'legacy_positive_entitlement_snapshot_unavailable',
                 'state', 'PERMANENTLY_UNAVAILABLE',
                 'cause', 'PERMANENT_LEGACY',
                 'owner', 'PILOT',
                 'affectedRules', jsonb_build_array(
                   'min_trading_days',
                   'min_winning_days',
                   'min_profit_per_win',
                   'payout_cap',
                   'profit_share_limit',
                   'drawdown',
                   'open_positions',
                   'contracted_holds'
                 ),
                 'sourceRefs', jsonb_build_array(
                   'payout_requests.trade_data_snapshot',
                   'payout_restitution_actions.source_ai_eval_evidence'
                 ),
                 'asOf', NOW(),
                 'retryAt', NULL,
                 'attempts', COALESCE(pr.ai_eval_attempts, 0),
                 'nonEnforceableFirmGap', FALSE
               )
             )
           ),
           'correction', jsonb_build_object(
             'action_id', $2::bigint,
             'action', $6::text,
             'source_evidence_sha256', $9::text,
             'source_eval_generation', $3::int,
             'target_eval_generation', $8::int,
             'source_evaluator_revision', $4::text,
             'target_evaluator_revision', $7::text,
             'source_reason_code', $5::text,
             'corrected_at', NOW()
           ),
           'remediation', jsonb_build_object(
             'kind', 'UNDECIDABLE_LEGACY_POSITIVE_FACT',
             'snapshot_kind', $17::text,
             'owner', 'PILOT',
             'automatic_reconstruction',
               'not_possible_from_mutable_post_reset_state',
             'compensation_authority', 'not_configured'
           )
         ),
         rejection_reason = NULL,
         review_reason = NULL,
         reviewed_at = NULL,
         admin_notes = COALESCE(pr.admin_notes, '') || $10::text,
         updated_at = NOW()
   WHERE pr.id = $1
     AND pr.status = 'rejected'
     AND pr.paid_at IS NULL
     AND pr.ai_eval_status = 'complete'
     AND UPPER(COALESCE(pr.ai_eval_decision, '')) = 'DENY'
     AND pr.ai_eval_reason_code = $5
     AND pr.ai_eval_generation = $3
     AND COALESCE(pr.ai_eval_evidence->'run'->>'evaluator_rev', '') = $4
     AND COALESCE(pr.ai_eval_evidence->'run'->>'eval_generation', '')
           = $3::text
     AND pr.ai_eval_evidence = $11::jsonb
     AND CASE
           WHEN jsonb_typeof(pr.ai_eval_evidence->'coverage_missing') = 'array'
             THEN jsonb_array_length(
               pr.ai_eval_evidence->'coverage_missing'
             )
           ELSE 0
         END > 0
     AND CASE
           WHEN pr.ai_eval_flags IS NULL THEN 0
           WHEN jsonb_typeof(pr.ai_eval_flags) = 'array'
             THEN jsonb_array_length(pr.ai_eval_flags)
           ELSE 1
         END = 0
     AND ${PAYOUT_IRRETRIEVABLE_SNAPSHOT_SQL}
     AND pr.reviewed_by IS NULL
     AND POSITION(
           '[auto-rejected by AI eval at '
           IN COALESCE(pr.admin_notes, '')
         ) > 0
     AND pr.fraud_denial_email_status IS NULL
     AND pr.fraud_denial_email_claimed_at IS NULL
     AND pr.fraud_denial_email_sent_at IS NULL
     AND pr.mercury_recipient_id IS NULL
     AND pr.mercury_transaction_id IS NULL
     AND pr.mercury_status IS NULL
     AND pr.mercury_request_id IS NULL
     AND pr.mercury_execution_attempt_id IS NULL
     AND pr.mercury_send_status IS NULL
     AND pr.mercury_send_proposed_at IS NULL
     AND pr.mercury_send_terminal_at IS NULL
     AND pr.wise_recipient_id IS NULL
     AND pr.wise_quote_id IS NULL
     AND pr.wise_transfer_id IS NULL
     AND pr.wise_execution_attempt_id IS NULL
     AND pr.wise_send_status IS NULL
     AND pr.wise_send_proposed_at IS NULL
     AND pr.wise_send_terminal_at IS NULL
     AND EXISTS (
       SELECT 1
         FROM payout_restitution_actions AS action
        WHERE action.id = $2
          AND action.payout_request_id = pr.id
          AND action.action = $6
          AND action.source_eval_generation = $3
          AND action.source_evaluator_revision = $4
          AND action.source_ai_eval_reason_code = $5
          AND action.target_evaluator_revision = $7
          AND action.target_eval_generation = $8
          AND action.source_evidence_sha256 = $9
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_action_commands AS command
        WHERE command.payout_request_id = pr.id
     )
     AND NOT EXISTS (
       SELECT 1
         FROM webhook_logs AS audit
        WHERE audit.entity_id = pr.id
          AND audit.entity_type = 'payout_request'
          AND audit.source = 'admin-payout-eval-pin-override'
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_events AS event
        WHERE event.payout_request_id = pr.id
          AND event.actor_kind = 'admin'
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_coverage_exceptions AS coverage_exception
        WHERE coverage_exception.payout_request_id = pr.id
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_coverage_adjudications AS coverage_adjudication
        WHERE coverage_adjudication.payout_id = pr.id
     )
     AND NOT EXISTS (
       SELECT 1
         FROM payout_requests AS active
        WHERE active.account_id = pr.account_id
          AND active.id <> pr.id
          AND active.status = ANY($12::text[])
     )
  RETURNING pr.id, pr.account_id, pr.user_id, pr.ai_eval_generation
`

export interface PayoutInvalidSnapshotCorrectionResult {
  payoutRequestId: string
  accountId: string
  userId: string
  actionId: number
  sourceEvalGeneration: number
  targetEvalGeneration: number
  sourceEvaluatorRevision: string
  targetEvaluatorRevision: string
  sourceReasonCode: string
  sourceEvidenceSha256: string
  snapshotKind: IrretrievablePayoutSnapshotKind
}

export async function claimInvalidSnapshotStrictDataGapCorrection(
  targetEvaluatorRevision = PAYOUT_EVALUATOR_REVISION,
): Promise<PayoutInvalidSnapshotCorrectionResult | null> {
  if (targetEvaluatorRevision !== PAYOUT_EVALUATOR_REVISION) {
    throw new Error(
      'invalid-snapshot correction target revision must equal the running evaluator revision',
    )
  }
  assertPayoutCorrectionTargetRevision(targetEvaluatorRevision)

  const client = await sql.connect()
  let transactionOpen = false
  let discardClient = false
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    transactionOpen = true
    await client.query(`SET LOCAL lock_timeout = '10s'`)

    const candidate = await client.query(
      PAYOUT_INVALID_SNAPSHOT_CORRECTION_CANDIDATE_SQL,
      [
        PAYOUT_STRICT_DATA_GAP_INVALID_SNAPSHOT_ACTION,
        [...PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS],
        [...PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS],
        [...PAYOUT_REMEDIATION_IN_FLIGHT_STATUSES],
      ],
    )
    const source = candidate.rows[0]
    if (!source) {
      await client.query('COMMIT')
      transactionOpen = false
      return null
    }

    const sourceGeneration = Number(source.ai_eval_generation)
    const sourceRevision = String(
      source.ai_eval_evidence?.run?.evaluator_rev ?? '',
    )
    const sourceReasonCode = String(source.ai_eval_reason_code ?? '')
    const sourceEvidenceSha256 = hashPayoutCorrectionEvidence(
      source.ai_eval_evidence,
    )
    const snapshotKind = classifyIrretrievablePayoutSnapshot(
      source.trade_data_snapshot,
    )
    const targetGeneration = sourceGeneration + 1
    if (
      !Number.isInteger(sourceGeneration)
      || sourceGeneration < 1
      || !sourceRevision
      || snapshotKind === null
      || !(PAYOUT_STRICT_DATA_GAP_SOURCE_REVISIONS as readonly string[])
        .includes(sourceRevision)
      || !(PAYOUT_STRICT_DATA_GAP_CORRECTION_REASONS as readonly string[])
        .includes(sourceReasonCode)
    ) {
      throw new Error(
        'locked payout left the invalid-snapshot strict-data correction cohort',
      )
    }

    const archived = await client.query(
      `INSERT INTO payout_restitution_actions (
         payout_request_id, account_id, action,
         source_eval_generation, source_evaluator_revision,
         target_eval_generation, target_evaluator_revision,
         source_ai_eval_decision, source_ai_eval_reason_code,
         source_ai_eval_reasoning, source_ai_eval_message,
         source_ai_eval_flags, source_ai_eval_evidence,
         source_evidence_sha256, source_status, source_rejection_reason,
         source_reviewed_by, source_reviewed_at,
         source_ai_eval_evaluated_at, source_admin_notes
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17,
         $18, $19, $20
       )
       ON CONFLICT (payout_request_id, action) DO NOTHING
       RETURNING id`,
      [
        String(source.id),
        String(source.account_id),
        PAYOUT_STRICT_DATA_GAP_INVALID_SNAPSHOT_ACTION,
        sourceGeneration,
        sourceRevision,
        targetGeneration,
        targetEvaluatorRevision,
        String(source.ai_eval_decision),
        sourceReasonCode,
        source.ai_eval_reasoning ?? null,
        source.ai_eval_message ?? null,
        JSON.stringify(source.ai_eval_flags ?? null),
        JSON.stringify(source.ai_eval_evidence),
        sourceEvidenceSha256,
        String(source.status),
        source.rejection_reason ?? null,
        source.reviewed_by ?? null,
        source.reviewed_at ?? null,
        source.ai_eval_evaluated_at ?? null,
        source.admin_notes ?? null,
      ],
    )
    const actionId = Number(archived.rows[0]?.id)
    if (!Number.isInteger(actionId) || actionId < 1) {
      await client.query('ROLLBACK')
      transactionOpen = false
      return null
    }

    const correctionNote =
      `\n[system decision correction ${PAYOUT_STRICT_DATA_GAP_INVALID_SNAPSHOT_ACTION}`
      + ` action=${actionId} source_evidence_sha256=${sourceEvidenceSha256}`
      + ` target_revision=${targetEvaluatorRevision}]`
    const corrected = await client.query(
      PAYOUT_INVALID_SNAPSHOT_REMEDIATION_SQL,
      [
        String(source.id),
        actionId,
        sourceGeneration,
        sourceRevision,
        sourceReasonCode,
        PAYOUT_STRICT_DATA_GAP_INVALID_SNAPSHOT_ACTION,
        targetEvaluatorRevision,
        targetGeneration,
        sourceEvidenceSha256,
        correctionNote,
        JSON.stringify(source.ai_eval_evidence),
        [...PAYOUT_REMEDIATION_IN_FLIGHT_STATUSES],
        PAYOUT_EVIDENCE_SCHEMA_VERSION,
        PAYOUT_EVIDENCE_SCHEMA_VERSION,
        PAYOUT_SYSTEM_REMEDIATION_CUSTOMER_MESSAGE,
        PAYOUT_SYSTEM_REMEDIATION_REASON,
        snapshotKind,
      ],
    )
    const correctedRow = corrected.rows[0]
    if (!correctedRow) {
      throw new Error(
        'invalid-snapshot correction lost its generation/revision/rail fence',
      )
    }

    await client.query(
      `INSERT INTO payout_customer_notice_outbox (
         payout_request_id, eval_generation, notice_type, status,
         reason_code, customer_message, provider_idempotency_key,
         attempts, claimed_at, next_attempt_at, created_at, updated_at
       )
       VALUES (
         $1, $2, 'system_correction', 'pending',
         $3, $4, $5, 0, NULL, NOW(), NOW(), NOW()
       )
       ON CONFLICT (payout_request_id, eval_generation, notice_type)
       DO NOTHING`,
      [
        String(source.id),
        targetGeneration,
        PAYOUT_SYSTEM_REMEDIATION_REASON,
        PAYOUT_SYSTEM_REMEDIATION_CUSTOMER_MESSAGE,
        `payout-system-correction-${String(source.id)}-g${targetGeneration}`,
      ],
    )
    await client.query(
      `INSERT INTO payout_events (
         id, payout_request_id, event_type, stage, from_status, to_status,
         actor, actor_kind, visibility, message, payload, dedupe_key,
         created_at
       )
       VALUES (
         $1, $2, 'system_correction', 'automated_checks',
         'rejected', 'pending', 'system', 'system', 'trader',
         'A known-bad automatic data-gap denial was corrected. The preserved request now requires firm-owned corrective resolution; this is not a rule violation.',
         jsonb_build_object(
           'eval_generation', $3::int,
           'reason_code', $4::text,
           'owner', 'PILOT',
           'action_id', $5::bigint,
           'source_evidence_sha256', $6::text,
           'snapshot_kind', $7::text
         ),
         $8,
         NOW()
       )
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [
        `pevt_${crypto
          .createHash('md5')
          .update(
            `${String(source.id)}:system-correction:${targetGeneration}`,
            'utf8',
          )
          .digest('hex')
          .slice(0, 24)}`,
        String(source.id),
        targetGeneration,
        PAYOUT_SYSTEM_REMEDIATION_REASON,
        actionId,
        sourceEvidenceSha256,
        snapshotKind,
        `${String(source.id)}:system-correction:generation:${targetGeneration}`,
      ],
    )

    await client.query('COMMIT')
    transactionOpen = false
    return {
      payoutRequestId: String(source.id),
      accountId: String(source.account_id),
      userId: String(source.user_id),
      actionId,
      sourceEvalGeneration: sourceGeneration,
      targetEvalGeneration: targetGeneration,
      sourceEvaluatorRevision: sourceRevision,
      targetEvaluatorRevision,
      sourceReasonCode,
      sourceEvidenceSha256,
      snapshotKind,
    }
  } catch (error: any) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discardClient = true
      }
    }

    if (String(error?.code ?? '') === '23505') return null
    throw error
  } finally {
    client.release(discardClient)
  }
}
