import { sql } from '@vercel/postgres'
import { createHash } from 'node:crypto'
import {
  armWcPayoutRiskResetV2Execution,
  assertWcPayoutRiskResetV2SchemaReady,
  getAccountById,
} from '@/lib/db'
import {
  classifyWcReadToken,
  getWcAccount,
  modifyWcAccountWithLeaseHeld,
  wcEquityRunWithLeaseHeld,
  wcAccountRiskFields,
  wcAccountUsesEodDrawdown,
  type WcAccountRiskFields,
} from '@/lib/wealthcharts'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'
import type { AccountStyle } from '@/lib/accountRules'

const CLAIM_STALE_AFTER = "INTERVAL '15 minutes'"
const REQUEST_BOUNDARY_MAX_AGE = "INTERVAL '5 minutes'"
const PROVIDER_FRAME_MAX_AGE = "INTERVAL '90 seconds'"
const INGEST_PREFIX_MAX_AGE = "INTERVAL '30 seconds'"

interface ResetClaim {
  payout_id: string
  account_id: string
  external_account_id: string
  reset_generation: number | string | null
  reset_balance: number | string | null
  reset_claimed_at: Date | string | null
  equity_status: string | null
}

export type WcEquityResetOutcome =
  | 'submitted'
  | 'failed'
  | 'skipped_trailing'
  | 'reversed_trailing'
  | 'skipped_inactive'
  | 'gated_off'
  | 'already_attempted'
  | 'not_marked'
  | 'unknown'
  | 'applied_unrecorded'

export type WealthchartsPaidRiskResetResult = {
  payoutId: string
  outcome: 'confirmed' | 'not_applicable' | 'awaiting_confirm' | 'failed' | 'needs_review' | 'skipped' | 'superseded'
  generation?: number
  balance?: number
  equity?: WcEquityResetOutcome
  error?: string
}

export interface WealthchartsPaidRiskResetRecoveryResult {
  attempted: number
  confirmed: number
  not_applicable: number
  failed: number
  awaiting_confirm: number
  needs_review: number
  skipped: number
  superseded: number
  equityResumed: number
  equityConfirmed: number
}

type EquityStatusWriteResult =
  | { outcome: 'updated' }
  | { outcome: 'lost_cas' }
  | { outcome: 'db_error'; error: string }

type WcEquityResetIntent =
  | 'debit_required'
  | 'not_required_at_size'
  | 'not_required_unmarked'
  | 'gated'
  | 'skipped_trailing'
  | 'skipped_inactive'
  | 'unresolved_prior'

type WcEquityConfirmationStatus =
  | 'pending'
  | 'not_required'
  | 'transport_accepted'
  | 'provider_confirmed'
  | 'refused'
  | 'ambiguous'
  | 'unresolved'

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || 'Unknown WC risk-reset error')
  return raw.slice(0, 1000)
}

async function pageResetTerminal(input: {
  outcome: string
  payoutId: string
  accountId?: string | null
  externalAccountId?: string | null
  title: string
  body: string
  context?: Record<string, string | number | null | undefined>
}): Promise<void> {
  try {
    const { sendOpsAlert } = await import('@/lib/ops-alert')
    const scope = input.externalAccountId || input.accountId || input.payoutId
    await sendOpsAlert({
      key: `wc-risk-reset:${input.outcome}:${scope}`,
      title: input.title,
      body: input.body,
      context: {
        payoutId: input.payoutId,
        accountId: input.accountId ?? undefined,
        externalAccountId: input.externalAccountId ?? undefined,
        outcome: input.outcome,
        ...(input.context ?? {}),
      },
    })
  } catch (alertError) {
    console.error('[wc-risk-reset] ops alert failed (swallowed):', errorMessage(alertError))
  }
}

async function wcPayoutRiskResetV2Enabled(): Promise<boolean> {
  try {
    const { loadBotConfig } = await import('@/lib/claude-config')
    return loadBotConfig().botPolicy.wc_payout_risk_reset_v2_enabled === true
  } catch {
    return false
  }
}

async function quarantinePreExecutionV2Payout(
  payoutId: string,
): Promise<string | null> {
  const quarantined = await sql.query<{ reason: string }>(
    `UPDATE payout_requests AS payout
        SET wc_risk_reset_status = 'v2_needs_review',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error = CASE
              WHEN payout.created_at < control.execution_armed_at
                THEN 'Phase-A WealthCharts reset predates the durable v2 execution epoch; review provider state without replaying the absolute floor write'
              ELSE 'WealthCharts reset exceeded the five-minute automatic execution window before claim'
            END,
            updated_at = NOW()
       FROM wc_payout_risk_reset_v2_control AS control
      WHERE payout.id = $1::text
        AND control.singleton = TRUE
        AND control.execution_armed_at IS NOT NULL
        AND payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_status IN ('v2_pending', 'v2_retryable')
        AND (
          payout.created_at < control.execution_armed_at
          OR payout.created_at < NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
        )
      RETURNING payout.wc_risk_reset_last_error AS reason`,
    [payoutId],
  )
  return quarantined.rows[0]?.reason == null
    ? null
    : String(quarantined.rows[0].reason)
}

async function markPreCallNeedsReview(
  payoutId: string,
  generation: number,
  error: string,
): Promise<boolean> {
  await sql.query(
    `UPDATE wc_payout_risk_reset_attempts
        SET state = 'v2_pre_call_failed',
            last_error = $3::text,
            updated_at = NOW()
      WHERE payout_request_id = $1::text
        AND generation = $2::int
        AND contract_version = 2
        AND state = 'v2_claimed'
        AND call_started_at IS NULL`,
    [payoutId, generation, error],
  )
  const reviewed = await sql.query(
    `UPDATE payout_requests
        SET wc_risk_reset_status = 'v2_needs_review',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error = $3::text,
            updated_at = NOW()
      WHERE id = $1::text
        AND wc_risk_reset_generation = $2::int
        AND wc_risk_reset_contract_version = 2
        AND wc_risk_reset_status = 'v2_sending'
        AND NOT EXISTS (
          SELECT 1
            FROM wc_payout_risk_reset_attempts AS attempt
           WHERE attempt.payout_request_id = payout_requests.id
             AND attempt.generation = payout_requests.wc_risk_reset_generation
             AND attempt.contract_version = 2
             AND attempt.call_started_at IS NOT NULL
        )
      RETURNING id`,
    [payoutId, generation, error],
  )
  return reviewed.rows.length > 0
}

async function requestBoundarySafetyReason(
  payoutId: string,
  generation: number,
  phase: 'pre_risk' | 'pre_equity',
): Promise<string | null> {
  const { rows } = await sql.query<{ reason: string | null }>(
    `SELECT CASE
              WHEN control.execution_armed_at IS NULL
                THEN 'v2 execution epoch is not armed'
              WHEN payout.created_at < control.execution_armed_at
                THEN 'payout predates the v2 execution epoch'
              WHEN payout.created_at > NOW() + INTERVAL '1 second'
                THEN 'request boundary is ahead of the database clock'
              WHEN ingest_state.state_key IS NULL
                OR ingest_state.healthy IS DISTINCT FROM TRUE
                OR COALESCE(ingest_state.pending_count, 1) <> 0
                OR ingest_state.last_error IS NOT NULL
                OR ingest_state.checked_at < NOW() - ${INGEST_PREFIX_MAX_AGE}
                THEN 'provider stream ingest prefix is not freshly verified complete'
              WHEN COALESCE(ingest_state.verified_complete_cursor, '')
                     !~ '^[0-9]+-[0-9]+$'
                OR COALESCE(ingest_state.stream_tail_cursor, '')
                     !~ '^[0-9]+-[0-9]+$'
                OR COALESCE(ingest_state.group_delivered_cursor, '')
                     !~ '^[0-9]+-[0-9]+$'
                THEN 'provider stream ingest prefix carries a malformed cursor'
              WHEN ROW(
                     split_part(ingest_state.verified_complete_cursor, '-', 1)::numeric,
                     split_part(ingest_state.verified_complete_cursor, '-', 2)::numeric
                   ) <> ROW(
                     split_part(ingest_state.stream_tail_cursor, '-', 1)::numeric,
                     split_part(ingest_state.stream_tail_cursor, '-', 2)::numeric
                   )
                OR ROW(
                     split_part(ingest_state.group_delivered_cursor, '-', 1)::numeric,
                     split_part(ingest_state.group_delivered_cursor, '-', 2)::numeric
                   ) < ROW(
                     split_part(ingest_state.verified_complete_cursor, '-', 1)::numeric,
                     split_part(ingest_state.verified_complete_cursor, '-', 2)::numeric
                   )
                THEN 'provider stream ingest prefix is not freshly verified complete'
              WHEN payout.created_at < NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
                THEN 'request boundary is older than the five-minute automatic execution window'
              WHEN boundary_frame.redis_message_id IS NULL
                THEN 'canonical request-boundary balance frame is unavailable'
              WHEN boundary_frame.observed_at
                     < payout.created_at - ${PROVIDER_FRAME_MAX_AGE}
                THEN 'canonical request-boundary balance frame is stale'
              WHEN ABS(boundary_frame.balance - attempt.anchor_balance) > 0.005
                THEN 'canonical request-boundary balance no longer matches the frozen anchor'
              WHEN ROW(
                     split_part(latest_frame.redis_message_id, '-', 1)::numeric,
                     split_part(latest_frame.redis_message_id, '-', 2)::numeric
                   ) > ROW(
                     split_part(ingest_state.verified_complete_cursor, '-', 1)::numeric,
                     split_part(ingest_state.verified_complete_cursor, '-', 2)::numeric
                   )
                THEN 'latest retained provider frame is beyond the verified complete ingest prefix'
              WHEN EXISTS (
                SELECT 1
                  FROM wc_account_snapshots AS changed
                 WHERE changed.external_account_id = attempt.external_account_id
                   AND changed.balance IS NOT NULL
                   AND changed.raw_payload IS NOT NULL
                   AND (
                     (
                       changed.redis_message_id ~ '^[0-9]+-[0-9]+$'
                       AND ROW(
                         split_part(changed.redis_message_id, '-', 1)::numeric,
                         split_part(changed.redis_message_id, '-', 2)::numeric
                       ) > ROW(
                         split_part(boundary_frame.redis_message_id, '-', 1)::numeric,
                         split_part(boundary_frame.redis_message_id, '-', 2)::numeric
                       )
                       AND ROW(
                         split_part(changed.redis_message_id, '-', 1)::numeric,
                         split_part(changed.redis_message_id, '-', 2)::numeric
                       ) <= ROW(
                         split_part(latest_frame.redis_message_id, '-', 1)::numeric,
                         split_part(latest_frame.redis_message_id, '-', 2)::numeric
                       )
                     )
                     OR (
                       COALESCE(changed.redis_message_id, '')
                         !~ '^[0-9]+-[0-9]+$'
                       AND changed.observed_at > boundary_frame.observed_at
                       AND changed.observed_at <= latest_frame.observed_at
                     )
                   )
                   AND ABS(changed.balance - attempt.anchor_balance) > 0.005
              ) THEN 'provider balance activity occurred after the request boundary'
              WHEN EXISTS (
                SELECT 1
                  FROM wc_fills AS fill
                 WHERE fill.external_account_id = attempt.external_account_id
                   AND fill.raw_row IS NOT NULL
                   AND fill.redis_message_id ~ '^[0-9]+-[0-9]+$'
                   AND (
                     fill.fill_time > payout.created_at
                     OR ROW(
                          split_part(fill.redis_message_id, '-', 1)::numeric,
                          split_part(fill.redis_message_id, '-', 2)::numeric
                        ) > ROW(
                          split_part(boundary_frame.redis_message_id, '-', 1)::numeric,
                          split_part(boundary_frame.redis_message_id, '-', 2)::numeric
                        )
                   )
              ) THEN 'provider fill activity occurred after the request boundary'
              WHEN EXISTS (
                SELECT 1
                  FROM wc_stream_quarantine AS gap
                 WHERE gap.resolved_at IS NULL
                   AND (
                     gap.external_account_id = attempt.external_account_id
                     OR gap.external_account_id IS NULL
                     OR BTRIM(gap.external_account_id) = ''
                   )
                   AND (
                     (
                       gap.redis_message_id ~ '^[0-9]+-[0-9]+$'
                       AND ROW(
                         split_part(gap.redis_message_id, '-', 1)::numeric,
                         split_part(gap.redis_message_id, '-', 2)::numeric
                       ) > ROW(
                         split_part(boundary_frame.redis_message_id, '-', 1)::numeric,
                         split_part(boundary_frame.redis_message_id, '-', 2)::numeric
                       )
                       AND ROW(
                         split_part(gap.redis_message_id, '-', 1)::numeric,
                         split_part(gap.redis_message_id, '-', 2)::numeric
                       ) <= ROW(
                         split_part(latest_frame.redis_message_id, '-', 1)::numeric,
                         split_part(latest_frame.redis_message_id, '-', 2)::numeric
                       )
                     )
                     OR (
                       COALESCE(gap.redis_message_id, '')
                         !~ '^[0-9]+-[0-9]+$'
                       AND gap.observed_at > boundary_frame.observed_at
                       AND gap.observed_at <= latest_frame.observed_at
                     )
                   )
              ) THEN 'provider stream completeness is unresolved for the account'
              ELSE NULL
            END AS reason
       FROM payout_requests AS payout
       JOIN wc_payout_risk_reset_attempts AS attempt
         ON attempt.payout_request_id = payout.id
        AND attempt.generation = payout.wc_risk_reset_generation
        AND attempt.contract_version = 2
       JOIN wc_payout_risk_reset_v2_control AS control
         ON control.singleton = TRUE
       LEFT JOIN wc_stream_ingest_state AS ingest_state
         ON ingest_state.state_key = 'primary'
       LEFT JOIN LATERAL (
         SELECT snapshot.balance, snapshot.observed_at,
                snapshot.redis_message_id
           FROM wc_account_snapshots AS snapshot
          WHERE snapshot.external_account_id = attempt.external_account_id
            AND snapshot.balance IS NOT NULL
            AND snapshot.raw_payload IS NOT NULL
            AND snapshot.redis_message_id ~ '^[0-9]+-[0-9]+$'

            AND snapshot.created_at <= attempt.claimed_at
            AND snapshot.observed_at <= payout.created_at
          ORDER BY snapshot.observed_at DESC, snapshot.id DESC
          LIMIT 1
       ) AS boundary_frame ON TRUE
       LEFT JOIN LATERAL (
         SELECT snapshot.observed_at, snapshot.redis_message_id
           FROM wc_account_snapshots AS snapshot
          WHERE snapshot.external_account_id = attempt.external_account_id
            AND snapshot.raw_payload IS NOT NULL
            AND snapshot.redis_message_id ~ '^[0-9]+-[0-9]+$'
            AND snapshot.observed_at <= NOW()
          ORDER BY split_part(snapshot.redis_message_id, '-', 1)::numeric DESC,
                   split_part(snapshot.redis_message_id, '-', 2)::numeric DESC,
                   snapshot.id DESC
          LIMIT 1
       ) AS latest_frame ON TRUE
      WHERE payout.id = $1::text
        AND payout.wc_risk_reset_generation = $2::int
        AND payout.wc_risk_reset_contract_version = 2
        AND (
          (
            $3::text = 'pre_risk'
            AND payout.wc_risk_reset_status = 'v2_sending'
            AND attempt.state = 'v2_claimed'
            AND attempt.call_started_at IS NULL
          )
          OR (
            $3::text = 'pre_equity'
            AND payout.wc_risk_reset_status IN (
              'v2_awaiting_confirm', 'v2_confirmed'
            )
            AND payout.wc_equity_reset_status = 'v2_pending'
            AND payout.wc_equity_reset_attempt_at IS NULL
            AND attempt.state IN ('v2_awaiting', 'v2_confirmed')
            AND attempt.response_status BETWEEN 200 AND 299
            AND attempt.response_at IS NOT NULL
            AND attempt.equity_reset_intent = 'debit_required'
            AND attempt.equity_confirmation_status = 'pending'
          )
        )`,
    [payoutId, generation, phase],
  )
  if (rows.length !== 1) {
    return 'current-generation v2 intent is unavailable for the pre-call safety check'
  }
  return rows[0].reason == null ? null : String(rows[0].reason)
}

