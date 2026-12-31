import { sql } from '@vercel/postgres'
import { randomUUID } from 'node:crypto'
import { ensureSchemaStrict } from '@/lib/db'
import { wcPaidRiskResetChanges } from '@/lib/wealthcharts-payout-risk-reset'

const EPSILON = 0.005
const FRAME_WINDOW_SECONDS = 300
const RECONCILE_STAMP = 'wc-equity-reset exact provider-frame reconciliation v2'
export const WC_EQUITY_RESET_ADMIN_COMMIT_ACK =
  'provider-and-quarantine-evidence-reviewed'

export interface WcEquityResetProof {
  payoutId: string
  accountId: string
  riskContractVersion: number
  riskGeneration: number
  attemptAt: string
  gapSeconds: number
  quarantineGapCount: number
  ingestPrefixVerified: boolean
}

export interface WcEquityResetUnproven {
  payoutId: string
  accountId: string
  riskContractVersion: number
  riskGeneration: number
  attemptAt: string | null
  quarantineGapCount: number
  ingestPrefixVerified: boolean
  reason: string
}

export interface WcLocalMarkerRepair {
  payoutId: string
  accountId: string
  from: 'pending'
  to: 'skipped_trailing'
  reason: string
}

interface WcEquityResetProofEvidence extends WcEquityResetProof {
  expectedDebit: number
  beforeBalance: number
  beforeAt: string
  beforeRedisMessageId: string
  afterBalance: number
  afterAt: string
  afterRedisMessageId: string
  observedDrop: number
}

interface WcEquityResetEvidenceEvaluation {
  preview: WcEquityResetReconcilePreview
  provenEvidence: WcEquityResetProofEvidence[]
}

export interface WcEquityResetReconcilePreview {
  scannedSending: number
  proven: WcEquityResetProof[]
  unproven: WcEquityResetUnproven[]
  localMarkerRepairs: WcLocalMarkerRepair[]
}

export interface WcEquityResetReconcileResult {
  preview: WcEquityResetReconcilePreview
  results: Array<{
    payoutId: string
    outcome: 'submitted' | 'skipped_trailing' | 'lost_cas' | 'error'
    detail?: string
  }>
}

export function publicWcEquityResetReconcilePreview(
  preview: WcEquityResetReconcilePreview,
): WcEquityResetReconcilePreview {
  return {
    scannedSending: Number(preview.scannedSending ?? 0),
    proven: preview.proven.map((row) => ({
      payoutId: row.payoutId,
      accountId: row.accountId,
      riskContractVersion: row.riskContractVersion,
      riskGeneration: row.riskGeneration,
      attemptAt: row.attemptAt,
      gapSeconds: row.gapSeconds,
      quarantineGapCount: row.quarantineGapCount,
      ingestPrefixVerified: row.ingestPrefixVerified,
    })),
    unproven: preview.unproven.map((row) => ({
      payoutId: row.payoutId,
      accountId: row.accountId,
      riskContractVersion: row.riskContractVersion,
      riskGeneration: row.riskGeneration,
      attemptAt: row.attemptAt,
      quarantineGapCount: row.quarantineGapCount,
      ingestPrefixVerified: row.ingestPrefixVerified,
      reason: row.reason,
    })),
    localMarkerRepairs: preview.localMarkerRepairs.map((row) => ({
      payoutId: row.payoutId,
      accountId: row.accountId,
      from: row.from,
      to: row.to,
      reason: row.reason,
    })),
  }
}

function iso(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  const text = String(value)
  return Number.isFinite(Date.parse(text)) ? new Date(text).toISOString() : null
}

function centEqual(left: number, right: number): boolean {
  return Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= EPSILON
}

