import { sql } from '@vercel/postgres'
import {
  tryWithWealthchartsAccountMutationLease,
  type WealthchartsAccountMutationLeaseResult,
} from './wealthcharts-account-mutation-lease'

export const SUPPORT_WC_FILL_LEDGER_LIMIT = 100_000

export function supportWcExposureAttestation(externalAccountId: string): string {
  return `I VERIFIED ${externalAccountId} HAS NO OPEN POSITIONS, NO PENDING ORDERS, AND NO DRAWDOWN BREACH`
}

export interface SupportWealthchartsRiskFrame {
  redisMessageId: string
  observedAt: string
  balance: number | null
  equity: number | null
  liquidationThreshold: number | null
  providerPayloadPresent: boolean
}

function finiteOrNull(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function parseCursor(value: string): [string, string] | null {
  const match = /^([0-9]+)-([0-9]+)$/.exec(value.trim())
  return match ? [match[1], match[2]] : null
}

function compareParsedCursors(
  left: [string, string],
  right: [string, string],
): -1 | 0 | 1 {
  const leftMs = BigInt(left[0])
  const rightMs = BigInt(right[0])
  if (leftMs !== rightMs) return leftMs < rightMs ? -1 : 1
  const leftSequence = BigInt(left[1])
  const rightSequence = BigInt(right[1])
  if (leftSequence === rightSequence) return 0
  return leftSequence < rightSequence ? -1 : 1
}

export interface SupportWealthchartsLedgerFill {
  externalAccountId: string
  redisMessageId: string | null
  fillId: string | null
  providerTradeId: string | null
  movementType: string | null
  movementQuantity: number | null
  orderQuantity: number | null
  executionTimeVerified: boolean
  fillTime: string
  symbol: string | null
}

export async function getSupportWealthchartsReactivationLedgerFills(input: {
  externalAccountId: string
  startExclusiveCursor: string
  endInclusiveCursor: string
}): Promise<SupportWealthchartsLedgerFill[]> {
  const start = parseCursor(input.startExclusiveCursor)
  const end = parseCursor(input.endInclusiveCursor)
  if (!input.externalAccountId.trim() || !start || !end) {
    throw new Error('complete cursor-bounded fill identity is required')
  }
  const { rows } = await sql.query<{
    external_account_id: string
    redis_message_id: string | null
    fill_id: string | null
    provider_trade_id: string | null
    movement_type: string | null
    movement_quantity: string | number | null
    order_quantity: string | number | null
    execution_time_verified: boolean
    fill_time: string | Date
    symbol: string | null
  }>(
    `SELECT f.external_account_id, f.redis_message_id, f.fill_id,
            f.provider_trade_id, f.movement_type, f.movement_quantity,
            CASE
              WHEN f.raw_row->>'qty_done' ~ '^-?[0-9]+(\\.[0-9]+)?$'
              THEN ABS((f.raw_row->>'qty_done')::numeric)
              ELSE NULL
            END AS order_quantity,
            CASE
              WHEN COALESCE(f.raw_row->'trade'->>'mov_time', '')
                ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
              THEN TRUE ELSE FALSE
            END AS execution_time_verified,
            CASE
              WHEN COALESCE(f.raw_row->'trade'->>'mov_time', '')
                ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
              THEN (f.raw_row->'trade'->>'mov_time')::timestamptz
              ELSE f.fill_time
            END AS fill_time,
            f.symbol
       FROM wc_fills f
      WHERE f.external_account_id = $1
        AND f.redis_message_id ~ '^[0-9]+-[0-9]+$'
        AND ROW(
              split_part(f.redis_message_id, '-', 1)::numeric,
              split_part(f.redis_message_id, '-', 2)::numeric
            ) > ROW($2::numeric, $3::numeric)
        AND ROW(
              split_part(f.redis_message_id, '-', 1)::numeric,
              split_part(f.redis_message_id, '-', 2)::numeric
            ) <= ROW($4::numeric, $5::numeric)
      ORDER BY split_part(f.redis_message_id, '-', 1)::numeric,
               split_part(f.redis_message_id, '-', 2)::numeric,
               f.id
      LIMIT $6`,
    [
      input.externalAccountId,
      start[0],
      start[1],
      end[0],
      end[1],
      SUPPORT_WC_FILL_LEDGER_LIMIT,
    ],
  )
  return rows.map((row) => ({
    externalAccountId: String(row.external_account_id),
    redisMessageId: row.redis_message_id == null ? null : String(row.redis_message_id),
    fillId: row.fill_id == null ? null : String(row.fill_id),
    providerTradeId: row.provider_trade_id == null ? null : String(row.provider_trade_id),
    movementType: row.movement_type == null ? null : String(row.movement_type),
    movementQuantity: finiteOrNull(row.movement_quantity),
    orderQuantity: finiteOrNull(row.order_quantity),
    executionTimeVerified: row.execution_time_verified === true,
    fillTime: row.fill_time instanceof Date
      ? row.fill_time.toISOString()
      : String(row.fill_time ?? ''),
    symbol: row.symbol == null ? null : String(row.symbol),
  }))
}

export interface SupportWealthchartsEvidenceIntegrity {
  invalidSnapshotCount: number
  preAddedSnapshotCount: number
  postPrefixSnapshotCount: number
  invalidFillCount: number
  preAddedFillCount: number
  postPrefixFillCount: number
  quarantineGapCount: number
}

export interface SupportWealthchartsEvidenceDelta {
  snapshotCount: number
  fillCount: number
  quarantineGapCount: number
}

export async function getSupportWealthchartsReactivationEvidenceDelta(input: {
  externalAccountId: string
  startExclusiveCursor: string
  endInclusiveCursor: string
}): Promise<SupportWealthchartsEvidenceDelta> {
  const start = parseCursor(input.startExclusiveCursor)
  const end = parseCursor(input.endInclusiveCursor)
  if (
    !input.externalAccountId.trim()
    || !start
    || !end
    || compareParsedCursors(start, end) >= 0
  ) {
    throw new Error('complete reactivation delta bounds are required')
  }
  const { rows } = await sql.query<Record<string, string | number>>(
    `SELECT
       (SELECT COUNT(*)::int FROM wc_account_snapshots s
         WHERE s.external_account_id = $1
           AND s.raw_payload IS NOT NULL
           AND (
             s.redis_message_id IS NULL
             OR s.redis_message_id !~ '^[0-9]+-[0-9]+$'
             OR (
               ROW(split_part(s.redis_message_id, '-', 1)::numeric,
                   split_part(s.redis_message_id, '-', 2)::numeric)
                 > ROW($2::numeric, $3::numeric)
               AND ROW(split_part(s.redis_message_id, '-', 1)::numeric,
                       split_part(s.redis_message_id, '-', 2)::numeric)
                     <= ROW($4::numeric, $5::numeric)
             )
           )) AS snapshot_count,
       (SELECT COUNT(*)::int FROM wc_fills f
         WHERE f.external_account_id = $1
           AND (
             f.redis_message_id IS NULL
             OR f.redis_message_id !~ '^[0-9]+-[0-9]+$'
             OR (
               ROW(split_part(f.redis_message_id, '-', 1)::numeric,
                   split_part(f.redis_message_id, '-', 2)::numeric)
                 > ROW($2::numeric, $3::numeric)
               AND ROW(split_part(f.redis_message_id, '-', 1)::numeric,
                       split_part(f.redis_message_id, '-', 2)::numeric)
                     <= ROW($4::numeric, $5::numeric)
             )
           )) AS fill_count,
       (SELECT COUNT(*)::int FROM wc_stream_quarantine q
         WHERE (q.external_account_id = $1
                OR q.external_account_id IS NULL
                OR BTRIM(q.external_account_id) = '')
           AND (q.resolved_at IS NULL OR q.resolution = 'dismissed')
           AND (
             (q.redis_message_id ~ '^[0-9]+-[0-9]+$'
              AND ROW(split_part(q.redis_message_id, '-', 1)::numeric,
                      split_part(q.redis_message_id, '-', 2)::numeric)
                    > ROW($2::numeric, $3::numeric)
              AND ROW(split_part(q.redis_message_id, '-', 1)::numeric,
                      split_part(q.redis_message_id, '-', 2)::numeric)
                    <= ROW($4::numeric, $5::numeric))
             OR q.redis_message_id IS NULL
             OR q.redis_message_id !~ '^[0-9]+-[0-9]+$'
           )) AS quarantine_gap_count`,
    [input.externalAccountId, start[0], start[1], end[0], end[1]],
  )
  const row = rows[0] ?? {}
  const count = (key: string): number => {
    const value = Number(row[key])
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`unreadable WealthCharts delta count: ${key}`)
    }
    return value
  }
  return {
    snapshotCount: count('snapshot_count'),
    fillCount: count('fill_count'),
    quarantineGapCount: count('quarantine_gap_count'),
  }
}