async function liveProviderBoundarySafetyReason(
  externalAccountId: string,
  anchorBalance: number,
): Promise<string | null> {
  let read: Awaited<ReturnType<typeof getWcAccount>>
  try {
    read = await getWcAccount(externalAccountId)
  } catch (error) {
    return `fresh WealthCharts account read failed: ${errorMessage(error)}`
  }
  if (!read.success) {
    return `fresh WealthCharts account read was refused (${read.status}): ${read.message ?? 'unknown error'}`
  }
  if (String(read.data?.account_id ?? '') !== externalAccountId) {
    return 'fresh WealthCharts account read returned the wrong account id'
  }

  const liveness = classifyWcReadToken(read.data?.status)
  if (liveness !== 'live') {
    return `fresh WealthCharts account is not live (${liveness}: ${String(read.data?.status ?? 'missing')})`
  }
  const currentBalance = Number(read.data?.current_balance)
  if (!Number.isFinite(currentBalance)
      || Math.abs(currentBalance - anchorBalance) > 0.005) {
    return 'fresh WealthCharts balance does not equal the frozen request anchor'
  }
  return null
}

async function markPreCallRetryable(
  payoutId: string,
  generation: number,
  error: string,
): Promise<boolean> {

  await sql.query(
    `UPDATE wc_payout_risk_reset_attempts
        SET state = 'v2_pre_call_failed',
            last_error = $3::text,
            updated_at = NOW()
      WHERE payout_request_id = $1::text
        AND generation = $2::int
        AND contract_version = 2
        AND state = 'v2_claimed'
        AND call_started_at IS NULL`,
    [payoutId, generation, error],
  )
  const failed = await sql.query(
    `UPDATE payout_requests
        SET wc_risk_reset_status = 'v2_retryable',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error = $3,
            updated_at = NOW()
      WHERE id = $1
        AND wc_risk_reset_generation = $2
        AND wc_risk_reset_contract_version = 2
        AND wc_risk_reset_status = 'v2_sending'
        AND NOT EXISTS (
          SELECT 1
            FROM wc_payout_risk_reset_attempts AS attempt
           WHERE attempt.payout_request_id = payout_requests.id
             AND attempt.generation = payout_requests.wc_risk_reset_generation
             AND attempt.contract_version = 2
             AND attempt.call_started_at IS NOT NULL
        )`,
    [payoutId, generation, error],
  )
  return (failed.rowCount ?? failed.rows.length) > 0
}

async function markClaimNeedsReview(
  payoutId: string,
  generation: number,
  error: string,
): Promise<boolean> {
  const reviewed = await sql.query(
    `UPDATE payout_requests
        SET wc_risk_reset_status = 'v2_needs_review',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error = $3::text,
            updated_at = NOW()
      WHERE id = $1::text
        AND wc_risk_reset_generation = $2::int
        AND wc_risk_reset_contract_version = 2
        AND wc_risk_reset_status IN (
          'v2_sending', 'v2_awaiting_confirm', 'v2_confirmed',
          'v2_not_applicable', 'v2_needs_review'
        )
      RETURNING id`,
    [payoutId, generation, error],
  )
  return reviewed.rows.length === 1
}

async function insertRiskResetAttempt(input: {
  payoutId: string
  generation: number
  accountId: string
  externalAccountId: string
  anchorBalance: number
  expectedFloor: number | null
  confirmationRequirement: 'required' | 'not_applicable'
  equityResetIntent: WcEquityResetIntent
  equityExpectedDebit: number | null
  equityConfirmationStatus: WcEquityConfirmationStatus
  claimedAt: string
  changes: Partial<WcAccountRiskFields>
}): Promise<boolean> {
  const payload = JSON.stringify(input.changes)
  const payloadSha256 = createHash('sha256').update(payload).digest('hex')
  const inserted = await sql.query(
    `INSERT INTO wc_payout_risk_reset_attempts
       (payout_request_id, contract_version, generation, account_id, external_account_id,
        confirmation_requirement, equity_reset_intent, equity_expected_debit,
        equity_confirmation_status,
        state, confirmation_status, anchor_balance, expected_floor,
        request_payload, request_sha256, claimed_at)
     VALUES ($1::text, 2, $2::int, $3::text, $4::text,
             $5::text, $6::text, $7::numeric, $8::text,
             'v2_claimed', 'v2_pending', $9::numeric, $10::numeric,
             $11::jsonb, $12::text, $13::timestamptz)
     ON CONFLICT (payout_request_id, generation) DO NOTHING
     RETURNING id`,
    [
      input.payoutId,
      input.generation,
      input.accountId,
      input.externalAccountId,
      input.confirmationRequirement,
      input.equityResetIntent,
      input.equityExpectedDebit,
      input.equityConfirmationStatus,
      input.anchorBalance,
      input.expectedFloor,
      payload,
      payloadSha256,
      input.claimedAt,
    ],
  )
  return inserted.rows.length === 1
}

async function markRiskResetCallStarted(
  payoutId: string,
  generation: number,
): Promise<boolean> {
  const started = await sql.query(
    `UPDATE wc_payout_risk_reset_attempts
        SET state = 'v2_call_started',
            call_started_at = NOW(),
            updated_at = NOW()
      WHERE payout_request_id = $1::text
        AND generation = $2::int
        AND contract_version = 2
        AND state = 'v2_claimed'
        AND call_started_at IS NULL
      RETURNING id`,
    [payoutId, generation],
  )
  return started.rows.length === 1
}

async function markRiskResetAttemptResponse(input: {
  payoutId: string
  generation: number
  state: 'v2_awaiting' | 'v2_refused' | 'v2_ambiguous' | 'v2_not_applicable'
  confirmationStatus: 'v2_pending' | 'v2_not_applicable'
  status?: number | null
  message?: string | null
}): Promise<boolean> {
  const updated = await sql.query(
    `UPDATE wc_payout_risk_reset_attempts
        SET state = $3::text,
            confirmation_status = $4::text,
            response_at = CASE WHEN $3::text IN ('v2_awaiting', 'v2_refused', 'v2_not_applicable') THEN NOW() ELSE response_at END,
            response_status = $5::int,
            response_message = $6::text,
            last_error = CASE WHEN $3::text IN ('v2_refused', 'v2_ambiguous') THEN $6::text ELSE NULL END,
            updated_at = NOW()
      WHERE payout_request_id = $1::text
        AND generation = $2::int
        AND contract_version = 2
        AND state = 'v2_call_started'
      RETURNING id`,
    [
      input.payoutId,
      input.generation,
      input.state,
      input.confirmationStatus,
      input.status ?? null,
      input.message ?? null,
    ],
  )
  return updated.rows.length === 1
}

async function markRiskClaimAccepted(input: {
  payoutId: string
  generation: number
  status: 'v2_awaiting_confirm' | 'v2_not_applicable'
}): Promise<boolean> {
  const updated = await sql.query(
    `UPDATE payout_requests
        SET wc_risk_reset_status = $3::text,
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_submitted_at = NOW(),
            wc_risk_reset_last_error = NULL,
            updated_at = NOW()
      WHERE id = $1::text
        AND wc_risk_reset_generation = $2::int
        AND wc_risk_reset_contract_version = 2
        AND wc_risk_reset_status = 'v2_sending'
      RETURNING id`,
    [input.payoutId, input.generation, input.status],
  )
  return updated.rows.length === 1
}