async function loadWealthchartsEquityResetReconciliation(input: {
  payoutId?: string | null
  limit?: number
} = {}): Promise<WcEquityResetEvidenceEvaluation> {
  await ensureSchemaStrict()
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 100), 1), 500)
  const { rows } = await sql.query(
    `SELECT pr.id AS payout_id,
            pr.account_id,
            COALESCE(pr.wc_risk_reset_contract_version, 1) AS risk_contract_version,
            COALESCE(pr.wc_risk_reset_generation, 0) AS risk_generation,
            pr.wc_equity_reset_attempt_at AS attempt_at,
            pr.wc_risk_reset_balance AS frozen,
            attempt.anchor_balance AS ledger_anchor,
            attempt.equity_expected_debit AS ledger_expected_debit,
            attempt.equity_reset_intent AS ledger_equity_intent,
            a.account_size,
            b0.balance AS before_balance,
            b0.observed_at AS before_at,
            b0.redis_message_id AS before_redis_message_id,
            b1.balance AS after_balance,
            b1.observed_at AS after_at,
            b1.redis_message_id AS after_redis_message_id,
            COALESCE(fills.fill_count, 0)::int AS fill_count,
            COALESCE(quarantine.gap_count, 0)::int AS quarantine_gap_count,
            EXISTS (
              SELECT 1
                FROM wc_stream_ingest_state AS ingest_state
               WHERE ingest_state.state_key = 'primary'
                 AND ingest_state.healthy = TRUE
                 AND COALESCE(ingest_state.pending_count, 1) = 0
                 AND ingest_state.last_error IS NULL
                 AND ingest_state.checked_at >= NOW() - INTERVAL '30 seconds'
                 AND CASE
                       WHEN ingest_state.verified_complete_cursor ~ '^[0-9]+-[0-9]+$'
                        AND ingest_state.stream_tail_cursor ~ '^[0-9]+-[0-9]+$'
                        AND ingest_state.group_delivered_cursor ~ '^[0-9]+-[0-9]+$'
                        AND b1.redis_message_id ~ '^[0-9]+-[0-9]+$'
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
                           split_part(b1.redis_message_id, '-', 1)::numeric,
                           split_part(b1.redis_message_id, '-', 2)::numeric
                         )
                       ELSE FALSE
                     END
            ) AS ingest_prefix_verified
       FROM payout_requests AS pr
       JOIN accounts AS a ON a.id = pr.account_id
       LEFT JOIN wc_payout_risk_reset_attempts AS attempt
         ON attempt.payout_request_id = pr.id
        AND attempt.generation = pr.wc_risk_reset_generation
        AND attempt.contract_version = 2
       LEFT JOIN LATERAL (
         SELECT s.balance, s.observed_at, s.redis_message_id
           FROM wc_account_snapshots AS s
          WHERE s.external_account_id = a.external_account_id
            AND s.balance IS NOT NULL
            AND s.raw_payload IS NOT NULL
            AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'
            AND s.observed_at <= pr.wc_equity_reset_attempt_at
          ORDER BY s.observed_at DESC, s.id DESC
          LIMIT 1
       ) AS b0 ON TRUE
       LEFT JOIN LATERAL (
         SELECT s.balance, s.observed_at, s.redis_message_id
           FROM wc_account_snapshots AS s
          WHERE s.external_account_id = a.external_account_id
            AND s.balance IS NOT NULL
            AND s.raw_payload IS NOT NULL
            AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'
            AND s.observed_at > pr.wc_equity_reset_attempt_at
            AND s.observed_at <= pr.wc_equity_reset_attempt_at
                                  + ($2::int * INTERVAL '1 second')
            AND ABS(
                  s.balance - CASE
                    WHEN pr.wc_risk_reset_contract_version = 2
                      THEN attempt.anchor_balance - attempt.equity_expected_debit
                    ELSE a.account_size
                  END
                ) <= 0.005
            AND ABS(
                  (b0.balance - s.balance)
                  - CASE
                      WHEN pr.wc_risk_reset_contract_version = 2
                        THEN attempt.equity_expected_debit
                      ELSE pr.wc_risk_reset_balance - a.account_size
                    END
                ) <= 0.005
            AND NOT EXISTS (
              SELECT 1
                FROM wc_account_snapshots AS intermediate
               WHERE intermediate.external_account_id = a.external_account_id
                 AND intermediate.balance IS NOT NULL
                 AND intermediate.raw_payload IS NOT NULL
                 AND intermediate.redis_message_id ~ '^[0-9]+-[0-9]+$'
                 AND intermediate.observed_at > pr.wc_equity_reset_attempt_at
                 AND (
                   intermediate.observed_at < s.observed_at
                   OR (
                     intermediate.observed_at = s.observed_at
                     AND intermediate.id < s.id
                   )
                 )
                 AND ABS(intermediate.balance - b0.balance) > 0.005
                 AND ABS(
                       intermediate.balance - CASE
                         WHEN pr.wc_risk_reset_contract_version = 2
                           THEN attempt.anchor_balance - attempt.equity_expected_debit
                         ELSE a.account_size
                       END
                     ) > 0.005
            )
          ORDER BY s.observed_at ASC, s.id ASC
          LIMIT 1
       ) AS b1 ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS fill_count
           FROM wc_fills AS f
          WHERE f.external_account_id = a.external_account_id
            AND f.raw_row IS NOT NULL
            AND f.redis_message_id ~ '^[0-9]+-[0-9]+$'
            AND b0.redis_message_id IS NOT NULL
            AND b1.redis_message_id IS NOT NULL
            AND (
              (
                f.fill_time > pr.wc_equity_reset_attempt_at
                AND b1.observed_at IS NOT NULL
                AND f.fill_time <= b1.observed_at
              )
              OR (
                ROW(
                  split_part(f.redis_message_id, '-', 1)::numeric,
                  split_part(f.redis_message_id, '-', 2)::numeric
                ) > ROW(
                  split_part(b0.redis_message_id, '-', 1)::numeric,
                  split_part(b0.redis_message_id, '-', 2)::numeric
                )
                AND ROW(
                  split_part(f.redis_message_id, '-', 1)::numeric,
                  split_part(f.redis_message_id, '-', 2)::numeric
                ) <= ROW(
                  split_part(b1.redis_message_id, '-', 1)::numeric,
                  split_part(b1.redis_message_id, '-', 2)::numeric
                )
              )
            )
       ) AS fills ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS gap_count
           FROM wc_stream_quarantine AS gap
          WHERE gap.resolved_at IS NULL
            AND (
              gap.external_account_id = a.external_account_id
              OR gap.external_account_id IS NULL
              OR BTRIM(gap.external_account_id) = ''
            )
            AND b0.redis_message_id IS NOT NULL
            AND b1.redis_message_id IS NOT NULL
            AND (
              (
                gap.redis_message_id ~ '^[0-9]+-[0-9]+$'
                AND ROW(
                  split_part(gap.redis_message_id, '-', 1)::numeric,
                  split_part(gap.redis_message_id, '-', 2)::numeric
                ) > ROW(
                  split_part(b0.redis_message_id, '-', 1)::numeric,
                  split_part(b0.redis_message_id, '-', 2)::numeric
                )
                AND ROW(
                  split_part(gap.redis_message_id, '-', 1)::numeric,
                  split_part(gap.redis_message_id, '-', 2)::numeric
                ) <= ROW(
                  split_part(b1.redis_message_id, '-', 1)::numeric,
                  split_part(b1.redis_message_id, '-', 2)::numeric
                )
              )
              OR (
                COALESCE(gap.redis_message_id, '') !~ '^[0-9]+-[0-9]+$'
                AND gap.observed_at > b0.observed_at
                AND gap.observed_at <= b1.observed_at
              )
            )
       ) AS quarantine ON TRUE
      WHERE (
              (pr.wc_risk_reset_contract_version = 2
               AND pr.wc_equity_reset_status = 'v2_sending')
              OR
              (COALESCE(pr.wc_risk_reset_contract_version, 1) = 1
               AND pr.wc_equity_reset_status = 'sending')
            )
        AND pr.wc_equity_reset_attempt_at IS NOT NULL
        AND LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
        AND ($1::text IS NULL OR pr.id = $1::text)
      ORDER BY pr.wc_equity_reset_attempt_at ASC, pr.id ASC
      LIMIT $3::int`,
    [input.payoutId ?? null, FRAME_WINDOW_SECONDS, limit],
  )

  const provenEvidence: WcEquityResetProofEvidence[] = []
  const unproven: WcEquityResetUnproven[] = []
  for (const row of rows) {
    const riskContractVersion = Number(row.risk_contract_version)
    const size = Number(row.account_size)
    const frozen = riskContractVersion === 2
      ? row.ledger_anchor == null ? Number.NaN : Number(row.ledger_anchor)
      : row.frozen == null ? Number.NaN : Number(row.frozen)
    const beforeBalance = row.before_balance == null ? null : Number(row.before_balance)
    const afterBalance = row.after_balance == null ? null : Number(row.after_balance)
    const attemptAt = iso(row.attempt_at)
    const beforeAt = iso(row.before_at)
    const afterAt = iso(row.after_at)
    const expectedDebit = riskContractVersion === 2
      ? row.ledger_expected_debit == null
        ? null
        : Number(row.ledger_expected_debit)
      : Number.isFinite(frozen)
        ? Number((frozen - size).toFixed(2))
        : null
    const immutableTarget = Number.isFinite(frozen) && expectedDebit != null
      ? Number((frozen - expectedDebit).toFixed(2))
      : Number.NaN
    const quarantineGapCount = Number(row.quarantine_gap_count ?? 0)
    const ingestPrefixVerified = row.ingest_prefix_verified === true
    const base = {
      payoutId: String(row.payout_id),
      accountId: String(row.account_id),
      riskContractVersion,
      riskGeneration: Number(row.risk_generation),
      attemptAt,
      quarantineGapCount,
      ingestPrefixVerified,
    }

    let reason: string | null = null
    if (!attemptAt) reason = 'reset attempt timestamp is missing or invalid'
    else if (!Number.isFinite(frozen)) reason = 'frozen reset anchor is unavailable'
    else if (riskContractVersion === 2 && row.ledger_equity_intent !== 'debit_required') {
      reason = 'current v2 attempt has no immutable debit-required intent'
    }
    else if (!(expectedDebit != null && expectedDebit > 0)) reason = 'frozen expected debit is unavailable or non-positive'
    else if (beforeBalance == null || !beforeAt) reason = 'no real provider balance frame exists before the attempt'
    else if (afterBalance == null || !afterAt) reason = `no real provider balance frame exists within ${FRAME_WINDOW_SECONDS}s after the attempt`
    else if (!centEqual(beforeBalance, frozen)) reason = 'pre-attempt balance does not equal frozen anchor'
    else if (!centEqual(afterBalance, immutableTarget)) reason = 'post-attempt balance does not equal immutable target'
    else if (Number(row.fill_count ?? 0) !== 0) reason = 'a provider fill occurred during the observed balance transition'
    else if (!Number.isFinite(quarantineGapCount) || quarantineGapCount !== 0) {
      reason = `${quarantineGapCount} unresolved provider stream quarantine gap(s) overlap the observed transition`
    }
    else if (!ingestPrefixVerified) {
      reason = 'provider ingest prefix is not freshly verified through the post-reset frame'
    }
    if (reason) {
      unproven.push({ ...base, reason })
      continue
    }

    const observedDrop = Number((beforeBalance! - afterBalance!).toFixed(2))
    if (!centEqual(observedDrop, expectedDebit!)) {
      unproven.push({ ...base, reason: 'observed drop does not equal frozen expected debit' })
      continue
    }
    provenEvidence.push({
      payoutId: base.payoutId,
      accountId: base.accountId,
      riskContractVersion: base.riskContractVersion,
      riskGeneration: base.riskGeneration,
      attemptAt: attemptAt!,
      expectedDebit: expectedDebit!,
      beforeBalance: beforeBalance!,
      beforeAt: beforeAt!,
      beforeRedisMessageId: String(row.before_redis_message_id),
      afterBalance: afterBalance!,
      afterAt: afterAt!,
      afterRedisMessageId: String(row.after_redis_message_id),
      observedDrop,
      gapSeconds: Number(((Date.parse(afterAt!) - Date.parse(attemptAt!)) / 1000).toFixed(3)),
      quarantineGapCount,
      ingestPrefixVerified,
    })
  }

  const pending = await sql.query(
    `SELECT pr.id AS payout_id,
            pr.account_id,
            a.account_size,
            a.account_style,
            a.billing_style,
            a.created_at
       FROM payout_requests AS pr
       JOIN accounts AS a ON a.id = pr.account_id
      WHERE COALESCE(pr.wc_risk_reset_contract_version, 1) = 1
        AND pr.wc_equity_reset_status = 'pending'
        AND pr.wc_equity_reset_attempt_at IS NULL
        AND pr.wc_risk_reset_status = 'submitted'
        AND LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
        AND a.account_type = 'funded'
        AND ($1::text IS NULL OR pr.id = $1::text)
      ORDER BY pr.created_at ASC, pr.id ASC
      LIMIT $2::int`,
    [input.payoutId ?? null, limit],
  )
  const localMarkerRepairs: WcLocalMarkerRepair[] = []
  for (const row of pending.rows) {
    const changes = wcPaidRiskResetChanges({
      accountSize: Number(row.account_size),
      accountStyle: row.account_style == null ? null : String(row.account_style),
      billingStyle: row.billing_style == null ? null : String(row.billing_style),
      createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
    }, Number(row.account_size))
    if (changes.eodTrailingStatus !== 'disabled') continue
    localMarkerRepairs.push({
      payoutId: String(row.payout_id),
      accountId: String(row.account_id),
      from: 'pending',
      to: 'skipped_trailing',
      reason: 'canonical funded account rules use provider-side trailing drawdown; no equity call is permitted',
    })
  }

  const proven: WcEquityResetProof[] = provenEvidence.map((proof) => ({
    payoutId: proof.payoutId,
    accountId: proof.accountId,
    riskContractVersion: proof.riskContractVersion,
    riskGeneration: proof.riskGeneration,
    attemptAt: proof.attemptAt,
    gapSeconds: proof.gapSeconds,
    quarantineGapCount: proof.quarantineGapCount,
    ingestPrefixVerified: proof.ingestPrefixVerified,
  }))
  return {
    preview: { scannedSending: rows.length, proven, unproven, localMarkerRepairs },
    provenEvidence,
  }
}