export async function getSupportWealthchartsReactivationEvidenceIntegrity(input: {
  externalAccountId: string
  startCursor: string
  endCursor: string
  accountAddedObservedAt: string
}): Promise<SupportWealthchartsEvidenceIntegrity> {
  const start = parseCursor(input.startCursor)
  const end = parseCursor(input.endCursor)
  if (
    !input.externalAccountId.trim()
    || !start
    || !end
    || !Number.isFinite(Date.parse(input.accountAddedObservedAt))
  ) {
    throw new Error('complete reactivation evidence-integrity bounds are required')
  }
  const { rows } = await sql.query<Record<string, string | number>>(
    `SELECT
       (SELECT COUNT(*)::int FROM wc_account_snapshots s
         WHERE s.external_account_id = $1
           AND s.raw_payload IS NOT NULL
           AND (s.redis_message_id IS NULL
                OR s.redis_message_id !~ '^[0-9]+-[0-9]+$')) AS invalid_snapshot_count,
       (SELECT COUNT(*)::int FROM wc_account_snapshots s
         WHERE s.external_account_id = $1
           AND s.raw_payload IS NOT NULL
           AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'
           AND ROW(split_part(s.redis_message_id, '-', 1)::numeric,
                   split_part(s.redis_message_id, '-', 2)::numeric)
                 < ROW($2::numeric, $3::numeric)) AS pre_added_snapshot_count,
       (SELECT COUNT(*)::int FROM wc_account_snapshots s
         WHERE s.external_account_id = $1
           AND s.raw_payload IS NOT NULL
           AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'
           AND ROW(split_part(s.redis_message_id, '-', 1)::numeric,
                   split_part(s.redis_message_id, '-', 2)::numeric)
                 > ROW($4::numeric, $5::numeric)) AS post_prefix_snapshot_count,
       (SELECT COUNT(*)::int FROM wc_fills f
         WHERE f.external_account_id = $1
           AND (f.redis_message_id IS NULL
                OR f.redis_message_id !~ '^[0-9]+-[0-9]+$')) AS invalid_fill_count,
       (SELECT COUNT(*)::int FROM wc_fills f
         WHERE f.external_account_id = $1
           AND f.redis_message_id ~ '^[0-9]+-[0-9]+$'
           AND ROW(split_part(f.redis_message_id, '-', 1)::numeric,
                   split_part(f.redis_message_id, '-', 2)::numeric)
                <= ROW($2::numeric, $3::numeric)) AS pre_added_fill_count,
       (SELECT COUNT(*)::int FROM wc_fills f
         WHERE f.external_account_id = $1
           AND f.redis_message_id ~ '^[0-9]+-[0-9]+$'
           AND ROW(split_part(f.redis_message_id, '-', 1)::numeric,
                   split_part(f.redis_message_id, '-', 2)::numeric)
                 > ROW($4::numeric, $5::numeric)) AS post_prefix_fill_count,
       (SELECT COUNT(*)::int FROM wc_stream_quarantine q
         WHERE (q.external_account_id = $1
                OR q.external_account_id IS NULL
                OR BTRIM(q.external_account_id) = '')
           AND (q.resolved_at IS NULL OR q.resolution = 'dismissed')
           AND (
             (q.redis_message_id ~ '^[0-9]+-[0-9]+$'
              AND ROW(split_part(q.redis_message_id, '-', 1)::numeric,
                      split_part(q.redis_message_id, '-', 2)::numeric)
                    > ROW($2::numeric, $3::numeric))
             OR ((q.redis_message_id IS NULL
                  OR q.redis_message_id !~ '^[0-9]+-[0-9]+$')
                 AND q.observed_at >= $6::timestamptz)
             OR (q.external_account_id = $1
                 AND q.redis_message_id ~ '^[0-9]+-[0-9]+$'
                 AND ROW(split_part(q.redis_message_id, '-', 1)::numeric,
                         split_part(q.redis_message_id, '-', 2)::numeric)
                       <= ROW($2::numeric, $3::numeric))
           )) AS quarantine_gap_count`,
    [
      input.externalAccountId,
      start[0],
      start[1],
      end[0],
      end[1],
      input.accountAddedObservedAt,
    ],
  )
  const row = rows[0] ?? {}
  const readCount = (key: string): number => {
    const count = Number(row[key])
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`unreadable WealthCharts evidence count: ${key}`)
    }
    return count
  }
  return {
    invalidSnapshotCount: readCount('invalid_snapshot_count'),
    preAddedSnapshotCount: readCount('pre_added_snapshot_count'),
    postPrefixSnapshotCount: readCount('post_prefix_snapshot_count'),
    invalidFillCount: readCount('invalid_fill_count'),
    preAddedFillCount: readCount('pre_added_fill_count'),
    postPrefixFillCount: readCount('post_prefix_fill_count'),
    quarantineGapCount: readCount('quarantine_gap_count'),
  }
}