async function markEquityAttemptResponse(input: {
  payoutId: string
  generation: number
  status: 'transport_accepted' | 'refused' | 'ambiguous'
  responseStatus?: number | null
  message?: string | null
}): Promise<boolean> {
  const updated = await sql.query(
    `UPDATE wc_payout_risk_reset_attempts
        SET equity_confirmation_status = $3::text,
            equity_response_at = CASE
              WHEN $3::text IN ('transport_accepted', 'refused') THEN NOW()
              ELSE equity_response_at
            END,
            equity_response_status = $4::int,
            equity_response_message = $5::text,
            updated_at = NOW()
      WHERE payout_request_id = $1::text
        AND generation = $2::int
        AND contract_version = 2
        AND equity_reset_intent = 'debit_required'
        AND equity_confirmation_status = 'pending'
      RETURNING id`,
    [
      input.payoutId,
      input.generation,
      input.status,
      input.responseStatus ?? null,
      input.message ?? null,
    ],
  )
  return updated.rows.length === 1
}

async function fireFencedEquityReset(
  payoutId: string,
  generation: number,
  externalAccountId: string,
  frozenBalance: number,
  account: { accountSize: number; accountStyle?: string | null; billingStyle?: string | null; createdAt: string },

  restoreChangesOnRefusal: Partial<WcAccountRiskFields> | null,
  frozenIntent?: { expectedDebit: number; targetBalance: number },
): Promise<WcEquityResetOutcome> {
  const claimed = await claimEquityResetAttempt(payoutId).catch(err => {
    console.error(`[wc-equity-reset] claim write failed payout=${payoutId}:`, errorMessage(err))
    return false
  })
  if (!claimed) {
    console.warn(`[wc-equity-reset] attempt not claimed payout=${payoutId} — never re-firing`)
    return 'already_attempted'
  }

  const debitAmount = frozenIntent
    ? Number(frozenIntent.expectedDebit.toFixed(2))
    : Number((frozenBalance - account.accountSize).toFixed(2))
  const targetBalance = frozenIntent?.targetBalance ?? account.accountSize
  if (debitAmount < 0.01) {
    const committed = await setEquityStatus(payoutId, 'v2_sending', 'v2_submitted')
    if (committed.outcome !== 'updated') {
      console.error(`[wc-equity-reset] zero-debit marker write ${equityStatusWriteFailure(committed)} payout=${payoutId} transition=v2_sending->v2_submitted — row stays 'v2_sending'`)
      await pageResetTerminal({
        outcome: 'equity_marker_unrecorded',
        payoutId,
        externalAccountId,
        title: 'WealthCharts payout reset stuck: equity marker never recorded',
        body: 'A zero-debit equity phase finished but its durable marker write failed, so the payout row is '
          + "pinned in 'v2_sending'. Nothing retries it and no vendor write may be re-fired. "
          + 'Reconcile the payout marker by hand.',
        context: {
          phase: 'zero_debit_commit',
          writeFailure: equityStatusWriteFailure(committed),
          anchorBalance: frozenBalance,
        },
      })
      return 'applied_unrecorded'
    }
    console.log(`[wc-equity-reset] no profit above size at the anchor (${frozenBalance}) payout=${payoutId} — nothing to remove`)
    return 'submitted'
  }

  let res: Awaited<ReturnType<typeof wcEquityRunWithLeaseHeld>>
  try {
    res = await wcEquityRunWithLeaseHeld(externalAccountId, 'debit', debitAmount)
  } catch (err) {
    const message = errorMessage(err)
    await markEquityAttemptResponse({
      payoutId,
      generation,
      status: 'ambiguous',
      message,
    }).catch(persistError => console.error(
      `[wc-equity-reset] could not persist ambiguous equity response payout=${payoutId}:`,
      errorMessage(persistError),
    ))

    console.error(`[wc-equity-reset] ⚠️ OUTCOME UNKNOWN payout=${payoutId} account=${externalAccountId} debit=${debitAmount}: ${message} — reconcile by hand, NEVER re-fire`)
    await pageResetTerminal({
      outcome: 'equity_outcome_unknown',
      payoutId,
      externalAccountId,
      title: 'WealthCharts equity debit: OUTCOME UNKNOWN',
      body: 'The equity debit died in flight — it may or may not have applied at the vendor. The row stays '
        + "'v2_sending' and NOTHING will ever re-fire it. Read the live vendor balance (getWcAccount / the "
        + 'admin account-op console) and reconcile by hand. NEVER re-fire the debit.',
      context: { debit: debitAmount, anchorBalance: frozenBalance, error: message },
    })
    return 'unknown'
  }

  if (!res.success) {
    await markEquityAttemptResponse({
      payoutId,
      generation,
      status: 'refused',
      responseStatus: res.status,
      message: res.message,
    }).catch(persistError => console.error(
      `[wc-equity-reset] could not persist refused equity response payout=${payoutId}:`,
      errorMessage(persistError),
    ))

    const persisted = await setEquityStatus(
      payoutId, 'v2_sending', 'v2_failed',
      `WealthCharts equity-run refused (${res.status}): ${res.message}`.slice(0, 1000),
    )
    if (persisted.outcome !== 'updated') {
      console.error(`[wc-equity-reset] refusal marker write ${equityStatusWriteFailure(persisted)} payout=${payoutId} transition=v2_sending->v2_failed — row stays 'v2_sending'`)
      await pageResetTerminal({
        outcome: 'equity_refusal_marker_unrecorded',
        payoutId,
        externalAccountId,
        title: 'WealthCharts payout reset stuck: refusal marker never recorded',
        body: 'The vendor definitively refused the equity debit — the balance did NOT change — and the '
          + "durable 'failed' marker write failed, so the payout row is pinned in 'v2_sending'. Nothing "
          + 'retries it and no vendor write may be re-fired. Reconcile the payout marker by hand.',
        context: {
          phase: 'refusal_commit',
          writeFailure: equityStatusWriteFailure(persisted),
          debit: debitAmount,
          anchorBalance: frozenBalance,
          vendorStatus: res.status,
        },
      })
    }
    console.error(`[wc-equity-reset] vendor refused payout=${payoutId} account=${externalAccountId} debit=${debitAmount} (${res.status}): ${res.message}`)
    if (restoreChangesOnRefusal) {
      const restore = await modifyWcAccountWithLeaseHeld(externalAccountId, restoreChangesOnRefusal)
      if (!restore.success) {
        throw new Error(`equity debit refused AND floor restore failed (${restore.status}): ${restore.message}`)
      }
    } else {
      console.error(`[wc-equity-reset] trailing refusal payout=${payoutId} — no peak restore exists; room stays widened until a human repairs (wc_equity_reset_stuck)`)
      await pageResetTerminal({
        outcome: 'equity_trailing_refusal_unrestored',
        payoutId,
        externalAccountId,
        title: 'WealthCharts equity debit refused on a TRAILING account — floor left wrong',
        body: 'The vendor refused the debit and this account has no peak restore to re-assert (a trailing '
          + 'floor is the vendor-side high-water mark). The drawdown room stays widened until a human '
          + 'repairs the peak at the vendor. No automated path may re-fire it.',
        context: { debit: debitAmount, anchorBalance: frozenBalance, vendorStatus: res.status },
      })
    }
    return 'failed'
  }

  const responseRecorded = await markEquityAttemptResponse({
    payoutId,
    generation,
    status: 'transport_accepted',
    responseStatus: res.status,
    message: res.message,
  }).catch(persistError => {
    console.error(
      `[wc-equity-reset] accepted response ledger write failed payout=${payoutId}:`,
      errorMessage(persistError),
    )
    return false
  })
  if (!responseRecorded) {

    await pageResetTerminal({
      outcome: 'equity_response_unrecorded',
      payoutId,
      externalAccountId,
      title: 'WealthCharts equity debit applied but its ledger response was lost',
      body: 'The vendor accepted the debit and the immutable attempt-response write failed, so the equity '
        + 'phase can never complete or be auto-replayed. Confirm the vendor balance and close the payout '
        + 'marker by hand.',
      context: { debit: debitAmount, anchorBalance: frozenBalance },
    })
    return 'applied_unrecorded'
  }

  const committed = await setEquityStatus(payoutId, 'v2_sending', 'v2_submitted')
  if (committed.outcome !== 'updated') {

    console.error(`[wc-equity-reset] ⚠️ APPLIED but marker write ${equityStatusWriteFailure(committed)} payout=${payoutId} transition=v2_sending->v2_submitted — reconcile by hand`)
    await pageResetTerminal({
      outcome: 'equity_applied_unrecorded',
      payoutId,
      externalAccountId,
      title: 'WealthCharts equity debit APPLIED but the payout marker write failed',
      body: 'The debit is real at the vendor and the payout row never left v2_sending. The attempt marker '
        + 'keeps every future fire out, so this can only be closed by a human reading the vendor balance.',
      context: {
        debit: debitAmount,
        anchorBalance: frozenBalance,
        writeFailure: equityStatusWriteFailure(committed),
      },
    })
    return 'applied_unrecorded'
  }
  console.log(`[wc-equity-reset] debited ${debitAmount} payout=${payoutId} account=${externalAccountId} (anchor ${frozenBalance} → ~${targetBalance})`)
  return 'submitted'
}

export function wcPaidRiskResetChanges(
  account: { accountSize: number; accountStyle?: string | null; billingStyle?: string | null; createdAt: string },
  anchorBalance: number,
): Partial<WcAccountRiskFields> {
  const style: AccountStyle = account.accountStyle === 'street' ? 'street' : 'track'
  const risk = wcAccountRiskFields(account.accountSize, style, 'funded', {
    billingStyle: account.billingStyle,
    createdAt: account.createdAt,
  })
  const changes: Partial<WcAccountRiskFields> = {
    eodTrailingStatus: risk.eodTrailingStatus,
    autoLiquidateValue: risk.autoLiquidateValue,
    targetBalance: risk.targetBalance,
  }
  if (risk.eodTrailingStatus === 'enabled') {

    changes.endOfDayTrailingValue = Number((anchorBalance - risk.autoLiquidateValue).toFixed(2))
  }
  return changes
}

export function decideWcEquityReset(input: {
  equityStatus: string | null
  eodEnabled: boolean
  flagEnabled: boolean
}): { fire: boolean; floorAnchorsToSize: boolean; outcome: WcEquityResetOutcome } {

  const s = input.equityStatus?.startsWith('v2_')
    ? input.equityStatus.slice(3)
    : input.equityStatus
  if (s == null || s === 'skipped_trailing' || s === 'skipped_inactive' || s === 'reversed_trailing') {

    return { fire: false, floorAnchorsToSize: false, outcome: s == null ? 'not_marked' : (s as WcEquityResetOutcome) }
  }
  if (s === 'sending' || s === 'submitted') {

    return { fire: false, floorAnchorsToSize: true, outcome: 'already_attempted' }
  }
  if (s === 'failed') {
    return { fire: false, floorAnchorsToSize: false, outcome: 'already_attempted' }
  }
  if (s === 'pending') {
    if (!input.flagEnabled) return { fire: false, floorAnchorsToSize: false, outcome: 'gated_off' }

    if (!input.eodEnabled) {
      return { fire: false, floorAnchorsToSize: false, outcome: 'skipped_trailing' }
    }
    return { fire: true, floorAnchorsToSize: true, outcome: 'submitted' }
  }

  return { fire: false, floorAnchorsToSize: true, outcome: 'already_attempted' }
}