export async function previewWealthchartsEquityResetReconciliation(input: {
  payoutId?: string | null
  limit?: number
} = {}): Promise<WcEquityResetReconcilePreview> {
  return publicWcEquityResetReconcilePreview(
    (await loadWealthchartsEquityResetReconciliation(input)).preview,
  )
}

export async function reconcileWealthchartsEquityResetMarkers(input: {
  payoutId: string
  limit?: number
  actor: { id: string; email: string }
}): Promise<WcEquityResetReconcileResult> {
  const actorId = String(input.actor?.id ?? '').trim()
  const actorEmail = String(input.actor?.email ?? '').trim().toLowerCase()
  if (!actorId || !actorEmail) {
    throw new Error('Authenticated admin actor identity is required')
  }
  const evaluation = await loadWealthchartsEquityResetReconciliation(input)
  const preview = evaluation.preview
  const results: WcEquityResetReconcileResult['results'] = []
  for (const proof of evaluation.provenEvidence) {
    try {
      const markerDetail = `${RECONCILE_STAMP}: exact provider-frame proof accepted for generation ${proof.riskGeneration}`
      const auditPayload = JSON.stringify({
        stamp: RECONCILE_STAMP,
        actorId,
        action: 'mark_equity_reset_provider_confirmed',
        payoutId: proof.payoutId,
        accountId: proof.accountId,
        riskContractVersion: proof.riskContractVersion,
        riskGeneration: proof.riskGeneration,
      })
      const updated = proof.riskContractVersion === 2
        ? await sql.query(
          `WITH attempt_update AS (
             UPDATE wc_payout_risk_reset_attempts AS attempt
                SET equity_confirmation_status = 'provider_confirmed',
                    equity_before_redis_message_id = $5::text,
                    equity_before_observed_at = $6::timestamptz,
                    equity_after_redis_message_id = $7::text,
                    equity_after_observed_at = $8::timestamptz,
                    equity_confirmed_at = NOW(),
                    updated_at = NOW()
               FROM payout_requests AS payout
              WHERE payout.id = $1::text
                AND payout.id = attempt.payout_request_id
                AND payout.wc_risk_reset_contract_version = 2
                AND payout.wc_risk_reset_generation = $4::int
                AND attempt.contract_version = 2
                AND attempt.generation = $4::int
                AND attempt.equity_reset_intent = 'debit_required'
                AND attempt.equity_confirmation_status IN (
                  'pending', 'ambiguous', 'transport_accepted'
                )
                AND ABS(attempt.anchor_balance - $9::numeric) <= 0.005
                AND ABS(attempt.equity_expected_debit - $10::numeric) <= 0.005
                AND payout.wc_equity_reset_attempt_at IS NOT NULL
                AND EXISTS (
                  SELECT 1
                    FROM wc_account_snapshots AS before_frame
                   WHERE before_frame.external_account_id = attempt.external_account_id
                     AND before_frame.redis_message_id = $5::text
                     AND before_frame.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND before_frame.raw_payload IS NOT NULL
                     AND before_frame.balance IS NOT NULL
                     AND before_frame.observed_at = $6::timestamptz
                     AND ABS(before_frame.balance - attempt.anchor_balance) <= 0.005
                )
                AND EXISTS (
                  SELECT 1
                    FROM wc_account_snapshots AS after_frame
                   WHERE after_frame.external_account_id = attempt.external_account_id
                     AND after_frame.redis_message_id = $7::text
                     AND after_frame.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND after_frame.raw_payload IS NOT NULL
                     AND after_frame.balance IS NOT NULL
                     AND after_frame.observed_at = $8::timestamptz
                     AND ABS(
                           after_frame.balance
                           - (attempt.anchor_balance - attempt.equity_expected_debit)
                         ) <= 0.005
                )
                AND NOT EXISTS (
                  SELECT 1
                    FROM wc_fills AS fill
                   WHERE fill.external_account_id = attempt.external_account_id
                     AND fill.raw_row IS NOT NULL
                     AND fill.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND (
                       (
                         fill.fill_time > payout.wc_equity_reset_attempt_at
                         AND fill.fill_time <= $8::timestamptz
                       )
                       OR (
                         ROW(
                           split_part(fill.redis_message_id, '-', 1)::numeric,
                           split_part(fill.redis_message_id, '-', 2)::numeric
                         ) > ROW(
                           split_part($5::text, '-', 1)::numeric,
                           split_part($5::text, '-', 2)::numeric
                         )
                         AND ROW(
                           split_part(fill.redis_message_id, '-', 1)::numeric,
                           split_part(fill.redis_message_id, '-', 2)::numeric
                         ) <= ROW(
                           split_part($7::text, '-', 1)::numeric,
                           split_part($7::text, '-', 2)::numeric
                         )
                       )
                     )
                )
                AND NOT EXISTS (
                  SELECT 1
                    FROM wc_account_snapshots AS intermediate
                   WHERE intermediate.external_account_id = attempt.external_account_id
                     AND intermediate.balance IS NOT NULL
                     AND intermediate.raw_payload IS NOT NULL
                     AND intermediate.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND ROW(
                       split_part(intermediate.redis_message_id, '-', 1)::numeric,
                       split_part(intermediate.redis_message_id, '-', 2)::numeric
                     ) > ROW(
                       split_part($5::text, '-', 1)::numeric,
                       split_part($5::text, '-', 2)::numeric
                     )
                     AND ROW(
                       split_part(intermediate.redis_message_id, '-', 1)::numeric,
                       split_part(intermediate.redis_message_id, '-', 2)::numeric
                     ) < ROW(
                       split_part($7::text, '-', 1)::numeric,
                       split_part($7::text, '-', 2)::numeric
                     )
                     AND ABS(intermediate.balance - attempt.anchor_balance) > 0.005
                     AND ABS(
                           intermediate.balance
                           - (attempt.anchor_balance - attempt.equity_expected_debit)
                         ) > 0.005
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
                           split_part($5::text, '-', 1)::numeric,
                           split_part($5::text, '-', 2)::numeric
                         )
                         AND ROW(
                           split_part(gap.redis_message_id, '-', 1)::numeric,
                           split_part(gap.redis_message_id, '-', 2)::numeric
                         ) <= ROW(
                           split_part($7::text, '-', 1)::numeric,
                           split_part($7::text, '-', 2)::numeric
                         )
                       )
                       OR (
                         COALESCE(gap.redis_message_id, '')
                           !~ '^[0-9]+-[0-9]+$'
                         AND gap.observed_at > $6::timestamptz
                         AND gap.observed_at <= $8::timestamptz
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
                     AND ingest_state.checked_at >= NOW() - INTERVAL '30 seconds'
                     AND CASE
                           WHEN ingest_state.verified_complete_cursor ~ '^[0-9]+-[0-9]+$'
                            AND ingest_state.stream_tail_cursor ~ '^[0-9]+-[0-9]+$'
                            AND ingest_state.group_delivered_cursor ~ '^[0-9]+-[0-9]+$'
                            AND $7::text ~ '^[0-9]+-[0-9]+$'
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
                               split_part($7::text, '-', 1)::numeric,
                               split_part($7::text, '-', 2)::numeric
                             )
                           ELSE FALSE
                         END
                )
              RETURNING attempt.payout_request_id
           ), payout_update AS (
             UPDATE payout_requests AS payout
                SET wc_equity_reset_status = 'v2_submitted',
                    wc_equity_reset_at = $2::timestamptz,
                    wc_equity_reset_last_error = $3::text,
                    updated_at = NOW()
              WHERE payout.id = $1::text
                AND payout.wc_risk_reset_contract_version = 2
                AND payout.wc_equity_reset_status = 'v2_sending'
                AND EXISTS (
                  SELECT 1 FROM attempt_update
                   WHERE attempt_update.payout_request_id = payout.id
                )
              RETURNING payout.id
           ), audit_insert AS (
             INSERT INTO webhook_logs (
               id, source, entity_id, entity_type, status_before,
               status_after, payload, processed, created_at
             )
             SELECT $11::text, 'wc-equity-reset-reconcile', $12::text,
                    'account', 'v2_sending', 'v2_submitted', $13::jsonb, TRUE, NOW()
               FROM payout_update
             RETURNING entity_id
           )
           SELECT payout_update.id
             FROM payout_update
             JOIN audit_insert ON audit_insert.entity_id = $12::text`,
          [
            proof.payoutId,
            proof.afterAt,
            markerDetail,
            proof.riskGeneration,
            proof.beforeRedisMessageId,
            proof.beforeAt,
            proof.afterRedisMessageId,
            proof.afterAt,
            proof.beforeBalance,
            proof.expectedDebit,
            randomUUID(),
            proof.accountId,
            auditPayload,
          ],
        )
        : await sql.query(
          `WITH payout_update AS (
             UPDATE payout_requests AS payout
                SET wc_equity_reset_status = 'submitted',
                    wc_equity_reset_at = $2::timestamptz,
                    wc_equity_reset_last_error = $3::text,
                    updated_at = NOW()
               FROM accounts AS account
              WHERE payout.id = $1::text
                AND account.id = payout.account_id
                AND COALESCE(payout.wc_risk_reset_contract_version, 1) = 1
                AND payout.wc_equity_reset_status = 'sending'
                AND payout.wc_equity_reset_attempt_at IS NOT NULL
                AND payout.wc_risk_reset_balance IS NOT NULL
                AND EXISTS (
                  SELECT 1
                    FROM wc_account_snapshots AS before_frame
                   WHERE before_frame.external_account_id = account.external_account_id
                     AND before_frame.redis_message_id = $4::text
                     AND before_frame.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND before_frame.raw_payload IS NOT NULL
                     AND before_frame.balance IS NOT NULL
                     AND before_frame.observed_at = $5::timestamptz
                     AND ABS(
                           before_frame.balance - payout.wc_risk_reset_balance
                         ) <= 0.005
                )
                AND EXISTS (
                  SELECT 1
                    FROM wc_account_snapshots AS after_frame
                   WHERE after_frame.external_account_id = account.external_account_id
                     AND after_frame.redis_message_id = $6::text
                     AND after_frame.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND after_frame.raw_payload IS NOT NULL
                     AND after_frame.balance IS NOT NULL
                     AND after_frame.observed_at = $7::timestamptz
                     AND ABS(after_frame.balance - account.account_size) <= 0.005
                )
                AND NOT EXISTS (
                  SELECT 1
                    FROM wc_fills AS fill
                   WHERE fill.external_account_id = account.external_account_id
                     AND fill.raw_row IS NOT NULL
                     AND fill.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND (
                       (
                         fill.fill_time > payout.wc_equity_reset_attempt_at
                         AND fill.fill_time <= $7::timestamptz
                       )
                       OR (
                         ROW(
                           split_part(fill.redis_message_id, '-', 1)::numeric,
                           split_part(fill.redis_message_id, '-', 2)::numeric
                         ) > ROW(
                           split_part($4::text, '-', 1)::numeric,
                           split_part($4::text, '-', 2)::numeric
                         )
                         AND ROW(
                           split_part(fill.redis_message_id, '-', 1)::numeric,
                           split_part(fill.redis_message_id, '-', 2)::numeric
                         ) <= ROW(
                           split_part($6::text, '-', 1)::numeric,
                           split_part($6::text, '-', 2)::numeric
                         )
                       )
                     )
                )
                AND NOT EXISTS (
                  SELECT 1
                    FROM wc_account_snapshots AS intermediate
                   WHERE intermediate.external_account_id = account.external_account_id
                     AND intermediate.balance IS NOT NULL
                     AND intermediate.raw_payload IS NOT NULL
                     AND intermediate.redis_message_id ~ '^[0-9]+-[0-9]+$'
                     AND ROW(
                       split_part(intermediate.redis_message_id, '-', 1)::numeric,
                       split_part(intermediate.redis_message_id, '-', 2)::numeric
                     ) > ROW(
                       split_part($4::text, '-', 1)::numeric,
                       split_part($4::text, '-', 2)::numeric
                     )
                     AND ROW(
                       split_part(intermediate.redis_message_id, '-', 1)::numeric,
                       split_part(intermediate.redis_message_id, '-', 2)::numeric
                     ) < ROW(
                       split_part($6::text, '-', 1)::numeric,
                       split_part($6::text, '-', 2)::numeric
                     )
                     AND ABS(
                           intermediate.balance - payout.wc_risk_reset_balance
                         ) > 0.005
                     AND ABS(intermediate.balance - account.account_size) > 0.005
                )
                AND NOT EXISTS (
                  SELECT 1
                    FROM wc_stream_quarantine AS gap
                   WHERE gap.resolved_at IS NULL
                     AND (
                       gap.external_account_id = account.external_account_id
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
                           split_part($4::text, '-', 1)::numeric,
                           split_part($4::text, '-', 2)::numeric
                         )
                         AND ROW(
                           split_part(gap.redis_message_id, '-', 1)::numeric,
                           split_part(gap.redis_message_id, '-', 2)::numeric
                         ) <= ROW(
                           split_part($6::text, '-', 1)::numeric,
                           split_part($6::text, '-', 2)::numeric
                         )
                       )
                       OR (
                         COALESCE(gap.redis_message_id, '')
                           !~ '^[0-9]+-[0-9]+$'
                         AND gap.observed_at > $5::timestamptz
                         AND gap.observed_at <= $7::timestamptz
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
                     AND ingest_state.checked_at >= NOW() - INTERVAL '30 seconds'
                     AND CASE
                           WHEN ingest_state.verified_complete_cursor ~ '^[0-9]+-[0-9]+$'
                            AND ingest_state.stream_tail_cursor ~ '^[0-9]+-[0-9]+$'
                            AND ingest_state.group_delivered_cursor ~ '^[0-9]+-[0-9]+$'
                            AND $6::text ~ '^[0-9]+-[0-9]+$'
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
                               split_part($6::text, '-', 1)::numeric,
                               split_part($6::text, '-', 2)::numeric
                             )
                           ELSE FALSE
                         END
                )
              RETURNING payout.id
           ), audit_insert AS (
             INSERT INTO webhook_logs (
               id, source, entity_id, entity_type, status_before,
               status_after, payload, processed, created_at
             )
             SELECT $8::text, 'wc-equity-reset-reconcile', $9::text,
                    'account', 'sending', 'submitted', $10::jsonb, TRUE, NOW()
               FROM payout_update
             RETURNING entity_id
           )
           SELECT payout_update.id
             FROM payout_update
             JOIN audit_insert ON audit_insert.entity_id = $9::text`,
          [
            proof.payoutId,
            proof.afterAt,
            markerDetail,
            proof.beforeRedisMessageId,
            proof.beforeAt,
            proof.afterRedisMessageId,
            proof.afterAt,
            randomUUID(),
            proof.accountId,
            auditPayload,
          ],
        )
      if (updated.rows.length !== 1) {
        results.push({ payoutId: proof.payoutId, outcome: 'lost_cas' })
        continue
      }
      results.push({ payoutId: proof.payoutId, outcome: 'submitted' })
    } catch (error: any) {
      results.push({ payoutId: proof.payoutId, outcome: 'error', detail: error?.message || String(error) })
    }
  }

  for (const repair of preview.localMarkerRepairs) {
    try {
      const auditPayload = JSON.stringify({
        stamp: RECONCILE_STAMP,
        actorId,
        action: 'mark_legacy_trailing_equity_not_applicable',
        payoutId: repair.payoutId,
        accountId: repair.accountId,
      })
      const updated = await sql.query(
        `WITH payout_update AS (
           UPDATE payout_requests AS payout
              SET wc_equity_reset_status = 'skipped_trailing',
                  wc_equity_reset_last_error = $2::text,
                  updated_at = NOW()
            WHERE payout.id = $1::text
              AND COALESCE(payout.wc_risk_reset_contract_version, 1) = 1
              AND payout.wc_equity_reset_status = 'pending'
              AND payout.wc_equity_reset_attempt_at IS NULL
              AND payout.wc_risk_reset_status = 'submitted'
            RETURNING payout.id
         ), audit_insert AS (
           INSERT INTO webhook_logs (
             id, source, entity_id, entity_type, status_before,
             status_after, payload, processed, created_at
           )
           SELECT $3::text, 'wc-equity-reset-reconcile', $4::text,
                  'account', 'pending', 'skipped_trailing', $5::jsonb, TRUE, NOW()
             FROM payout_update
           RETURNING entity_id
         )
         SELECT payout_update.id
           FROM payout_update
           JOIN audit_insert ON audit_insert.entity_id = $4::text`,
        [
          repair.payoutId,
          `${RECONCILE_STAMP}: ${repair.reason}`.slice(0, 900),
          randomUUID(),
          repair.accountId,
          auditPayload,
        ],
      )
      if (updated.rows.length !== 1) {
        results.push({ payoutId: repair.payoutId, outcome: 'lost_cas' })
        continue
      }
      results.push({ payoutId: repair.payoutId, outcome: 'skipped_trailing' })
    } catch (error: any) {
      results.push({ payoutId: repair.payoutId, outcome: 'error', detail: error?.message || String(error) })
    }
  }
  return { preview: publicWcEquityResetReconcilePreview(preview), results }
}