export async function getSupportWealthchartsReactivationRiskFrame(
  externalAccountId: string,
  endInclusiveCursor: string,
): Promise<SupportWealthchartsRiskFrame | null> {
  if (!externalAccountId) throw new Error('externalAccountId is required')
  const cursorMatch = /^([0-9]+)-([0-9]+)$/.exec(endInclusiveCursor.trim())
  if (!cursorMatch) throw new Error('valid endInclusiveCursor is required')
  const { rows } = await sql.query<{
    redis_message_id: string
    observed_at: string | Date
    balance: string | number | null
    equity: string | number | null
    liquidation_threshold: string | number | null
    provider_payload_present: boolean
  }>(
    `SELECT s.redis_message_id,
            s.observed_at,
            CASE
              WHEN s.raw_payload->>'current' ~ '^-?[0-9]+(\\.[0-9]+)?$'
              THEN (s.raw_payload->>'current')::numeric
              ELSE NULL
            END AS balance,
            CASE
              WHEN s.raw_payload->>'available' ~ '^-?[0-9]+(\\.[0-9]+)?$'
              THEN (s.raw_payload->>'available')::numeric
              ELSE NULL
            END AS equity,
            (s.raw_payload IS NOT NULL) AS provider_payload_present,
            CASE
              WHEN s.raw_payload->'prop'->>'daily_calculated_threshold'
                   ~ '^-?[0-9]+(\\.[0-9]+)?$'
              THEN (s.raw_payload->'prop'->>'daily_calculated_threshold')::numeric
              ELSE NULL
            END AS liquidation_threshold
       FROM wc_account_snapshots s
      WHERE s.external_account_id = $1

        AND s.raw_payload IS NOT NULL
        AND LOWER(split_part(COALESCE(s.raw_payload->>'cmd', ''), ':', 1))
              IN ('balance', 'balances')
        AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'
        AND ROW(
              split_part(s.redis_message_id, '-', 1)::numeric,
              split_part(s.redis_message_id, '-', 2)::numeric
            ) <= ROW($2::numeric, $3::numeric)

        AND s.raw_payload->>'current' ~ '^-?[0-9]+(\\.[0-9]+)?$'
        AND s.raw_payload->>'available' ~ '^-?[0-9]+(\\.[0-9]+)?$'
        AND s.raw_payload->'prop'->>'daily_calculated_threshold'
              ~ '^-?[0-9]+(\\.[0-9]+)?$'
      ORDER BY split_part(s.redis_message_id, '-', 1)::numeric DESC,
               split_part(s.redis_message_id, '-', 2)::numeric DESC,
               s.id DESC
      LIMIT 1`,
    [externalAccountId, cursorMatch[1], cursorMatch[2]],
  )
  const row = rows[0]
  if (!row) return null
  return {
    redisMessageId: String(row.redis_message_id ?? ''),
    observedAt: row.observed_at instanceof Date
      ? row.observed_at.toISOString()
      : String(row.observed_at ?? ''),
    balance: finiteOrNull(row.balance),
    equity: finiteOrNull(row.equity),
    liquidationThreshold: finiteOrNull(row.liquidation_threshold),
    providerPayloadPresent: row.provider_payload_present === true,
  }
}