async function setEquityStatus(
  payoutId: string,
  from: string,
  to: string,
  error?: string,
): Promise<EquityStatusWriteResult> {
  try {

    const res = await sql.query(
      `UPDATE payout_requests
          SET wc_equity_reset_status = $3::text,
              wc_equity_reset_at = CASE WHEN $3::text = 'v2_submitted' THEN NOW() ELSE wc_equity_reset_at END,
              wc_equity_reset_last_error = $4::text,
              updated_at = NOW()
        WHERE id = $1::text
          AND wc_equity_reset_status = $2::text
        RETURNING id`,
      [payoutId, from, to, error ?? null],
    )
    return res.rows.length > 0 ? { outcome: 'updated' } : { outcome: 'lost_cas' }
  } catch (error) {
    return { outcome: 'db_error', error: errorMessage(error) }
  }
}

function equityStatusWriteFailure(
  result: Exclude<EquityStatusWriteResult, { outcome: 'updated' }>,
): string {
  return result.outcome === 'db_error'
    ? `failed db_error=${result.error}`
    : 'lost CAS'
}

async function claimEquityResetAttempt(payoutId: string): Promise<boolean> {
  const res = await sql.query(
    `UPDATE payout_requests
        SET wc_equity_reset_status = 'v2_sending',
            wc_equity_reset_attempt_at = NOW(),
            updated_at = NOW()
      WHERE id = $1
        AND wc_equity_reset_status = 'v2_pending'
        AND wc_equity_reset_attempt_at IS NULL`,
    [payoutId],
  )
  return (res.rowCount ?? res.rows.length) > 0
}

export async function initializeWealthchartsRequestRiskReset(payoutId: string): Promise<boolean> {
  if (!payoutId) return false
  await assertWcPayoutRiskResetV2SchemaReady()
  const res = await sql.query(
    `UPDATE payout_requests AS pr
        SET wc_risk_reset_status = 'v2_pending',
            wc_risk_reset_contract_version = 2,
            wc_equity_reset_status = CASE
              WHEN a.account_type = 'funded' AND pr.wc_equity_reset_status IS NULL THEN 'v2_pending'
              ELSE pr.wc_equity_reset_status
            END,
            updated_at = NOW()
       FROM accounts AS a,
            wc_payout_risk_reset_v2_control AS control
      WHERE pr.id = $1
        AND control.singleton = TRUE
        AND pr.created_at >= control.admission_armed_at
        AND a.id = pr.account_id
        AND LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
        AND a.external_account_id IS NOT NULL
        AND pr.wc_risk_reset_status IS NULL
        AND pr.wc_risk_reset_contract_version IS NULL
      RETURNING pr.id`,
    [payoutId],
  )
  return (res.rowCount ?? res.rows.length) > 0
}

