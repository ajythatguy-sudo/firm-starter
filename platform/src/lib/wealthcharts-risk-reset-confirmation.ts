import { sql } from '@vercel/postgres'
import {
  assertWcPayoutRiskResetV2SchemaReady,
  ensureSchemaStrict,
} from '@/lib/db'

const FLOOR_EPSILON = 0.005
const ACTIVITY_THRESHOLD_WINDOW_SECONDS = 60
const POST_ACTIVITY_TIMEOUT_MINUTES = 5

export type WcRiskResetConfirmationOutcome =
  | 'confirmed'
  | 'not_applicable'
  | 'awaiting_activity'
  | 'mismatch'
  | 'timed_out'
  | 'lost_cas'
  | 'error'

export interface WcRiskResetConfirmationResult {
  payoutId: string
  generation: number
  outcome: WcRiskResetConfirmationOutcome
  expectedFloor: number | null
  observedFloor?: number | null
  evidenceRedisMessageId?: string | null
  detail?: string
}

interface ConfirmationCandidate {
  attempt_id: number | string
  contract_version: number | string
  payout_request_id: string
  generation: number | string
  state: string
  confirmation_status: string
  external_account_id: string
  confirmation_requirement: string | null
  expected_floor: number | string | null
  response_at: Date | string | null
  call_started_at: Date | string | null
  threshold: number | string | null
  threshold_at: Date | string | null
  threshold_redis_message_id: string | null
  first_fill_at: Date | string | null
}

function asIso(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  const timestamp = Date.parse(String(value))
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
}

function centsEqual(left: number, right: number): boolean {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= FLOOR_EPSILON
}

async function transitionAttempt(input: {
  id: number
  contractVersion: 1 | 2
  fromStates: string[]
  state: string
  confirmationStatus: string
  observedFloor?: number | null
  evidenceRedisMessageId?: string | null
  evidenceObservedAt?: string | null
  confirmed?: boolean
  error?: string | null
  aggregateStatus?: 'submitted' | 'needs_review' | 'v2_confirmed' | 'v2_needs_review'
}): Promise<boolean> {
  const updated = await sql.query(
    `UPDATE wc_payout_risk_reset_attempts
        SET state = $3::text,
            confirmation_status = $4::text,
            observed_floor = $5::numeric,
            evidence_redis_message_id = $6::text,
            evidence_observed_at = $7::timestamptz,
            confirmed_at = CASE WHEN $8::boolean THEN NOW() ELSE confirmed_at END,
            last_error = $9::text,
            updated_at = NOW()
      WHERE id = $1::bigint
        AND contract_version = $10::smallint
        AND state = ANY($2::text[])
      RETURNING id`,
    [
      input.id,
      input.fromStates,
      input.state,
      input.confirmationStatus,
      input.observedFloor ?? null,
      input.evidenceRedisMessageId ?? null,
      input.evidenceObservedAt ?? null,
      input.confirmed === true,
      input.error ?? null,
      input.contractVersion,
    ],
  )
  if (updated.rows.length !== 1) return false
  if (input.aggregateStatus) {
    const aggregate = await sql.query(
      `UPDATE payout_requests AS payout
          SET wc_risk_reset_status = CASE
                WHEN $4::smallint = 2
                 AND payout.wc_risk_reset_status = 'v2_needs_review'
                 AND $2::text = 'v2_confirmed'
                  THEN payout.wc_risk_reset_status
                ELSE $2::text
              END,
              wc_risk_reset_claimed_at = NULL,
              wc_risk_reset_last_error = CASE
                WHEN $4::smallint = 2
                 AND payout.wc_risk_reset_status = 'v2_needs_review'
                 AND $2::text = 'v2_confirmed'
                  THEN payout.wc_risk_reset_last_error
                ELSE $3::text
              END,
              updated_at = NOW()
         FROM wc_payout_risk_reset_attempts AS attempt
        WHERE attempt.id = $1::bigint
          AND payout.id = attempt.payout_request_id
          AND attempt.contract_version = $4::smallint
          AND payout.wc_risk_reset_generation = attempt.generation
          AND (
            ($4::smallint = 2
             AND payout.wc_risk_reset_contract_version = 2
             AND payout.wc_risk_reset_status IN ('v2_awaiting_confirm', 'v2_needs_review'))
            OR
            ($4::smallint = 1
             AND COALESCE(payout.wc_risk_reset_contract_version, 1) = 1
             AND payout.wc_risk_reset_status IN ('awaiting_confirm', 'needs_review'))
          )
        RETURNING payout.id`,
      [input.id, input.aggregateStatus, input.error ?? null, input.contractVersion],
    )
    if (aggregate.rows.length !== 1) {

      console.error(`[wc-risk-reset-confirm] aggregate CAS lost attempt=${input.id} status=${input.aggregateStatus}`)
    }
  }
  return true
}