export interface SupportWealthchartsReactivationRiskHistory {
  ambiguousTerminalArtifactCount: number
  hardTerminalEventCount: number
  breachedFrameCount: number
  unassessableBalanceFrameCount: number
  postFrameSnapshotCount: number
}

export async function getSupportWealthchartsReactivationRiskHistory(input: {
  externalAccountId: string
  startExclusiveCursor: string
  frameCursor: string
  endInclusiveCursor: string
}): Promise<SupportWealthchartsReactivationRiskHistory> {
  const parse = (value: string): [string, string] | null => {
    const match = /^([0-9]+)-([0-9]+)$/.exec(value.trim())
    return match ? [match[1], match[2]] : null
  }
  const start = parse(input.startExclusiveCursor)
  const frame = parse(input.frameCursor)
  const end = parse(input.endInclusiveCursor)
  if (!input.externalAccountId.trim() || !start || !frame || !end) {
    throw new Error('complete cursor-bounded risk history identity is required')
  }
  const { rows } = await sql.query<{
    ambiguous_terminal_artifact_count: string | number
    hard_terminal_event_count: string | number
    breached_frame_count: string | number
    unassessable_balance_frame_count: string | number
    post_frame_snapshot_count: string | number
  }>(
    `SELECT
       COUNT(*) FILTER (
         WHERE s.balance IS NULL
           AND (
             REGEXP_REPLACE(LOWER(COALESCE(s.wc_status, '')), '[^a-z0-9]', '', 'g')
               IN ('blown', 'blownup')
             OR REGEXP_REPLACE(
                  LOWER(COALESCE(s.raw_payload->>'event', '')),
                  '[^a-z0-9]', '', 'g'
                ) IN ('blown', 'blownup')
           )
       )::int AS ambiguous_terminal_artifact_count,
       COUNT(*) FILTER (
         WHERE (
           REGEXP_REPLACE(LOWER(COALESCE(s.wc_status, '')), '[^a-z0-9]', '', 'g')
             IN ('liquidated', 'liquidation', 'challengefailed', 'failed', 'breached')
           OR REGEXP_REPLACE(
                LOWER(COALESCE(s.raw_payload->>'event', '')),
                '[^a-z0-9]', '', 'g'
              ) IN ('liquidated', 'liquidation', 'challengefailed', 'failed', 'breached')
           OR (
             s.balance IS NOT NULL
             AND (
               REGEXP_REPLACE(LOWER(COALESCE(s.wc_status, '')), '[^a-z0-9]', '', 'g')
                 IN ('blown', 'blownup')
               OR REGEXP_REPLACE(
                    LOWER(COALESCE(s.raw_payload->>'event', '')),
                    '[^a-z0-9]', '', 'g'
                  ) IN ('blown', 'blownup')
             )
           )
         )
       )::int AS hard_terminal_event_count,
       COUNT(*) FILTER (
         WHERE LOWER(split_part(COALESCE(s.raw_payload->>'cmd', ''), ':', 1))
                 IN ('balance', 'balances')
           AND CASE
                 WHEN s.raw_payload->>'current' ~ '^-?[0-9]+(\\.[0-9]+)?$'
                  AND s.raw_payload->>'available' ~ '^-?[0-9]+(\\.[0-9]+)?$'
                  AND s.raw_payload->'prop'->>'daily_calculated_threshold'
                        ~ '^-?[0-9]+(\\.[0-9]+)?$'
                 THEN LEAST(
                        (s.raw_payload->>'current')::numeric,
                        (s.raw_payload->>'available')::numeric
                      ) <= (s.raw_payload->'prop'->>'daily_calculated_threshold')::numeric
                 ELSE FALSE
               END
       )::int AS breached_frame_count,
       COUNT(*) FILTER (
         WHERE LOWER(split_part(COALESCE(s.raw_payload->>'cmd', ''), ':', 1))
                 IN ('balance', 'balances')
           AND CASE
                 WHEN s.raw_payload->>'current' ~ '^-?[0-9]+(\\.[0-9]+)?$'
                  AND s.raw_payload->>'available' ~ '^-?[0-9]+(\\.[0-9]+)?$'
                  AND s.raw_payload->'prop'->>'daily_calculated_threshold'
                        ~ '^-?[0-9]+(\\.[0-9]+)?$'
                 THEN FALSE
                 ELSE TRUE
               END
       )::int AS unassessable_balance_frame_count,
       COUNT(*) FILTER (
         WHERE ROW(
                 split_part(s.redis_message_id, '-', 1)::numeric,
                 split_part(s.redis_message_id, '-', 2)::numeric
               ) > ROW($4::numeric, $5::numeric)
       )::int AS post_frame_snapshot_count
       FROM wc_account_snapshots s
      WHERE s.external_account_id = $1
        AND s.raw_payload IS NOT NULL
        AND s.redis_message_id ~ '^[0-9]+-[0-9]+$'
        AND ROW(
              split_part(s.redis_message_id, '-', 1)::numeric,
              split_part(s.redis_message_id, '-', 2)::numeric
            ) > ROW($2::numeric, $3::numeric)
        AND ROW(
              split_part(s.redis_message_id, '-', 1)::numeric,
              split_part(s.redis_message_id, '-', 2)::numeric
            ) <= ROW($6::numeric, $7::numeric)`,
    [
      input.externalAccountId,
      start[0],
      start[1],
      frame[0],
      frame[1],
      end[0],
      end[1],
    ],
  )
  const ambiguousTerminalArtifactCount = Number(
    rows[0]?.ambiguous_terminal_artifact_count,
  )
  const hardTerminalEventCount = Number(rows[0]?.hard_terminal_event_count)
  const breachedFrameCount = Number(rows[0]?.breached_frame_count)
  const unassessableBalanceFrameCount = Number(
    rows[0]?.unassessable_balance_frame_count,
  )
  const postFrameSnapshotCount = Number(rows[0]?.post_frame_snapshot_count)
  if (
    !Number.isInteger(ambiguousTerminalArtifactCount)
    || ambiguousTerminalArtifactCount < 0
    || !Number.isInteger(hardTerminalEventCount)
    || hardTerminalEventCount < 0
    || !Number.isInteger(breachedFrameCount)
    || breachedFrameCount < 0
    || !Number.isInteger(unassessableBalanceFrameCount)
    || unassessableBalanceFrameCount < 0
    || !Number.isInteger(postFrameSnapshotCount)
    || postFrameSnapshotCount < 0
  ) {
    throw new Error('unreadable WealthCharts risk history count')
  }
  return {
    ambiguousTerminalArtifactCount,
    hardTerminalEventCount,
    breachedFrameCount,
    unassessableBalanceFrameCount,
    postFrameSnapshotCount,
  }
}