export async function ensureWealthchartsPaidRiskReset(
  payoutId: string,
): Promise<WealthchartsPaidRiskResetResult> {
  if (!payoutId) return { payoutId, outcome: 'skipped' }
  if (!(await wcPayoutRiskResetV2Enabled())) return { payoutId, outcome: 'skipped' }
  await assertWcPayoutRiskResetV2SchemaReady()
  await armWcPayoutRiskResetV2Execution()
  const preExecutionReason = await quarantinePreExecutionV2Payout(payoutId)
  if (preExecutionReason) {
    return { payoutId, outcome: 'needs_review', error: preExecutionReason }
  }

  const claimed = await sql.query<ResetClaim>(
    `WITH candidate AS (
       SELECT pr.id AS payout_id,
              pr.account_id,
              a.external_account_id,
              pr.wc_equity_reset_status AS equity_status,
              COALESCE(pr.wc_risk_reset_generation, 0) + 1 AS reset_generation,
              COALESCE(
                pr.wc_risk_reset_balance,
                (
                  SELECT s.balance
                    FROM wc_account_snapshots AS s
                   WHERE s.external_account_id = a.external_account_id
                     AND s.balance IS NOT NULL
                     AND s.raw_payload IS NOT NULL
                     AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'

                     AND s.observed_at <= pr.created_at
                   ORDER BY s.observed_at DESC, s.id DESC
                   LIMIT 1
                )
              ) AS reset_balance
         FROM payout_requests AS pr
         JOIN accounts AS a ON a.id = pr.account_id
         JOIN wc_payout_risk_reset_v2_control AS control
           ON control.singleton = TRUE
          AND control.execution_armed_at IS NOT NULL
        WHERE pr.id = $1
          AND LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
          AND a.external_account_id IS NOT NULL
          AND pr.wc_risk_reset_contract_version = 2
          AND pr.created_at >= control.execution_armed_at
          AND pr.created_at >= NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
          AND pr.created_at <= NOW() + INTERVAL '1 second'
          AND (
            pr.wc_risk_reset_status = 'v2_pending'
            OR (
              pr.wc_risk_reset_status = 'v2_retryable'
              AND NOT EXISTS (
                SELECT 1
                  FROM wc_payout_risk_reset_attempts AS prior_attempt
                 WHERE prior_attempt.payout_request_id = pr.id
                   AND prior_attempt.generation = pr.wc_risk_reset_generation
                   AND prior_attempt.contract_version = 2
                   AND prior_attempt.call_started_at IS NOT NULL
              )
            )
          )
        FOR UPDATE OF pr SKIP LOCKED
     )
     UPDATE payout_requests AS pr
        SET wc_risk_reset_status = 'v2_sending',
            wc_risk_reset_generation = candidate.reset_generation,
            wc_risk_reset_attempts = COALESCE(pr.wc_risk_reset_attempts, 0) + 1,
            wc_risk_reset_claimed_at = NOW(),
            wc_risk_reset_submitted_at = NULL,
            wc_risk_reset_balance = candidate.reset_balance,
            wc_risk_reset_last_error = NULL,
            updated_at = NOW()
       FROM candidate
      WHERE pr.id = candidate.payout_id

        AND candidate.reset_balance IS NOT NULL
      RETURNING pr.id AS payout_id,
                candidate.account_id,
                candidate.external_account_id,
                candidate.equity_status,
                candidate.reset_generation,
                candidate.reset_balance,
                pr.wc_risk_reset_claimed_at AS reset_claimed_at`,
    [payoutId],
  )

  const claim = claimed.rows[0]
  if (!claim) return { payoutId, outcome: 'skipped' }

  const generation = claim.reset_generation == null ? Number.NaN : Number(claim.reset_generation)
  const balance = claim.reset_balance == null ? Number.NaN : Number(claim.reset_balance)
  const claimedAt = claim.reset_claimed_at instanceof Date
    ? claim.reset_claimed_at.toISOString()
    : String(claim.reset_claimed_at ?? '')
  let riskCallStarted = false
  let riskTransportAccepted = false
  let riskAggregateAccepted = false

  try {
    if (!Number.isFinite(generation) || generation <= 0) {
      throw new Error('Invalid WC risk-reset generation')
    }
    if (!Number.isFinite(balance)) {
      throw new Error('No finite WC balance was available at payout time')
    }
    if (!Number.isFinite(Date.parse(claimedAt))) {
      throw new Error('Invalid WC risk-reset claim timestamp')
    }

    const account = await getAccountById(claim.account_id)
    if (!account
      || String(account.provider ?? '').toLowerCase() !== 'wealthcharts'
      || !account.externalAccountId
      || account.externalAccountId !== claim.external_account_id) {
      throw new Error('WealthCharts account mapping changed or is unavailable')
    }
    if (account.accountType !== 'funded') {
      throw new Error(`Paid payout on non-funded WC account (${account.accountType}) — refusing risk reset`)
    }

    const frozenAnchorChanges = wcPaidRiskResetChanges(account, balance)
    const eodEnabled = frozenAnchorChanges.eodTrailingStatus === 'enabled'
    let balanceResetFlag = false
    try {
      const { loadBotConfig } = await import('@/lib/claude-config')
      balanceResetFlag = loadBotConfig().botPolicy.wc_request_balance_reset_enabled === true
    } catch { balanceResetFlag = false }
    let equity = decideWcEquityReset({
      equityStatus: claim.equity_status,
      eodEnabled,
      flagEnabled: balanceResetFlag,
    })
    if (claim.equity_status === 'v2_sending') {
      console.error(`[wc-equity-reset] ⚠️ payout=${payoutId} carries an UNCONFIRMED prior equity attempt — floor stays anchored to size; reconcile the balance by hand`)
      await pageResetTerminal({
        outcome: 'equity_prior_unconfirmed',
        payoutId,
        accountId: claim.account_id,
        externalAccountId: claim.external_account_id,
        title: 'WealthCharts reset proceeding over an UNCONFIRMED prior equity attempt',
        body: 'A previous equity debit on this payout never confirmed, so the floor is being anchored to '
          + 'account size on the assumption the balance was reset. If that debit never landed, the floor now '
          + 'sits below a balance it does not match. Reconcile the vendor balance by hand — never re-fire.',
        context: { anchorBalance: balance, generation },
      })
    }

    if (equity.outcome === 'skipped_trailing' && claim.equity_status === 'v2_pending') {
      const marked = await setEquityStatus(payoutId, 'v2_pending', 'v2_skipped_trailing')
      if (marked.outcome !== 'updated') {
        console.error(`[wc-risk-reset] skipped_trailing marker write ${equityStatusWriteFailure(marked)} payout=${payoutId} transition=v2_pending->v2_skipped_trailing`)
      }
    }
    if (equity.outcome === 'gated_off' && claim.equity_status === 'v2_pending') {
      const marked = await setEquityStatus(payoutId, 'v2_pending', 'v2_gated_off')
      if (marked.outcome !== 'updated') {
        console.error(`[wc-risk-reset] gated_off marker write ${equityStatusWriteFailure(marked)} payout=${payoutId} transition=v2_pending->v2_gated_off`)
      }
    }

    if (equity.fire && String((account as any).status ?? '') !== 'active') {
      const marked = await setEquityStatus(payoutId, 'v2_pending', 'v2_skipped_inactive')
      if (marked.outcome !== 'updated') {
        console.error(`[wc-risk-reset] skipped_inactive marker write ${equityStatusWriteFailure(marked)} payout=${payoutId} transition=v2_pending->v2_skipped_inactive`)
      }
      equity = { fire: false, floorAnchorsToSize: false, outcome: 'skipped_inactive' }
    }
    let equityOutcome: WcEquityResetOutcome = equity.outcome

    const changes = equity.floorAnchorsToSize
      ? wcPaidRiskResetChanges(account, account.accountSize)
      : frozenAnchorChanges
    const expectedFloor = changes.endOfDayTrailingValue == null
      ? null
      : Number(changes.endOfDayTrailingValue)
    const confirmationRequirement = eodEnabled ? 'required' : 'not_applicable'
    if (confirmationRequirement === 'required' && expectedFloor == null) {
      throw new Error('EOD WealthCharts reset is missing its required absolute floor')
    }
    const frozenDebit = Number((balance - account.accountSize).toFixed(2))
    const equityResetIntent: WcEquityResetIntent = equity.fire
      ? frozenDebit >= 0.01
        ? 'debit_required'
        : Math.abs(frozenDebit) <= 0.005
          ? 'not_required_at_size'
          : 'unresolved_prior'
      : equity.outcome === 'gated_off'
        ? 'gated'
        : equity.outcome === 'skipped_trailing'
          ? 'skipped_trailing'
          : equity.outcome === 'skipped_inactive'
            ? 'skipped_inactive'
            : equity.outcome === 'not_marked'
              ? 'not_required_unmarked'
              : 'unresolved_prior'
    const equityExpectedDebit = equityResetIntent === 'debit_required'
      ? frozenDebit
      : null
    const equityConfirmationStatus: WcEquityConfirmationStatus =
      equityResetIntent === 'debit_required'
        ? 'pending'
        : (
            equityResetIntent === 'unresolved_prior'
            || equityResetIntent === 'not_required_unmarked'
            || equityResetIntent === 'gated'
            || equityResetIntent === 'skipped_inactive'
          )
          ? 'unresolved'
          : 'not_required'
    const intentInserted = await insertRiskResetAttempt({
      payoutId,
      generation,
      accountId: claim.account_id,
      externalAccountId: claim.external_account_id,
      anchorBalance: balance,
      expectedFloor,
      confirmationRequirement,
      equityResetIntent,
      equityExpectedDebit,
      equityConfirmationStatus,
      claimedAt,
      changes,
    })
    if (!intentInserted) {
      throw new Error('Could not persist the WealthCharts risk-reset intent before the vendor boundary')
    }

    return await withWealthchartsAccountMutationLease(
      claim.external_account_id,
      async (): Promise<WealthchartsPaidRiskResetResult> => {
        if (equityConfirmationStatus === 'unresolved') {
          const message =
            `equity reset intent is unresolved at the frozen payout boundary: ${equityResetIntent}`
          await markPreCallNeedsReview(payoutId, generation, message)
          return {
            payoutId,
            outcome: 'needs_review',
            generation,
            balance,
            equity: equity.outcome,
            error: message,
          }
        }
        const boundarySafetyReason = await requestBoundarySafetyReason(
          payoutId,
          generation,
          'pre_risk',
        )
        if (boundarySafetyReason) {
          await markPreCallNeedsReview(payoutId, generation, boundarySafetyReason)
          return {
            payoutId,
            outcome: 'needs_review',
            generation,
            balance,
            equity: equity.outcome,
            error: boundarySafetyReason,
          }
        }
        const liveBoundarySafetyReason = await liveProviderBoundarySafetyReason(
          claim.external_account_id,
          balance,
        )
        if (liveBoundarySafetyReason) {
          await markPreCallNeedsReview(payoutId, generation, liveBoundarySafetyReason)
          return {
            payoutId,
            outcome: 'needs_review',
            generation,
            balance,
            equity: equity.outcome,
            error: liveBoundarySafetyReason,
          }
        }
        const postReadBoundarySafetyReason = await requestBoundarySafetyReason(
          payoutId,
          generation,
          'pre_risk',
        )
        if (postReadBoundarySafetyReason) {
          await markPreCallNeedsReview(
            payoutId,
            generation,
            postReadBoundarySafetyReason,
          )
          return {
            payoutId,
            outcome: 'needs_review',
            generation,
            balance,
            equity: equity.outcome,
            error: postReadBoundarySafetyReason,
          }
        }
        const callStartedPersisted = await markRiskResetCallStarted(payoutId, generation)
        if (!callStartedPersisted) {
          throw new Error('Could not stamp the WealthCharts risk-reset call boundary')
        }

        riskCallStarted = true
        let res: Awaited<ReturnType<typeof modifyWcAccountWithLeaseHeld>>
        try {
          res = await modifyWcAccountWithLeaseHeld(claim.external_account_id, changes)
        } catch (error) {
          const message = errorMessage(error)
          await markRiskResetAttemptResponse({
            payoutId,
            generation,
            state: 'v2_ambiguous',
            confirmationStatus: 'v2_pending',
            message,
          }).catch(persistError => console.error(
            `[wc-risk-reset] could not persist ambiguous attempt payout=${payoutId}:`,
            errorMessage(persistError),
          ))
          await markClaimNeedsReview(payoutId, generation, message).catch(persistError =>
            console.error(`[wc-risk-reset] could not quarantine ambiguous claim payout=${payoutId}:`, errorMessage(persistError)))
          console.error(`[wc-risk-reset] ⚠️ OUTCOME AMBIGUOUS payout=${payoutId} account=${claim.external_account_id}: ${message} — NEVER auto-retry`)
          await pageResetTerminal({
            outcome: 'risk_write_ambiguous',
            payoutId,
            accountId: claim.account_id,
            externalAccountId: claim.external_account_id,
            title: 'WealthCharts floor write: OUTCOME AMBIGUOUS',
            body: 'The floor write died in flight — the vendor may or may not hold the new floor. The payout '
              + 'is quarantined for review and nothing will auto-retry. Until a human confirms the live '
              + 'floor, this account may be sitting at or below its liquidation line and unable to trade.',
            context: { anchorBalance: balance, generation, error: message },
          })
          return { payoutId, outcome: 'needs_review', generation, balance, equity: equity.outcome, error: message }
        }
        if (!res.success) {
          const message = `WealthCharts risk write returned ${res.status}: ${res.message}`
          await markRiskResetAttemptResponse({
            payoutId,
            generation,
            state: 'v2_refused',
            confirmationStatus: 'v2_pending',
            status: res.status,
            message,
          }).catch(persistError => console.error(
            `[wc-risk-reset] could not persist vendor response payout=${payoutId}:`,
            errorMessage(persistError),
          ))
          await markClaimNeedsReview(payoutId, generation, message).catch(persistError =>
            console.error(`[wc-risk-reset] could not quarantine refused claim payout=${payoutId}:`, errorMessage(persistError)))
          console.error(`[wc-risk-reset] vendor refused the floor write payout=${payoutId} account=${claim.external_account_id}: ${message}`)
          await pageResetTerminal({
            outcome: 'risk_write_refused',
            payoutId,
            accountId: claim.account_id,
            externalAccountId: claim.external_account_id,
            title: 'WealthCharts refused the payout floor write',
            body: 'The post-payout floor never applied and the equity phase never ran. The payout is '
              + 'quarantined for review; nothing retries it, and every later reset on this account stays '
              + 'pinned behind it until a human clears this one.',
            context: { anchorBalance: balance, generation, vendorStatus: res.status, error: message },
          })
          return { payoutId, outcome: 'needs_review', generation, balance, equity: equity.outcome, error: message }
        }
        riskTransportAccepted = true

        const notApplicable = confirmationRequirement === 'not_applicable'
        const attemptAccepted = await markRiskResetAttemptResponse({
          payoutId,
          generation,
          state: notApplicable ? 'v2_not_applicable' : 'v2_awaiting',
          confirmationStatus: notApplicable ? 'v2_not_applicable' : 'v2_pending',
          status: res.status,
          message: res.message ?? null,
        })
        if (!attemptAccepted) {
          const message = 'WealthCharts accepted the risk write but its durable attempt response was not recorded'
          console.error(`[wc-risk-reset] ${message} payout=${payoutId}`)
          await markClaimNeedsReview(payoutId, generation, message).catch(() => false)
          await pageResetTerminal({
            outcome: 'risk_attempt_unrecorded',
            payoutId,
            accountId: claim.account_id,
            externalAccountId: claim.external_account_id,
            title: 'WealthCharts floor write accepted but its attempt response was lost',
            body: 'The vendor took the floor write and our immutable attempt ledger did not record it, so the '
              + 'confirmation rail can never close this payout. It is quarantined for review; reconcile by hand.',
            context: { anchorBalance: balance, generation },
          })
          return { payoutId, outcome: 'needs_review', generation, balance, equity: equity.outcome, error: message }
        }
        const aggregateStatus = notApplicable ? 'v2_not_applicable' : 'v2_awaiting_confirm'
        riskAggregateAccepted = await markRiskClaimAccepted({
          payoutId,
          generation,
          status: aggregateStatus,
        })
        if (!riskAggregateAccepted) {
          const message = 'WealthCharts accepted the risk write but the payout aggregate lost its generation fence'
          console.error(`[wc-risk-reset] ${message} payout=${payoutId}`)
          await markClaimNeedsReview(payoutId, generation, message).catch(() => false)
          await pageResetTerminal({
            outcome: 'risk_aggregate_lost_fence',
            payoutId,
            accountId: claim.account_id,
            externalAccountId: claim.external_account_id,
            title: 'WealthCharts floor write applied but the payout aggregate lost its fence',
            body: 'The vendor holds the new floor and the payout row could not be advanced, so the equity '
              + 'phase never ran and the confirmation rail cannot close it. Quarantined for review.',
            context: { anchorBalance: balance, generation },
          })
          return { payoutId, outcome: 'needs_review', generation, balance, equity: equity.outcome, error: message }
        }

        if (equity.outcome === 'gated_off') {
          console.warn(`[wc-risk-reset] equity reset gated off (wc_request_balance_reset_enabled=false) payout=${payoutId}`)
        } else if (
          equity.fire
          && (
            equityResetIntent === 'debit_required'
            || equityResetIntent === 'not_required_at_size'
          )
        ) {
          if (equityResetIntent === 'debit_required') {

            const equityBoundaryReason =
              await requestBoundarySafetyReason(
                payoutId,
                generation,
                'pre_equity',
              )
              ?? await liveProviderBoundarySafetyReason(
                claim.external_account_id,
                balance,
              )
            if (equityBoundaryReason) {
              await markClaimNeedsReview(
                payoutId,
                generation,
                `equity debit boundary is no longer safe: ${equityBoundaryReason}`,
              )
              return {
                payoutId,
                outcome: 'needs_review',
                generation,
                balance,
                equity: 'not_marked',
                error: equityBoundaryReason,
              }
            }
          }
          equityOutcome = await fireFencedEquityReset(
            payoutId,
            generation,
            claim.external_account_id,
            balance,
            account,
            wcPaidRiskResetChanges(account, balance),
            {
              expectedDebit: Math.max(0, frozenDebit),
              targetBalance: account.accountSize,
            },
          )
        }

        if (
          equityOutcome === 'failed'
          || equityOutcome === 'unknown'
          || equityOutcome === 'applied_unrecorded'
          || equityOutcome === 'already_attempted'
        ) {
          const message = `equity phase ${equityOutcome}; provider evidence/manual review required`
          await markClaimNeedsReview(payoutId, generation, message).catch(() => false)
          return { payoutId, outcome: 'needs_review', generation, balance, equity: equityOutcome, error: message }
        }

        const outcome = notApplicable ? 'not_applicable' : 'awaiting_confirm'
        console.log(`[wc-risk-reset] ${aggregateStatus} payout=${payoutId} account=${claim.external_account_id} balance=${balance} equity=${equityOutcome}`)
        return { payoutId, outcome, generation, balance, equity: equityOutcome }
      },
    )
  } catch (error) {
    const message = errorMessage(error)
    if (riskCallStarted) {

      if (!riskTransportAccepted) {
        await markRiskResetAttemptResponse({
          payoutId,
          generation,
          state: 'v2_ambiguous',
          confirmationStatus: 'v2_pending',
          message,
        }).catch(() => false)
      }
      await markClaimNeedsReview(payoutId, generation, message).catch(() => false)
      console.error(`[wc-risk-reset] post-boundary failure payout=${payoutId}: ${message} — NEVER auto-retry`)
      await pageResetTerminal({
        outcome: 'post_boundary_failure',
        payoutId,
        accountId: claim.account_id,
        externalAccountId: claim.external_account_id,
        title: 'WealthCharts payout reset failed AFTER the vendor boundary',
        body: 'The reset failed at or after the vendor call, so the outcome is ambiguous by construction and '
          + 'nothing may auto-retry it. The floor and the balance must both be read from the vendor and '
          + 'reconciled by hand before this account is trusted to trade.',
        context: {
          anchorBalance: Number.isFinite(balance) ? balance : 'indeterminate',
          generation: Number.isFinite(generation) ? generation : 'indeterminate',
          transportAccepted: riskTransportAccepted ? 'yes' : 'unknown',
          error: message,
        },
      })
      return { payoutId, outcome: 'needs_review', generation, balance, error: message }
    }
    let failurePersisted = true
    try {
      failurePersisted = await markPreCallRetryable(payoutId, generation, message)
    } catch (persistError) {
      console.error(`[wc-risk-reset] could not persist failure payout=${payoutId}:`, errorMessage(persistError))
    }
    if (!failurePersisted) {
      console.warn(`[wc-risk-reset] failed worker lost generation fence payout=${payoutId}`)
      return { payoutId, outcome: 'superseded', generation, balance, error: message }
    }
    console.error(`[wc-risk-reset] failed payout=${payoutId}: ${message}`)
    return { payoutId, outcome: 'failed', generation, balance, error: message }
  }
}