export async function reconcileWealthchartsRiskResetConfirmations(
  limit: number = 25,
): Promise<WcRiskResetConfirmationResult[]> {
  await ensureSchemaStrict()
  let v2Enabled = false
  try {
    const { loadBotConfig } = await import('@/lib/claude-config')
    v2Enabled = loadBotConfig().botPolicy.wc_payout_risk_reset_v2_enabled === true
  } catch {   }
  if (v2Enabled) {
    try {
      await assertWcPayoutRiskResetV2SchemaReady()
    } catch (error) {

      console.error(
        '[wc-risk-reset-confirm] v2 schema certification failed; draining legacy only:',
        error instanceof Error ? error.message : String(error),
      )
      v2Enabled = false
    }
  }
  const boundedLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), 100)
  const candidates = await sql.query<ConfirmationCandidate>(
    `SELECT attempt.id AS attempt_id,
            attempt.contract_version,
            attempt.payout_request_id,
            attempt.generation,
            attempt.state,
            attempt.confirmation_status,
            attempt.external_account_id,
            attempt.confirmation_requirement,
            attempt.expected_floor,
            attempt.response_at,
            attempt.call_started_at,
            threshold_frame.threshold,
            threshold_frame.observed_at AS threshold_at,
            threshold_frame.redis_message_id AS threshold_redis_message_id,
            first_fill.fill_time AS first_fill_at
       FROM wc_payout_risk_reset_attempts AS attempt
       LEFT JOIN LATERAL (
         SELECT next_attempt.call_started_at AS boundary_at
           FROM wc_payout_risk_reset_attempts AS next_attempt
          WHERE next_attempt.external_account_id = attempt.external_account_id
            AND next_attempt.id <> attempt.id
            AND next_attempt.call_started_at IS NOT NULL
            AND next_attempt.call_started_at > COALESCE(
                  attempt.call_started_at,
                  attempt.response_at,
                  attempt.claimed_at
                )
          ORDER BY next_attempt.call_started_at ASC, next_attempt.id ASC
          LIMIT 1
       ) AS next_attempt_boundary ON TRUE
       LEFT JOIN LATERAL (
         SELECT fill.fill_time
           FROM wc_fills AS fill
          WHERE fill.external_account_id = attempt.external_account_id
            AND fill.raw_row IS NOT NULL
            AND fill.redis_message_id ~ '^[0-9]+-[0-9]+$'
            AND fill.fill_time >= COALESCE(attempt.call_started_at, attempt.response_at)
            AND (
              next_attempt_boundary.boundary_at IS NULL
              OR fill.fill_time < next_attempt_boundary.boundary_at
            )
          ORDER BY fill.fill_time ASC, fill.id ASC
          LIMIT 1
       ) AS first_fill ON TRUE
       LEFT JOIN LATERAL (
         SELECT evidence.threshold,
                evidence.observed_at,
                evidence.redis_message_id
           FROM (
             SELECT snapshot.id,
                    (snapshot.raw_payload->'prop'->>'daily_calculated_threshold')::numeric AS threshold,
                    snapshot.observed_at,
                    snapshot.redis_message_id
               FROM wc_account_snapshots AS snapshot
              WHERE snapshot.external_account_id = attempt.external_account_id
                AND snapshot.raw_payload IS NOT NULL
                AND snapshot.redis_message_id ~ '^[0-9]+-[0-9]+$'

                AND snapshot.balance IS NOT NULL

                AND snapshot.observed_at >= COALESCE(attempt.call_started_at, attempt.response_at)
                AND (
                  next_attempt_boundary.boundary_at IS NULL
                  OR snapshot.observed_at < next_attempt_boundary.boundary_at
                )
                AND snapshot.raw_payload->'prop'->>'daily_calculated_threshold'
                      ~ '^-?[0-9]+(\\.[0-9]+)?$'
           ) AS evidence
          WHERE (
                  attempt.expected_floor IS NOT NULL
                  AND ABS(evidence.threshold - attempt.expected_floor) <= 0.005
                )
             OR (
                  first_fill.fill_time IS NOT NULL
                  AND evidence.observed_at >= first_fill.fill_time
                  AND evidence.observed_at <= first_fill.fill_time + INTERVAL '60 seconds'
                )

          ORDER BY CASE
                     WHEN ABS(evidence.threshold - attempt.expected_floor) <= 0.005 THEN 0
                     ELSE 1
                   END ASC,
                   evidence.observed_at ASC,
                   evidence.id ASC
          LIMIT 1
       ) AS threshold_frame ON TRUE
      WHERE (
          (attempt.contract_version = 1
           AND attempt.state IN ('awaiting', 'timed_out')
           AND attempt.confirmation_status IN ('pending', 'awaiting_activity', 'timed_out'))
          OR
          ($2::boolean = TRUE
           AND attempt.contract_version = 2
           AND attempt.confirmation_requirement = 'required'
           AND attempt.state IN ('v2_awaiting', 'v2_timed_out')
           AND attempt.confirmation_status IN ('v2_pending', 'v2_awaiting_activity', 'v2_timed_out'))
        )
      ORDER BY COALESCE(attempt.call_started_at, attempt.response_at, attempt.claimed_at) ASC,
               attempt.id ASC
      LIMIT $1::int`,
    [boundedLimit, v2Enabled],
  )

  const results: WcRiskResetConfirmationResult[] = []
  for (const row of candidates.rows) {
    const id = Number(row.attempt_id)
    const contractVersion: 1 | 2 = Number(row.contract_version) === 2 ? 2 : 1
    const v2 = contractVersion === 2
    const fromStates = v2 ? ['v2_awaiting', 'v2_timed_out'] : ['awaiting', 'timed_out']
    const generation = Number(row.generation)
    const expectedFloor = row.expected_floor == null ? null : Number(row.expected_floor)
    const observedFloor = row.threshold == null ? null : Number(row.threshold)
    const thresholdAt = asIso(row.threshold_at)
    const firstFillAt = asIso(row.first_fill_at)
    const base = {
      payoutId: String(row.payout_request_id),
      generation,
      expectedFloor,
      observedFloor,
      evidenceRedisMessageId: row.threshold_redis_message_id == null
        ? null
        : String(row.threshold_redis_message_id),
    }
    try {

      if (v2 && (row.confirmation_requirement !== 'required' || expectedFloor == null)) {
        const detail = 'required v2 risk-reset intent is missing its expected floor'
        const updated = await transitionAttempt({
          id,
          contractVersion,
          fromStates,
          state: 'v2_mismatch',
          confirmationStatus: 'v2_mismatch',
          error: detail,
          aggregateStatus: 'v2_needs_review',
        })
        results.push({ ...base, outcome: updated ? 'mismatch' : 'lost_cas', detail })
        continue
      }
      if (!v2 && expectedFloor == null) {
        const updated = await transitionAttempt({
          id,
          contractVersion,
          fromStates,
          state: 'awaiting',
          confirmationStatus: 'not_observable',
        })
        results.push({ ...base, outcome: updated ? 'not_applicable' : 'lost_cas' })
        continue
      }

      if (observedFloor != null && expectedFloor != null && thresholdAt && centsEqual(observedFloor, expectedFloor)) {
        const updated = await transitionAttempt({
          id,
          contractVersion,
          fromStates,
          state: v2 ? 'v2_confirmed' : 'confirmed',
          confirmationStatus: v2 ? 'v2_confirmed' : 'confirmed',
          observedFloor,
          evidenceRedisMessageId: base.evidenceRedisMessageId,
          evidenceObservedAt: thresholdAt,
          confirmed: true,
          aggregateStatus: v2 ? 'v2_confirmed' : 'submitted',
        })
        results.push({ ...base, outcome: updated ? 'confirmed' : 'lost_cas' })
        continue
      }

      const firstFillAgeMs = firstFillAt == null ? Number.NaN : Date.now() - Date.parse(firstFillAt)
      const activityCoupledMismatch = observedFloor != null
        && thresholdAt != null
        && firstFillAt != null
        && Date.parse(thresholdAt) >= Date.parse(firstFillAt)
        && Date.parse(thresholdAt) - Date.parse(firstFillAt)
             <= ACTIVITY_THRESHOLD_WINDOW_SECONDS * 1000
        && Number.isFinite(firstFillAgeMs)
        && firstFillAgeMs > POST_ACTIVITY_TIMEOUT_MINUTES * 60_000
      if (activityCoupledMismatch) {
        const detail = `first activity-coupled floor ${observedFloor} does not equal intended floor ${expectedFloor}`
        const updated = await transitionAttempt({
          id,
          contractVersion,
          fromStates,
          state: v2 ? 'v2_mismatch' : 'mismatch',
          confirmationStatus: v2 ? 'v2_mismatch' : 'mismatch',
          observedFloor,
          evidenceRedisMessageId: base.evidenceRedisMessageId,
          evidenceObservedAt: thresholdAt,
          error: detail,
          aggregateStatus: v2 ? 'v2_needs_review' : 'needs_review',
        })
        results.push({ ...base, outcome: updated ? 'mismatch' : 'lost_cas', detail })
        continue
      }

      if (Number.isFinite(firstFillAgeMs)
          && firstFillAgeMs > POST_ACTIVITY_TIMEOUT_MINUTES * 60_000) {
        const detail = `no confirmable threshold within ${POST_ACTIVITY_TIMEOUT_MINUTES} minutes of post-reset activity`
        const updated = await transitionAttempt({
          id,
          contractVersion,
          fromStates,
          state: v2 ? 'v2_timed_out' : 'timed_out',
          confirmationStatus: v2 ? 'v2_timed_out' : 'timed_out',
          observedFloor,
          evidenceRedisMessageId: base.evidenceRedisMessageId,
          evidenceObservedAt: thresholdAt,
          error: detail,
          aggregateStatus: v2 ? 'v2_needs_review' : 'needs_review',
        })
        results.push({ ...base, outcome: updated ? 'timed_out' : 'lost_cas', detail })
        continue
      }

      if (row.confirmation_status !== (v2 ? 'v2_awaiting_activity' : 'awaiting_activity')) {
        const updated = await transitionAttempt({
          id,
          contractVersion,
          fromStates,
          state: v2 ? 'v2_awaiting' : 'awaiting',
          confirmationStatus: v2 ? 'v2_awaiting_activity' : 'awaiting_activity',
        })
        results.push({ ...base, outcome: updated ? 'awaiting_activity' : 'lost_cas' })
      } else {
        results.push({ ...base, outcome: 'awaiting_activity' })
      }
    } catch (error: any) {
      results.push({ ...base, outcome: 'error', detail: error?.message || String(error) })
    }
  }
  return results
}