export type SupportWealthchartsReactivationLeaseResult<T> =
  WealthchartsAccountMutationLeaseResult<T>

export async function withSupportWealthchartsReactivationLease<T>(
  vendorAccountId: string,
  work: () => Promise<T>,
): Promise<SupportWealthchartsReactivationLeaseResult<T>> {
  return tryWithWealthchartsAccountMutationLease(vendorAccountId, work)
}

const SUPPORT_WC_REACTIVATION_INTENT_PREFIX =
  'wc_reactivation_enable_intent:v1'
const SUPPORT_WC_REACTIVATION_INTENT_MARKER =
  `${SUPPORT_WC_REACTIVATION_INTENT_PREFIX}:`

export interface SupportWealthchartsReactivationIntent {
  accountType: 'evaluation' | 'funded'
  reactivationStatus: 'active' | 'awaiting_agreement'
  balanceCents: number
  equityCents: number
  liquidationFloorCents: number
}

function exactMoneyCents(value: number): number {
  const cents = Math.round(value * 100)
  if (!Number.isFinite(value) || !Number.isSafeInteger(cents)) {
    throw new Error('finite reactivation evidence money is required')
  }
  return cents
}

export function supportWealthchartsReactivationIntentToken(input: {
  accountType: 'evaluation' | 'funded'
  reactivationStatus: 'active' | 'awaiting_agreement'
  balance: number
  equity: number
  liquidationFloor: number
}): string {
  return [
    SUPPORT_WC_REACTIVATION_INTENT_PREFIX,
    input.accountType,
    input.reactivationStatus,
    exactMoneyCents(input.balance),
    exactMoneyCents(input.equity),
    exactMoneyCents(input.liquidationFloor),
  ].join(':')
}

export function parseSupportWealthchartsReactivationIntentToken(
  value: string | null | undefined,
): SupportWealthchartsReactivationIntent | null {
  const match = /^wc_reactivation_enable_intent:v1:(evaluation|funded):(active|awaiting_agreement):(-?[0-9]+):(-?[0-9]+):(-?[0-9]+)$/.exec(
    String(value ?? '').trim(),
  )
  if (!match) return null
  const balanceCents = Number(match[3])
  const equityCents = Number(match[4])
  const liquidationFloorCents = Number(match[5])
  if (
    !Number.isSafeInteger(balanceCents)
    || !Number.isSafeInteger(equityCents)
    || !Number.isSafeInteger(liquidationFloorCents)
  ) return null
  return {
    accountType: match[1] as 'evaluation' | 'funded',
    reactivationStatus: match[2] as 'active' | 'awaiting_agreement',
    balanceCents,
    equityCents,
    liquidationFloorCents,
  }
}