interface AcceptedEquityRecoveryCandidate {
  payout_id: string
  generation: number | string
  account_id: string
  external_account_id: string
  anchor_balance: number | string
  equity_reset_intent: WcEquityResetIntent
  equity_expected_debit: number | string | null
  request_payload: Record<string, unknown> | string | null
}

async function recoverAcceptedV2EquityPhases(limit: number): Promise<number> {

  await sql.query(
    `UPDATE payout_requests AS payout
        SET wc_risk_reset_status = 'v2_needs_review',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error =
              'accepted risk write exceeded the five-minute equity recovery window; automatic debit is forbidden',
            updated_at = NOW()
       FROM wc_payout_risk_reset_attempts AS attempt,
            wc_payout_risk_reset_v2_control AS control
      WHERE payout.id = attempt.payout_request_id
        AND control.singleton = TRUE
        AND control.execution_armed_at IS NOT NULL
        AND payout.created_at >= control.execution_armed_at
        AND payout.created_at < NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
        AND payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_generation = attempt.generation
        AND payout.wc_risk_reset_status IN (
          'v2_sending', 'v2_awaiting_confirm', 'v2_confirmed'
        )
        AND payout.wc_equity_reset_status = 'v2_pending'
        AND payout.wc_equity_reset_attempt_at IS NULL
        AND attempt.contract_version = 2
        AND attempt.state IN ('v2_awaiting', 'v2_confirmed')
        AND attempt.response_status BETWEEN 200 AND 299
        AND attempt.response_at IS NOT NULL
        AND attempt.equity_reset_intent = 'debit_required'
        AND attempt.equity_confirmation_status = 'pending'`,
  )

  await sql.query(
    `UPDATE payout_requests AS payout
        SET wc_risk_reset_status = CASE
              WHEN attempt.state = 'v2_not_applicable' THEN 'v2_not_applicable'
              WHEN attempt.state = 'v2_confirmed' THEN 'v2_confirmed'
              ELSE 'v2_awaiting_confirm'
            END,
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_submitted_at = COALESCE(
              payout.wc_risk_reset_submitted_at,
              attempt.response_at
            ),
            wc_risk_reset_last_error = NULL,
            updated_at = NOW()
       FROM wc_payout_risk_reset_attempts AS attempt,
            wc_payout_risk_reset_v2_control AS control
      WHERE payout.id = attempt.payout_request_id
        AND control.singleton = TRUE
        AND control.execution_armed_at IS NOT NULL
        AND payout.created_at >= control.execution_armed_at
        AND payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_generation = attempt.generation
        AND payout.wc_risk_reset_status = 'v2_sending'
        AND payout.wc_equity_reset_status = 'v2_pending'
        AND payout.wc_equity_reset_attempt_at IS NULL
        AND attempt.contract_version = 2
        AND attempt.state IN ('v2_awaiting', 'v2_confirmed', 'v2_not_applicable')
        AND attempt.response_status BETWEEN 200 AND 299
        AND attempt.response_at IS NOT NULL
        AND (
          attempt.equity_reset_intent <> 'debit_required'
          OR payout.created_at >= NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
        )`,
  )

  const candidates = await sql.query<AcceptedEquityRecoveryCandidate>(
    `SELECT payout.id AS payout_id,
            attempt.generation,
            payout.account_id,
            attempt.external_account_id,
            attempt.anchor_balance,
            attempt.equity_reset_intent,
            attempt.equity_expected_debit,
            attempt.request_payload
       FROM payout_requests AS payout
       JOIN wc_payout_risk_reset_attempts AS attempt
         ON attempt.payout_request_id = payout.id
        AND attempt.generation = payout.wc_risk_reset_generation
        AND attempt.contract_version = 2
       JOIN wc_payout_risk_reset_v2_control AS control
         ON control.singleton = TRUE
        AND control.execution_armed_at IS NOT NULL
        AND payout.created_at >= control.execution_armed_at
      WHERE payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_status IN (
          'v2_awaiting_confirm', 'v2_confirmed', 'v2_not_applicable'
        )
        AND payout.wc_equity_reset_status = 'v2_pending'
        AND payout.wc_equity_reset_attempt_at IS NULL
        AND attempt.state IN ('v2_awaiting', 'v2_confirmed', 'v2_not_applicable')
        AND attempt.response_status BETWEEN 200 AND 299
        AND attempt.response_at IS NOT NULL
        AND (
          attempt.equity_reset_intent <> 'debit_required'
          OR payout.created_at >= NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
        )
        AND attempt.equity_reset_intent IN (
          'debit_required', 'not_required_at_size', 'gated',
          'skipped_trailing', 'skipped_inactive'
        )
        AND (
          (attempt.equity_reset_intent = 'debit_required'
           AND attempt.equity_confirmation_status = 'pending')
          OR
          (attempt.equity_reset_intent <> 'debit_required'
           AND attempt.equity_confirmation_status IN ('not_required', 'unresolved'))
        )
      ORDER BY payout.created_at ASC, payout.id ASC
      LIMIT $1::int`,
    [limit],
  )

  let resumed = 0
  for (const candidate of candidates.rows) {
    const payoutId = String(candidate.payout_id)
    const generation = Number(candidate.generation)
    const anchorBalance = Number(candidate.anchor_balance)
    if (!Number.isFinite(generation) || !Number.isFinite(anchorBalance)) continue
    try {
      const didResume = await withWealthchartsAccountMutationLease(
        String(candidate.external_account_id),
        async () => {
          const intent = String(candidate.equity_reset_intent) as WcEquityResetIntent
          if (intent !== 'debit_required' && intent !== 'not_required_at_size') {
            const terminal = intent === 'gated'
              ? 'v2_gated_off'
              : `v2_${intent}`
            const marked = await setEquityStatus(payoutId, 'v2_pending', terminal)
            if (intent === 'gated' || intent === 'skipped_inactive') {
              await markClaimNeedsReview(
                payoutId,
                generation,
                `equity-only recovery retained unresolved intent: ${intent}`,
              )
            }
            return marked.outcome === 'updated'
          }

          const account = await getAccountById(String(candidate.account_id))
          if (!account
              || String(account.provider ?? '').toLowerCase() !== 'wealthcharts'
              || account.externalAccountId !== candidate.external_account_id
              || account.accountType !== 'funded') {
            await markClaimNeedsReview(
              payoutId,
              generation,
              'equity-only recovery refused changed or invalid account mapping',
            )
            return false
          }
          const frozenExpectedDebit = intent === 'debit_required'
            ? candidate.equity_expected_debit == null
              ? Number.NaN
              : Number(candidate.equity_expected_debit)
            : 0
          const frozenTargetBalance = Number((anchorBalance - frozenExpectedDebit).toFixed(2))
          if (!Number.isFinite(frozenExpectedDebit)
              || (intent === 'debit_required' && frozenExpectedDebit < 0.01)
              || Math.abs(Number(account.accountSize) - frozenTargetBalance) > 0.005) {
            await markClaimNeedsReview(
              payoutId,
              generation,
              'equity-only recovery refused account-size drift from frozen intent',
            )
            return false
          }
          let frozenRiskPayload: Record<string, unknown>
          try {
            const parsed = typeof candidate.request_payload === 'string'
              ? JSON.parse(candidate.request_payload) as unknown
              : candidate.request_payload
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error('frozen risk payload is not an object')
            }
            frozenRiskPayload = parsed as Record<string, unknown>
          } catch {
            await markClaimNeedsReview(
              payoutId,
              generation,
              'equity-only recovery refused malformed frozen risk payload',
            )
            return false
          }
          const frozenDelta = Number(frozenRiskPayload.autoLiquidateValue)
          const frozenLockTarget = Number(frozenRiskPayload.targetBalance)
          if (String(frozenRiskPayload.eodTrailingStatus) !== 'enabled'
              || !Number.isFinite(frozenDelta)
              || frozenDelta <= 0
              || !Number.isFinite(frozenLockTarget)) {
            await markClaimNeedsReview(
              payoutId,
              generation,
              'equity-only recovery refused malformed frozen risk payload',
            )
            return false
          }
          const frozenRestoreChanges: Partial<WcAccountRiskFields> = {
            eodTrailingStatus: 'enabled',
            autoLiquidateValue: frozenDelta,
            targetBalance: frozenLockTarget,
            endOfDayTrailingValue: Number((anchorBalance - frozenDelta).toFixed(2)),
          }
          if (String((account as any).status ?? '') !== 'active') {
            const marked = await setEquityStatus(payoutId, 'v2_pending', 'v2_skipped_inactive')
            await markClaimNeedsReview(
              payoutId,
              generation,
              'equity-only recovery deferred because the account is inactive',
            )
            return marked.outcome === 'updated'
          }
          if (intent === 'debit_required') {
            const recoveryBoundaryReason =
              await requestBoundarySafetyReason(
                payoutId,
                generation,
                'pre_equity',
              )
              ?? await liveProviderBoundarySafetyReason(
                String(candidate.external_account_id),
                anchorBalance,
              )
            if (recoveryBoundaryReason) {
              await markClaimNeedsReview(
                payoutId,
                generation,
                `equity-only recovery boundary is no longer safe: ${recoveryBoundaryReason}`,
              )
              return false
            }
          }
          const outcome = await fireFencedEquityReset(
            payoutId,
            generation,
            String(candidate.external_account_id),
            anchorBalance,
            account,
            frozenRestoreChanges,
            {
              expectedDebit: frozenExpectedDebit,
              targetBalance: frozenTargetBalance,
            },
          )
          if (outcome === 'already_attempted') {

            return false
          }
          if (outcome !== 'submitted') {
            await markClaimNeedsReview(
              payoutId,
              generation,
              `equity-only recovery outcome requires review: ${outcome}`,
            )
          }
          return outcome === 'submitted'
        },
      )
      if (didResume) resumed++
    } catch (error) {
      await markClaimNeedsReview(
        payoutId,
        generation,
        `equity-only recovery failed before completion: ${errorMessage(error)}`,
      ).catch(() => false)
      console.error(
        `[wc-equity-reset] equity-only recovery failed payout=${payoutId}:`,
        errorMessage(error),
      )
    }
  }
  return resumed
}