export async function markSupportWealthchartsReactivationVendorIntentExact(input: {
  id: string
  actorUserId: string
  actorEmail: string | null
  userId: string
  accountId: string
  externalAccountId: string
  externalUserId: string
  evidenceCursor: string
  attestationText: string
  intentToken: string
}): Promise<boolean> {
  if (!parseSupportWealthchartsReactivationIntentToken(input.intentToken)) {
    throw new Error('valid WealthCharts reactivation intent is required')
  }
  const { rows } = await sql.query<{ id: string }>(
    `UPDATE support_account_action_attestations att
        SET outcome = $10
      WHERE att.id = $1
        AND att.action = 'support.wc_account_reactivate'
        AND att.actor_user_id = $2
        AND att.actor_email IS NOT DISTINCT FROM $3::text
        AND att.target_user_id = $4
        AND att.target_account_id = $5
        AND att.external_account_id = $6
        AND att.external_user_id = $7
        AND att.evidence_cursor = $8
        AND att.attestation_text = $9
        AND att.state = 'claimed'
        AND att.outcome IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM support_account_action_attestations other
           WHERE other.action = 'support.wc_account_reactivate'
             AND other.target_account_id = att.target_account_id
             AND other.id <> att.id
             AND other.state = 'claimed'
             AND LEFT(COALESCE(other.outcome, ''), ${SUPPORT_WC_REACTIVATION_INTENT_MARKER.length})
                   = '${SUPPORT_WC_REACTIVATION_INTENT_MARKER}'
        )
      RETURNING att.id`,
    [
      input.id,
      input.actorUserId,
      input.actorEmail,
      input.userId,
      input.accountId,
      input.externalAccountId,
      input.externalUserId,
      input.evidenceCursor,
      input.attestationText,
      input.intentToken,
    ],
  )
  return rows.length === 1
}

export interface SupportWealthchartsPendingReactivationIntent {
  id: string
  actorUserId: string
  actorEmail: string | null
  userId: string
  accountId: string
  externalAccountId: string
  externalUserId: string
  evidenceCursor: string
  attestationText: string
  intentToken: string
  intent: SupportWealthchartsReactivationIntent | null
  createdAt: string
}

function mapPendingReactivationIntent(
  row: Record<string, unknown>,
): SupportWealthchartsPendingReactivationIntent {
  const intentToken = String(row.outcome ?? '')
  return {
    id: String(row.id ?? ''),
    actorUserId: String(row.actor_user_id ?? ''),
    actorEmail: row.actor_email == null ? null : String(row.actor_email),
    userId: String(row.target_user_id ?? ''),
    accountId: String(row.target_account_id ?? ''),
    externalAccountId: String(row.external_account_id ?? ''),
    externalUserId: String(row.external_user_id ?? ''),
    evidenceCursor: String(row.evidence_cursor ?? ''),
    attestationText: String(row.attestation_text ?? ''),
    intentToken,
    intent: parseSupportWealthchartsReactivationIntentToken(intentToken),
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : String(row.created_at ?? ''),
  }
}

const PENDING_REACTIVATION_INTENT_COLUMNS = `
  id, actor_user_id, actor_email, target_user_id, target_account_id,
  external_account_id, external_user_id, evidence_cursor,
  attestation_text, outcome, created_at`

export async function getSupportWealthchartsPendingReactivationIntentForAccount(
  accountId: string,
): Promise<SupportWealthchartsPendingReactivationIntent | null> {
  const { rows } = await sql.query<Record<string, unknown>>(
    `SELECT ${PENDING_REACTIVATION_INTENT_COLUMNS}
       FROM support_account_action_attestations
      WHERE action = 'support.wc_account_reactivate'
        AND target_account_id = $1
        AND state = 'claimed'
        AND LEFT(COALESCE(outcome, ''), ${SUPPORT_WC_REACTIVATION_INTENT_MARKER.length})
              = '${SUPPORT_WC_REACTIVATION_INTENT_MARKER}'
      ORDER BY created_at, id
      LIMIT 1`,
    [accountId],
  )
  return rows[0] ? mapPendingReactivationIntent(rows[0]) : null
}

export async function listSupportWealthchartsPendingReactivationIntents(
  limit = 25,
): Promise<SupportWealthchartsPendingReactivationIntent[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)))
  const { rows } = await sql.query<Record<string, unknown>>(
    `WITH candidates AS MATERIALIZED (
       SELECT id
         FROM support_account_action_attestations
        WHERE action = 'support.wc_account_reactivate'
          AND state = 'claimed'
          AND LEFT(COALESCE(outcome, ''), ${SUPPORT_WC_REACTIVATION_INTENT_MARKER.length})
                = '${SUPPORT_WC_REACTIVATION_INTENT_MARKER}'

        ORDER BY recovery_attempted_at ASC NULLS FIRST, created_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT $1
     )
     UPDATE support_account_action_attestations att
        SET recovery_attempted_at = NOW()
       FROM candidates c
      WHERE att.id = c.id
      RETURNING att.id,
                att.actor_user_id,
                att.actor_email,
                att.target_user_id,
                att.target_account_id,
                att.external_account_id,
                att.external_user_id,
                att.evidence_cursor,
                att.attestation_text,
                att.outcome,
                att.created_at`,
    [safeLimit],
  )
  return rows.map(mapPendingReactivationIntent)
}

export async function reactivateSupportWealthchartsAccountExact(input: {
  accountId: string
  userId: string
  externalAccountId: string
  externalUserId: string
  accountType: 'evaluation' | 'funded'
  reactivationStatus: 'active' | 'awaiting_agreement'
  actorUserId: string
  actorEmail: string | null
  attestationId: string
  evidenceCursor: string
  attestationText: string
  intentToken: string
}): Promise<boolean> {
  const { rows } = await sql.query<{ id: string }>(
    `WITH authority AS MATERIALIZED (
       SELECT att.id
         FROM support_account_action_attestations att
        WHERE att.id = $9
          AND att.action = 'support.wc_account_reactivate'
          AND att.actor_user_id = $7
          AND att.actor_email IS NOT DISTINCT FROM $8::text
          AND att.target_user_id = $2
          AND att.target_account_id = $1
          AND att.external_account_id = $3
          AND att.external_user_id = $4
          AND att.evidence_cursor = $10
          AND att.attestation_text = $11
          AND att.outcome = $12
          AND att.state = 'claimed'
        FOR UPDATE
     ), activated AS (
       UPDATE accounts
        SET status = $6,
            admin_reactivated_at = NOW(),
            updated_at = NOW()
       WHERE id = $1
        AND user_id = $2
        AND provider = 'wealthcharts'
        AND external_account_id = $3
        AND volumetrica_account_id = 'wealthcharts:' || $3
        AND external_user_id = $4
        AND external_user_id = LEFT('pf-' || user_id, 64)
        AND status = 'disabled'
        AND inactivity_closed_at IS NULL
        AND account_type = $5
        AND COALESCE(provisioning_status, 'completed') = 'completed'
        AND EXISTS (SELECT 1 FROM authority)

        AND refunded_at IS NULL
        AND failed_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM lifecycle_event_log lifecycle_guard
           WHERE lifecycle_guard.account_id = accounts.id
             AND lifecycle_guard.event_type IN
                 ('eval_expired', 'eval_failed', 'funded_breached')
        )
        AND NOT EXISTS (
          SELECT 1 FROM payout_requests payout_guard
           WHERE payout_guard.account_id = accounts.id
             AND payout_guard.user_id = accounts.user_id
             AND LOWER(COALESCE(payout_guard.status, '')) NOT IN
                 ('paid','completed','rejected','cancelled','canceled','denied','failed')
        )
        AND NOT (
          account_type = 'evaluation'
          AND (
            EXISTS (
              SELECT 1 FROM lifecycle_event_log pass_guard
               WHERE pass_guard.account_id = accounts.id
                 AND pass_guard.event_type IN ('eval_passed', 'awaiting_activation')
            )
            OR EXISTS (
              SELECT 1 FROM activation_invoices activation_guard
               WHERE activation_guard.eval_account_id = accounts.id
            )
            OR EXISTS (
              SELECT 1 FROM accounts funded_child_guard
               WHERE funded_child_guard.funded_eval_account_id = accounts.id
                 AND funded_child_guard.account_type = 'funded'
            )
            OR EXISTS (
              SELECT 1 FROM provisioning_queue activation_task_guard
               WHERE activation_task_guard.account_id = accounts.id
                 AND activation_task_guard.task_type = 'activation_funded'
            )
          )
        )
        AND EXISTS (
          SELECT 1 FROM users owner_guard
           WHERE owner_guard.id = accounts.user_id
             AND owner_guard.case_frozen_at IS NULL
             AND COALESCE(owner_guard.purchase_blocked, FALSE) = FALSE
             AND COALESCE(owner_guard.awareness_flag, FALSE) = FALSE
        )
        AND NOT EXISTS (
          SELECT 1 FROM instasettle_orders standing_guard
           WHERE standing_guard.user_id = accounts.user_id
             AND (
               LOWER(COALESCE(standing_guard.status, '')) = 'chargeback'
               OR (
                 LOWER(COALESCE(standing_guard.status, '')) = 'refunded'
                 AND standing_guard.fraud_signal_cleared_at IS NULL
               )
             )
        )

        AND (
          $5::text = 'evaluation'
          OR $6::text = 'awaiting_agreement'
          OR EXISTS (
            SELECT 1 FROM account_agreements agreement_guard
             WHERE agreement_guard.user_id = accounts.user_id
               AND agreement_guard.signature_matched_holder IS TRUE
               AND (
                 agreement_guard.account_id = accounts.id
                 OR (
                   accounts.funded_eval_account_id IS NOT NULL
                   AND agreement_guard.account_id = accounts.funded_eval_account_id
                 )
               )
          )
          OR COALESCE(accounts.split_basis_at, accounts.created_at)
               < '2026-06-07T18:00:00-07:00'::timestamptz
        )
      RETURNING id
     ), consumed AS (
       UPDATE support_account_action_attestations att
          SET state = 'applied',
              outcome = $12 || ':applied',
              completed_at = NOW()
         FROM activated
        WHERE att.id = $9
          AND att.state = 'claimed'
      RETURNING activated.id
     )
     SELECT id FROM consumed`,
    [
      input.accountId,
      input.userId,
      input.externalAccountId,
      input.externalUserId,
      input.accountType,
      input.reactivationStatus,
      input.actorUserId,
      input.actorEmail,
      input.attestationId,
      input.evidenceCursor,
      input.attestationText,
      input.intentToken,
    ],
  )
  return rows.length === 1
}

export type SupportWealthchartsReactivationState =
  | { kind: 'missing' }
  | { kind: 'identity_changed'; status: string | null }
  | { kind: 'matching'; status: string }

export async function readSupportWealthchartsReactivationStateExact(input: {
  accountId: string
  userId: string
  externalAccountId: string
  externalUserId: string
}): Promise<SupportWealthchartsReactivationState> {
  const { rows } = await sql.query<{
    user_id: string
    provider: string | null
    volumetrica_account_id: string | null
    external_account_id: string | null
    external_user_id: string | null
    status: string | null
  }>(
    `SELECT user_id, provider, volumetrica_account_id,
            external_account_id, external_user_id, status
       FROM accounts
      WHERE id = $1
      LIMIT 1`,
    [input.accountId],
  )
  const row = rows[0]
  if (!row) return { kind: 'missing' }
  const matches =
    row.user_id === input.userId
    && row.provider === 'wealthcharts'
    && row.volumetrica_account_id === `wealthcharts:${input.externalAccountId}`
    && row.external_account_id === input.externalAccountId
    && row.external_user_id === input.externalUserId
  if (!matches) {
    return { kind: 'identity_changed', status: row.status == null ? null : String(row.status) }
  }
  return { kind: 'matching', status: String(row.status ?? '') }
}