export async function reconcileWealthchartsEquityResetConfirmations(
  limit: number = 50,
): Promise<number> {
  await assertWcPayoutRiskResetV2SchemaReady()
  const boundedLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), 200)
  const confirmed = await sql.query(
    `WITH candidates AS (
       SELECT attempt.id AS attempt_id,
              before_frame.redis_message_id AS before_redis_message_id,
              before_frame.observed_at AS before_observed_at,
              after_frame.redis_message_id AS after_redis_message_id,
              after_frame.observed_at AS after_observed_at
         FROM wc_payout_risk_reset_attempts AS attempt
         JOIN payout_requests AS payout
           ON payout.id = attempt.payout_request_id
          AND payout.wc_risk_reset_contract_version = 2
          AND payout.wc_risk_reset_generation = attempt.generation
         JOIN LATERAL (
           SELECT snapshot.balance, snapshot.observed_at, snapshot.redis_message_id
             FROM wc_account_snapshots AS snapshot
            WHERE snapshot.external_account_id = attempt.external_account_id
              AND snapshot.balance IS NOT NULL
              AND snapshot.raw_payload IS NOT NULL
              AND snapshot.redis_message_id ~ '^[0-9]+-[0-9]+$'
              AND snapshot.observed_at <= payout.wc_equity_reset_attempt_at
            ORDER BY snapshot.observed_at DESC, snapshot.id DESC
            LIMIT 1
         ) AS before_frame ON TRUE
         JOIN LATERAL (
           SELECT snapshot.balance, snapshot.observed_at, snapshot.redis_message_id
             FROM wc_account_snapshots AS snapshot
            WHERE snapshot.external_account_id = attempt.external_account_id
              AND snapshot.balance IS NOT NULL
              AND snapshot.raw_payload IS NOT NULL
              AND snapshot.redis_message_id ~ '^[0-9]+-[0-9]+$'
              AND snapshot.observed_at > payout.wc_equity_reset_attempt_at
              AND snapshot.observed_at <= payout.wc_equity_reset_attempt_at
                                           + INTERVAL '5 minutes'
              AND ABS(
                    snapshot.balance
                    - (attempt.anchor_balance - attempt.equity_expected_debit)
                  ) <= 0.005
              AND ABS(
                    (before_frame.balance - snapshot.balance)
                    - attempt.equity_expected_debit
                  ) <= 0.005

              AND NOT EXISTS (
                SELECT 1
                  FROM wc_account_snapshots AS intermediate
                 WHERE intermediate.external_account_id = attempt.external_account_id
                   AND intermediate.balance IS NOT NULL
                   AND intermediate.raw_payload IS NOT NULL
                   AND intermediate.redis_message_id ~ '^[0-9]+-[0-9]+$'
                   AND intermediate.observed_at > payout.wc_equity_reset_attempt_at
                   AND (
                     intermediate.observed_at < snapshot.observed_at
                     OR (
                       intermediate.observed_at = snapshot.observed_at
                       AND intermediate.id < snapshot.id
                     )
                   )
                   AND ABS(intermediate.balance - before_frame.balance) > 0.005
                   AND ABS(
                         intermediate.balance
                         - (attempt.anchor_balance - attempt.equity_expected_debit)
                       ) > 0.005
              )
            ORDER BY snapshot.observed_at ASC, snapshot.id ASC
            LIMIT 1
         ) AS after_frame ON TRUE
        WHERE attempt.contract_version = 2
          AND attempt.equity_reset_intent = 'debit_required'
          AND attempt.equity_confirmation_status = 'transport_accepted'
          AND attempt.equity_expected_debit > 0
          AND attempt.equity_response_status BETWEEN 200 AND 299
          AND attempt.equity_response_at IS NOT NULL
          AND payout.wc_equity_reset_status = 'v2_submitted'
          AND payout.wc_equity_reset_attempt_at IS NOT NULL
          AND ABS(before_frame.balance - attempt.anchor_balance) <= 0.005
          AND ABS(
                after_frame.balance
                - (attempt.anchor_balance - attempt.equity_expected_debit)
              ) <= 0.005
          AND ABS(
                (before_frame.balance - after_frame.balance)
                - attempt.equity_expected_debit
              ) <= 0.005
          AND NOT EXISTS (
            SELECT 1
              FROM wc_fills AS fill
             WHERE fill.external_account_id = attempt.external_account_id
               AND fill.raw_row IS NOT NULL
               AND fill.redis_message_id ~ '^[0-9]+-[0-9]+$'
               AND (
                 (fill.fill_time > payout.wc_equity_reset_attempt_at
                  AND fill.fill_time <= after_frame.observed_at)
                 OR ROW(
                      split_part(fill.redis_message_id, '-', 1)::numeric,
                      split_part(fill.redis_message_id, '-', 2)::numeric
                    ) > ROW(
                      split_part(before_frame.redis_message_id, '-', 1)::numeric,
                      split_part(before_frame.redis_message_id, '-', 2)::numeric
                    )
                    AND ROW(
                      split_part(fill.redis_message_id, '-', 1)::numeric,
                      split_part(fill.redis_message_id, '-', 2)::numeric
                    ) <= ROW(
                      split_part(after_frame.redis_message_id, '-', 1)::numeric,
                      split_part(after_frame.redis_message_id, '-', 2)::numeric
                    )
               )
          )
          AND NOT EXISTS (
            SELECT 1
              FROM wc_stream_quarantine AS gap
             WHERE gap.resolved_at IS NULL
               AND (
                 gap.external_account_id = attempt.external_account_id
                 OR gap.external_account_id IS NULL
                 OR BTRIM(gap.external_account_id) = ''
               )
               AND (
                 (
                   gap.redis_message_id ~ '^[0-9]+-[0-9]+$'
                   AND ROW(
                     split_part(gap.redis_message_id, '-', 1)::numeric,
                     split_part(gap.redis_message_id, '-', 2)::numeric
                   ) > ROW(
                     split_part(before_frame.redis_message_id, '-', 1)::numeric,
                     split_part(before_frame.redis_message_id, '-', 2)::numeric
                   )
                   AND ROW(
                     split_part(gap.redis_message_id, '-', 1)::numeric,
                     split_part(gap.redis_message_id, '-', 2)::numeric
                   ) <= ROW(
                     split_part(after_frame.redis_message_id, '-', 1)::numeric,
                     split_part(after_frame.redis_message_id, '-', 2)::numeric
                   )
                 )
                 OR (
                   COALESCE(gap.redis_message_id, '')
                     !~ '^[0-9]+-[0-9]+$'
                   AND gap.observed_at > before_frame.observed_at
                   AND gap.observed_at <= after_frame.observed_at
                 )
               )
          )
          AND EXISTS (
            SELECT 1
              FROM wc_stream_ingest_state AS ingest_state
             WHERE ingest_state.state_key = 'primary'
               AND ingest_state.healthy = TRUE
               AND COALESCE(ingest_state.pending_count, 1) = 0
               AND ingest_state.last_error IS NULL
               AND ingest_state.checked_at >= NOW() - ${INGEST_PREFIX_MAX_AGE}
               AND CASE
                     WHEN ingest_state.verified_complete_cursor ~ '^[0-9]+-[0-9]+$'
                      AND ingest_state.stream_tail_cursor ~ '^[0-9]+-[0-9]+$'
                      AND ingest_state.group_delivered_cursor ~ '^[0-9]+-[0-9]+$'
                     THEN
                       ROW(
                         split_part(ingest_state.verified_complete_cursor, '-', 1)::numeric,
                         split_part(ingest_state.verified_complete_cursor, '-', 2)::numeric
                       ) = ROW(
                         split_part(ingest_state.stream_tail_cursor, '-', 1)::numeric,
                         split_part(ingest_state.stream_tail_cursor, '-', 2)::numeric
                       )
                       AND ROW(
                         split_part(ingest_state.group_delivered_cursor, '-', 1)::numeric,
                         split_part(ingest_state.group_delivered_cursor, '-', 2)::numeric
                       ) >= ROW(
                         split_part(ingest_state.verified_complete_cursor, '-', 1)::numeric,
                         split_part(ingest_state.verified_complete_cursor, '-', 2)::numeric
                       )
                       AND ROW(
                         split_part(ingest_state.verified_complete_cursor, '-', 1)::numeric,
                         split_part(ingest_state.verified_complete_cursor, '-', 2)::numeric
                       ) >= ROW(
                         split_part(after_frame.redis_message_id, '-', 1)::numeric,
                         split_part(after_frame.redis_message_id, '-', 2)::numeric
                       )
                     ELSE FALSE
                   END
          )
        ORDER BY attempt.id ASC
        LIMIT $1::int
     )
     UPDATE wc_payout_risk_reset_attempts AS attempt
        SET equity_confirmation_status = 'provider_confirmed',
            equity_before_redis_message_id = candidate.before_redis_message_id,
            equity_before_observed_at = candidate.before_observed_at,
            equity_after_redis_message_id = candidate.after_redis_message_id,
            equity_after_observed_at = candidate.after_observed_at,
            equity_confirmed_at = NOW(),
            updated_at = NOW()
       FROM candidates AS candidate
      WHERE attempt.id = candidate.attempt_id
        AND attempt.equity_confirmation_status = 'transport_accepted'
      RETURNING attempt.id`,
    [boundedLimit],
  )
  return confirmed.rows.length
}

export async function retryPendingWealthchartsPaidRiskResets(
  limit: number = 2,
): Promise<WealthchartsPaidRiskResetRecoveryResult> {
  const empty: WealthchartsPaidRiskResetRecoveryResult = {
    attempted: 0,
    confirmed: 0,
    not_applicable: 0,
    awaiting_confirm: 0,
    failed: 0,
    needs_review: 0,
    skipped: 0,
    superseded: 0,
    equityResumed: 0,
    equityConfirmed: 0,
  }
  if (!(await wcPayoutRiskResetV2Enabled())) return empty
  await assertWcPayoutRiskResetV2SchemaReady()
  await armWcPayoutRiskResetV2Execution()
  const boundedLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), 20)
  const preExecutionQuarantined = await sql.query<{ id: string }>(
    `UPDATE payout_requests AS payout
        SET wc_risk_reset_status = 'v2_needs_review',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error = CASE
              WHEN payout.created_at < control.execution_armed_at
                THEN 'Phase-A reset predates the v2 execution epoch; automatic absolute-floor replay is forbidden'
              ELSE 'reset exceeded the five-minute automatic execution window before it was claimed'
            END,
            updated_at = NOW()
       FROM wc_payout_risk_reset_v2_control AS control
      WHERE control.singleton = TRUE
        AND control.execution_armed_at IS NOT NULL
        AND payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_status IN ('v2_pending', 'v2_retryable')
        AND (
          payout.created_at < control.execution_armed_at
          OR payout.created_at < NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
        )
      RETURNING payout.id`,
  )
  const staleEquityQuarantined = await sql.query<{ id: string }>(
    `UPDATE payout_requests AS payout
        SET wc_risk_reset_status = 'v2_needs_review',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error =
              'equity debit marker is stale in sending; provider outcome must be reviewed without replay',
            updated_at = NOW()
       FROM wc_payout_risk_reset_attempts AS attempt
      WHERE payout.id = attempt.payout_request_id
        AND payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_generation = attempt.generation
        AND payout.wc_risk_reset_status IN (
          'v2_awaiting_confirm', 'v2_confirmed', 'v2_not_applicable'
        )
        AND payout.wc_equity_reset_status = 'v2_sending'
        AND payout.wc_equity_reset_attempt_at IS NOT NULL
        AND payout.wc_equity_reset_attempt_at < NOW() - ${CLAIM_STALE_AFTER}
        AND attempt.contract_version = 2
        AND attempt.equity_reset_intent = 'debit_required'
        AND attempt.equity_confirmation_status IN (
          'pending', 'transport_accepted', 'ambiguous', 'refused',
          'provider_confirmed'
        )
      RETURNING payout.id`,
  )

  empty.equityResumed = await recoverAcceptedV2EquityPhases(boundedLimit)
  empty.equityConfirmed = await reconcileWealthchartsEquityResetConfirmations(
    Math.max(20, boundedLimit),
  )

  await sql.query(
    `UPDATE wc_payout_risk_reset_attempts AS attempt
        SET state = 'v2_pre_call_failed',
            last_error = 'stale v2 claim recovered before vendor call boundary',
            updated_at = NOW()
       FROM payout_requests AS payout
      WHERE payout.id = attempt.payout_request_id
        AND payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_status = 'v2_sending'
        AND attempt.contract_version = 2
        AND attempt.generation = payout.wc_risk_reset_generation
        AND attempt.state = 'v2_claimed'
        AND attempt.call_started_at IS NULL
        AND (
          payout.wc_risk_reset_claimed_at IS NULL
          OR payout.wc_risk_reset_claimed_at < NOW() - ${CLAIM_STALE_AFTER}
        )`,
  )
  await sql.query(
    `UPDATE payout_requests AS payout
        SET wc_risk_reset_status = 'v2_retryable',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error =
              COALESCE(payout.wc_risk_reset_last_error || '; ', '') ||
              'retryable: stale v2 claim did not cross the WealthCharts call boundary',
            updated_at = NOW()
      WHERE payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_status = 'v2_sending'
        AND (
          payout.wc_risk_reset_claimed_at IS NULL
          OR payout.wc_risk_reset_claimed_at < NOW() - ${CLAIM_STALE_AFTER}
        )
        AND NOT EXISTS (
          SELECT 1
            FROM wc_payout_risk_reset_attempts AS attempt
           WHERE attempt.payout_request_id = payout.id
             AND attempt.generation = payout.wc_risk_reset_generation
             AND attempt.contract_version = 2
             AND attempt.call_started_at IS NOT NULL
        )`,
  )
  const quarantined = await sql.query<{ id: string }>(
    `UPDATE payout_requests AS payout
        SET wc_risk_reset_status = 'v2_needs_review',
            wc_risk_reset_claimed_at = NULL,
            wc_risk_reset_last_error =
              COALESCE(wc_risk_reset_last_error || '; ', '') ||
              'needs review: stale sending claim may have crossed the WealthCharts boundary',
            updated_at = NOW()
      WHERE payout.wc_risk_reset_contract_version = 2
        AND payout.wc_risk_reset_status = 'v2_sending'
        AND (
          payout.wc_risk_reset_claimed_at IS NULL
          OR payout.wc_risk_reset_claimed_at < NOW() - ${CLAIM_STALE_AFTER}
        )
        AND EXISTS (
          SELECT 1
            FROM wc_payout_risk_reset_attempts AS attempt
           WHERE attempt.payout_request_id = payout.id
             AND attempt.generation = payout.wc_risk_reset_generation
             AND attempt.contract_version = 2
             AND attempt.call_started_at IS NOT NULL
        )
      RETURNING payout.id`,
  )
  const candidates = await sql.query<{ id: string }>(

    `SELECT pr.id
       FROM payout_requests AS pr
       JOIN accounts AS a ON a.id = pr.account_id
       JOIN wc_payout_risk_reset_v2_control AS control
         ON control.singleton = TRUE
        AND control.execution_armed_at IS NOT NULL
      WHERE LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
        AND a.external_account_id IS NOT NULL
        AND pr.wc_risk_reset_contract_version = 2
        AND pr.created_at >= control.execution_armed_at
        AND pr.created_at >= NOW() - ${REQUEST_BOUNDARY_MAX_AGE}
        AND (
          pr.wc_risk_reset_status = 'v2_pending'
          OR (
            pr.wc_risk_reset_status = 'v2_retryable'
            AND NOT EXISTS (
              SELECT 1
                FROM wc_payout_risk_reset_attempts AS prior_attempt
               WHERE prior_attempt.payout_request_id = pr.id
                 AND prior_attempt.generation = pr.wc_risk_reset_generation
                 AND prior_attempt.contract_version = 2
                 AND prior_attempt.call_started_at IS NOT NULL
            )
          )
        )
      ORDER BY pr.created_at ASC, pr.id ASC
      LIMIT $1`,
    [boundedLimit],
  )

  const summary: WealthchartsPaidRiskResetRecoveryResult = {
    ...empty,
    needs_review: quarantined.rows.length
      + preExecutionQuarantined.rows.length
      + staleEquityQuarantined.rows.length,
  }

  for (const candidate of candidates.rows) {
    summary.attempted++
    try {
      const result = await ensureWealthchartsPaidRiskReset(candidate.id)
      summary[result.outcome]++
    } catch (error) {
      summary.failed++
      console.error(`[wc-risk-reset] recovery threw payout=${candidate.id}:`, errorMessage(error))
    }
  }

  return summary
}

export interface WcFloorReanchorCandidate {
  accountId: string
  externalAccountId: string
  accountSize: number
  balance: number
  vendorFloor: number
  vendorFloorAt: string | null
  lastResetAt: string | null

  intendedFloor: number | null
}

export interface WcFloorReanchorSweepResult {
  scanned: number

  repairable: WcFloorReanchorCandidate[]

  manualPeakRepair: WcFloorReanchorCandidate[]

  needsHumanReview: number

  healthy: number

  indeterminate: number

  truncated: boolean

  budgetExhausted: boolean
}

interface FloorReanchorRow {
  account_id: string
  external_account_id: string
  account_size: string
  account_style: string | null
  billing_style: string | null
  created_at: string
  balance: string | null
  threshold: string | null
  threshold_at: string | null
  last_reset_at: string | null
  max_balance_since_reset: string | null
}

export async function sweepWcPayoutFloorReanchorBacklog(options?: {
  limit?: number
  budgetMs?: number
}): Promise<WcFloorReanchorSweepResult> {
  const boundedLimit = Math.min(Math.max(Math.trunc(options?.limit ?? 100) || 1, 1), 500)
  const budgetMs = Math.min(Math.max(Math.trunc(options?.budgetMs ?? 30_000) || 1, 1_000), 240_000)

  const rows = await selectFloorReanchorRows(boundedLimit, budgetMs)
  if (rows === 'budget_exhausted') {

    return {
      scanned: 0,
      repairable: [],
      manualPeakRepair: [],
      needsHumanReview: 0,
      healthy: 0,
      indeterminate: 0,
      truncated: false,
      budgetExhausted: true,
    }
  }

  const truncated = rows.length > boundedLimit
  const scanRows = truncated ? rows.slice(0, boundedLimit) : rows
  const result: WcFloorReanchorSweepResult = {
    scanned: scanRows.length,
    repairable: [],
    manualPeakRepair: [],
    needsHumanReview: 0,
    healthy: 0,
    indeterminate: 0,
    truncated,
    budgetExhausted: false,
  }

  for (const row of scanRows) {
    const size = Number(row.account_size)
    const balance = row.balance != null ? Number(row.balance) : null
    const vendorFloor = row.threshold != null ? Number(row.threshold) : null

    if (balance == null || vendorFloor == null
      || !Number.isFinite(size) || !Number.isFinite(balance) || !Number.isFinite(vendorFloor)) {
      result.indeterminate++
      continue
    }
    if (vendorFloor < balance) {
      result.healthy++
      continue
    }

    if (Math.abs(balance - size) > 0.005) {
      result.needsHumanReview++
      continue
    }
    const lastResetAt = row.last_reset_at ? Date.parse(row.last_reset_at) : Number.NaN
    if (!Number.isFinite(lastResetAt)) {
      result.needsHumanReview++
      continue
    }
    const maxSinceReset = row.max_balance_since_reset != null
      ? Number(row.max_balance_since_reset)
      : null
    if (maxSinceReset == null || !Number.isFinite(maxSinceReset) || maxSinceReset > size + 0.01) {
      result.needsHumanReview++
      continue
    }

    const style: AccountStyle = row.account_style === 'street' ? 'street' : 'track'
    const accountShape = {
      accountSize: size,
      accountStyle: row.account_style,
      billingStyle: row.billing_style,
      createdAt: row.created_at,
    }
    let intendedFloor: number | null = null
    try {
      const changes = wcPaidRiskResetChanges(accountShape, balance)
      intendedFloor = typeof changes.endOfDayTrailingValue === 'number'
        ? changes.endOfDayTrailingValue
        : null
    } catch {
      intendedFloor = null
    }
    const candidate: WcFloorReanchorCandidate = {
      accountId: row.account_id,
      externalAccountId: row.external_account_id,
      accountSize: size,
      balance,
      vendorFloor,
      vendorFloorAt: row.threshold_at,
      lastResetAt: row.last_reset_at,
      intendedFloor,
    }

    if (!wcAccountUsesEodDrawdown(style, {
      billingStyle: row.billing_style,
      createdAt: row.created_at,
    })) {

      result.manualPeakRepair.push(candidate)
      continue
    }
    if (intendedFloor == null || intendedFloor >= vendorFloor || intendedFloor >= balance) {

      result.needsHumanReview++
      continue
    }
    result.repairable.push(candidate)
  }

  return result
}

async function selectFloorReanchorRows(
  boundedLimit: number,
  budgetMs: number,
): Promise<FloorReanchorRow[] | 'budget_exhausted'> {

  const { createClient } = await import('@vercel/postgres')
  const client = createClient()
  try {
    await client.connect()

    await client.query(`SET statement_timeout = '${budgetMs}ms'`)
    const { rows } = await client.query<FloorReanchorRow>(
      `SELECT a.id                AS account_id,
            a.external_account_id,
            a.account_size,
            a.account_style,
            a.billing_style,
            a.created_at,
            bal.balance,
            th.threshold,
            th.observed_at      AS threshold_at,
            rst.last_reset_at,
            post.max_balance_since_reset
       FROM accounts a
       LEFT JOIN LATERAL (
            SELECT s.balance
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.balance IS NOT NULL
               AND s.redis_message_id NOT LIKE 'local-%'
               AND s.redis_message_id NOT LIKE 'seed:%'
             ORDER BY s.observed_at DESC
             LIMIT 1
       ) bal ON TRUE
       LEFT JOIN LATERAL (
            SELECT (s.raw_payload->'prop'->>'daily_calculated_threshold')::numeric AS threshold,
                   s.observed_at
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.raw_payload->'prop'->>'daily_calculated_threshold' IS NOT NULL
               AND (s.raw_payload->'prop'->>'daily_calculated_threshold') ~ '^-?[0-9]+([.][0-9]+)?$'
               AND s.redis_message_id NOT LIKE 'local-%'
               AND s.redis_message_id NOT LIKE 'seed:%'
             ORDER BY s.observed_at DESC
             LIMIT 1
       ) th ON TRUE
       LEFT JOIN LATERAL (
            SELECT MAX(pr.wc_equity_reset_at) AS last_reset_at
              FROM payout_requests pr
             WHERE pr.account_id = a.id
               AND pr.wc_equity_reset_status = 'submitted'
               AND COALESCE(pr.wc_risk_reset_contract_version, 1) = 1
       ) rst ON TRUE
       LEFT JOIN LATERAL (
            SELECT MAX(s.balance) AS max_balance_since_reset
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.balance IS NOT NULL
               AND s.redis_message_id NOT LIKE 'local-%'
               AND s.redis_message_id NOT LIKE 'seed:%'
               AND rst.last_reset_at IS NOT NULL
               AND s.observed_at >= rst.last_reset_at
       ) post ON TRUE
      WHERE LOWER(COALESCE(a.provider,'')) = 'wealthcharts'
        AND a.account_type = 'funded'
        AND a.status = 'active'
        AND a.external_account_id IS NOT NULL
        AND EXISTS (
              SELECT 1 FROM payout_requests pr
               WHERE pr.account_id = a.id
                 AND pr.wc_equity_reset_status = 'submitted'
                 AND COALESCE(pr.wc_risk_reset_contract_version, 1) = 1
            )
        AND NOT EXISTS (
              SELECT 1 FROM payout_requests v2
               WHERE v2.account_id = a.id
                 AND v2.wc_risk_reset_contract_version = 2
            )
      ORDER BY a.id
      LIMIT $1`,
      [boundedLimit + 1],
    )
    return rows
  } catch (error: any) {

    if (error?.code === '57014') {
      console.error(`[wc-floor-reanchor-sweep] selection exceeded its ${budgetMs}ms budget — backlog UNMEASURED this run`)
      return 'budget_exhausted'
    }
    throw error
  } finally {
    await client.end().catch(() => undefined)
  }
}