export type SupportWealthchartsReactivationAttestationState =
  | 'claimed'
  | 'applied'
  | 'denied'
  | 'failed'

export async function readSupportWealthchartsReactivationAttestationStateExact(input: {
  id: string
  actorUserId: string
  actorEmail: string | null
  userId: string
  accountId: string
  externalAccountId: string
  externalUserId: string
  evidenceCursor: string
  attestationText: string
}): Promise<SupportWealthchartsReactivationAttestationState | null> {
  const { rows } = await sql.query<{ state: string }>(
    `SELECT state
       FROM support_account_action_attestations
      WHERE id = $1
        AND action = 'support.wc_account_reactivate'
        AND actor_user_id = $2
        AND actor_email IS NOT DISTINCT FROM $3::text
        AND target_user_id = $4
        AND target_account_id = $5
        AND external_account_id = $6
        AND external_user_id = $7
        AND evidence_cursor = $8
        AND attestation_text = $9
      LIMIT 1`,
    [
      input.id,
      input.actorUserId,
      input.actorEmail,
      input.userId,
      input.accountId,
      input.externalAccountId,
      input.externalUserId,
      input.evidenceCursor,
      input.attestationText,
    ],
  )
  const state = String(rows[0]?.state ?? '')
  return state === 'claimed'
    || state === 'applied'
    || state === 'denied'
    || state === 'failed'
    ? state
    : null
}

export interface SupportWealthchartsReactivationGuards {
  refunded: boolean
  evaluationExpired: boolean
  terminalFailure: boolean
  payoutInFlight: boolean
  nonTradingLifecycle: boolean
  inactivityClosed: boolean

  agreementCovered: boolean
}

export async function getSupportWealthchartsReactivationGuards(input: {
  accountId: string
  userId: string
}): Promise<SupportWealthchartsReactivationGuards> {
  const { rows } = await sql.query<{
    refunded: boolean
    evaluation_expired: boolean
    terminal_failure: boolean
    payout_in_flight: boolean
    non_trading_lifecycle: boolean
    inactivity_closed: boolean
    agreement_covered: boolean
  }>(
    `SELECT
       (a.refunded_at IS NOT NULL) AS refunded,
       (
         EXISTS (
           SELECT 1 FROM lifecycle_event_log le
            WHERE le.account_id = a.id AND le.event_type = 'eval_expired'
         )
       ) AS evaluation_expired,
       (
         a.failed_at IS NOT NULL
         OR EXISTS (
           SELECT 1 FROM lifecycle_event_log terminal
            WHERE terminal.account_id = a.id
              AND terminal.event_type IN ('eval_failed', 'funded_breached')
         )
       ) AS terminal_failure,
       EXISTS (
         SELECT 1 FROM payout_requests pr
          WHERE pr.account_id = a.id
            AND pr.user_id = a.user_id
            AND LOWER(COALESCE(pr.status, '')) NOT IN
                ('paid','completed','rejected','cancelled','canceled','denied','failed')
       ) AS payout_in_flight,
       (
         a.account_type NOT IN ('evaluation', 'funded')
         OR COALESCE(a.provisioning_status, 'completed') <> 'completed'
         OR (
           a.account_type = 'evaluation'
           AND (
             EXISTS (
               SELECT 1 FROM lifecycle_event_log pass_state
                WHERE pass_state.account_id = a.id
                  AND pass_state.event_type IN ('eval_passed', 'awaiting_activation')
             )
             OR EXISTS (
               SELECT 1 FROM activation_invoices activation_state
                WHERE activation_state.eval_account_id = a.id
             )
             OR EXISTS (
               SELECT 1 FROM accounts funded_child
                WHERE funded_child.funded_eval_account_id = a.id
                  AND funded_child.account_type = 'funded'
             )
             OR EXISTS (
               SELECT 1 FROM provisioning_queue activation_task
                WHERE activation_task.account_id = a.id
                  AND activation_task.task_type = 'activation_funded'
             )
           )
         )
       ) AS non_trading_lifecycle,
       (a.inactivity_closed_at IS NOT NULL) AS inactivity_closed,
       EXISTS (
         SELECT 1 FROM account_agreements aa
          WHERE aa.user_id = a.user_id
            AND aa.signature_matched_holder IS TRUE
            AND (
              aa.account_id = a.id
              OR (
                a.funded_eval_account_id IS NOT NULL
                AND aa.account_id = a.funded_eval_account_id
              )
            )
       ) AS agreement_covered
      FROM accounts a
     WHERE a.id = $1 AND a.user_id = $2
     LIMIT 1`,
    [input.accountId, input.userId],
  )
  const row = rows[0]
  if (!row) throw new Error('account changed while checking reactivation guards')
  return {
    refunded: row.refunded === true,
    evaluationExpired: row.evaluation_expired === true,
    terminalFailure: row.terminal_failure === true,
    payoutInFlight: row.payout_in_flight === true,
    nonTradingLifecycle: row.non_trading_lifecycle === true,
    inactivityClosed: row.inactivity_closed === true,
    agreementCovered: row.agreement_covered === true,
  }
}
