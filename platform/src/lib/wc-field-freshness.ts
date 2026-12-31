export const WC_FIELD_STALE_AFTER_MS = 24 * 60 * 60 * 1000
export const WC_ACTIVITY_PROPAGATION_GRACE_MS = 5 * 60 * 1000

export const WC_RESET_ORDER_TOLERANCE_MS = 60 * 1000

export type WcBalanceFreshnessState =
  | 'fresh'
  | 'idle'
  | 'awaiting_first_observation'
  | 'awaiting_activity'
  | 'awaiting_reset_observation'
  | 'awaiting_activity_observation'
  | 'missing_after_reset'
  | 'missing_after_activity'
  | 'predates_reset'
  | 'unconfirmed_reset_attempt'
  | 'lagging_activity'

export type WcThresholdFreshnessState =
  | 'fresh'
  | 'idle'
  | 'awaiting_activity'
  | 'awaiting_activity_after_reset'
  | 'awaiting_activity_observation'
  | 'missing_after_activity'
  | 'predates_reset_after_activity'
  | 'lagging_activity'

export type WcStatusFreshnessState =
  | 'fresh'
  | 'idle'
  | 'awaiting_first_observation'

export interface WcFieldFreshnessInput {
  now: Date
  accountCreatedAt: string | Date | null
  anyProviderObservedAt: string | Date | null
  balanceObservedAt: string | Date | null
  statusObservedAt: string | Date | null
  thresholdObservedAt: string | Date | null
  tradingActivityObservedAt: string | Date | null

  balanceResetObservedAt: string | Date | null

  balanceResetAttemptObservedAt: string | Date | null

  thresholdResetObservedAt: string | Date | null
}

export interface WcFieldFreshnessAssessment {
  balanceState: WcBalanceFreshnessState
  statusState: WcStatusFreshnessState
  thresholdState: WcThresholdFreshnessState
  needsAttention: boolean
  reasons: string[]
}

function millis(value: string | Date | null): number | null {
  if (value == null) return null
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function olderThan(nowMs: number, valueMs: number | null, ageMs: number): boolean {
  return valueMs != null && nowMs - valueMs > ageMs
}

export function classifyWcFieldFreshness(
  input: WcFieldFreshnessInput,
): WcFieldFreshnessAssessment {
  const nowMs = input.now.getTime()
  const createdMs = millis(input.accountCreatedAt)
  const anyProviderMs = millis(input.anyProviderObservedAt)
  const balanceMs = millis(input.balanceObservedAt)
  const statusMs = millis(input.statusObservedAt)
  const thresholdMs = millis(input.thresholdObservedAt)
  const activityMs = millis(input.tradingActivityObservedAt)
  const balanceResetMs = millis(input.balanceResetObservedAt)
  const balanceResetAttemptMs = millis(input.balanceResetAttemptObservedAt)
  const thresholdResetMs = millis(input.thresholdResetObservedAt)
  const reasons: string[] = []

  let balanceState: WcBalanceFreshnessState
  if (
    balanceResetAttemptMs != null
    && olderThan(nowMs, balanceResetAttemptMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)
  ) {

    balanceState = 'unconfirmed_reset_attempt'
    reasons.push('provider balance is unconfirmed after an ambiguous balance reset attempt')
  } else if (balanceMs == null) {
    if (balanceResetAttemptMs != null) {
      balanceState = 'awaiting_reset_observation'
    } else if (balanceResetMs != null) {
      if (olderThan(nowMs, balanceResetMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)) {
        balanceState = 'missing_after_reset'
        reasons.push('no provider balance observed after the balance reset attempt')
      } else {
        balanceState = 'awaiting_reset_observation'
      }
    } else if (activityMs != null) {
      if (olderThan(nowMs, activityMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)) {
        balanceState = 'missing_after_activity'
        reasons.push('no provider balance observed after trading activity')
      } else {
        balanceState = 'awaiting_activity_observation'
      }
    } else if (anyProviderMs != null || (
      createdMs != null && olderThan(nowMs, createdMs, WC_FIELD_STALE_AFTER_MS)
    )) {

      balanceState = 'awaiting_activity'
    } else {
      balanceState = 'awaiting_first_observation'
    }
  } else if (
    balanceResetAttemptMs != null
    && balanceResetAttemptMs - balanceMs > WC_RESET_ORDER_TOLERANCE_MS
  ) {
    balanceState = 'awaiting_reset_observation'
  } else if (
    balanceResetMs != null
    && balanceResetMs - balanceMs > WC_RESET_ORDER_TOLERANCE_MS
  ) {
    if (olderThan(nowMs, balanceResetMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)) {
      balanceState = 'predates_reset'
      reasons.push('latest provider balance predates the balance reset attempt')
    } else {
      balanceState = 'awaiting_reset_observation'
    }
  } else if (activityMs != null && activityMs > balanceMs) {
    if (olderThan(nowMs, activityMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)) {
      balanceState = 'lagging_activity'
      reasons.push('latest provider balance predates trading activity')
    } else {
      balanceState = 'awaiting_activity_observation'
    }
  } else if (olderThan(nowMs, balanceMs, WC_FIELD_STALE_AFTER_MS)) {

    balanceState = 'idle'
  } else {
    balanceState = 'fresh'
  }

  const statusState: WcStatusFreshnessState = statusMs == null
    ? 'awaiting_first_observation'
    : olderThan(nowMs, statusMs, WC_FIELD_STALE_AFTER_MS) ? 'idle' : 'fresh'

  const postResetActivity = activityMs != null
    && (thresholdResetMs == null || activityMs > thresholdResetMs)
  let thresholdState: WcThresholdFreshnessState
  if (thresholdMs == null) {
    if (postResetActivity && olderThan(nowMs, activityMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)) {
      thresholdState = 'missing_after_activity'
      reasons.push('no provider threshold observed after trading activity')
    } else if (postResetActivity) {
      thresholdState = 'awaiting_activity_observation'
    } else if (thresholdResetMs != null) {

      thresholdState = 'awaiting_activity_after_reset'
    } else {
      thresholdState = 'awaiting_activity'
    }
  } else if (
    thresholdResetMs != null
    && thresholdResetMs - thresholdMs > WC_RESET_ORDER_TOLERANCE_MS
  ) {
    if (postResetActivity && olderThan(nowMs, activityMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)) {
      thresholdState = 'predates_reset_after_activity'
      reasons.push('provider threshold still predates the reset after trading activity')
    } else if (postResetActivity) {
      thresholdState = 'awaiting_activity_observation'
    } else {
      thresholdState = 'awaiting_activity_after_reset'
    }
  } else if (activityMs != null && activityMs > thresholdMs) {
    if (olderThan(nowMs, activityMs, WC_ACTIVITY_PROPAGATION_GRACE_MS)) {
      thresholdState = 'lagging_activity'
      reasons.push('provider threshold predates later trading activity')
    } else {
      thresholdState = 'awaiting_activity_observation'
    }
  } else if (olderThan(nowMs, thresholdMs, WC_FIELD_STALE_AFTER_MS)) {
    thresholdState = 'idle'
  } else {
    thresholdState = 'fresh'
  }

  return {
    balanceState,
    statusState,
    thresholdState,
    needsAttention: reasons.length > 0,
    reasons,
  }
}

export const WC_FIELD_FRESHNESS_SELECT_SQL = `WITH snapshot_latest AS (
  SELECT external_account_id,
         MAX(observed_at) FILTER (
           WHERE redis_message_id ~ '^[0-9]+-[0-9]+$'
         ) AS any_provider_observed_at,
         MAX(observed_at) FILTER (
           WHERE redis_message_id ~ '^[0-9]+-[0-9]+$'
             AND balance IS NOT NULL
         ) AS balance_observed_at,
         MAX(observed_at) FILTER (
           WHERE redis_message_id ~ '^[0-9]+-[0-9]+$'
             AND wc_status IS NOT NULL
         ) AS status_observed_at,
         MAX(observed_at) FILTER (
           WHERE redis_message_id ~ '^[0-9]+-[0-9]+$'
             AND daily_pnl IS NOT NULL
         ) AS trading_balance_observed_at,
         MAX(observed_at) FILTER (
           WHERE redis_message_id ~ '^[0-9]+-[0-9]+$'
             AND balance IS NOT NULL
             AND raw_payload->'prop'->>'daily_calculated_threshold'
                 ~ '^-?[0-9]+([.][0-9]+)?$'
         ) AS threshold_observed_at
    FROM wc_account_snapshots
   GROUP BY external_account_id
), fill_latest AS (
  SELECT external_account_id,
         MAX(fill_time) FILTER (
           WHERE redis_message_id ~ '^[0-9]+-[0-9]+$'
         ) AS fill_observed_at
    FROM wc_fills
   GROUP BY external_account_id
), balance_reset_latest AS (
  SELECT pr.account_id,
         MAX(COALESCE(pr.wc_equity_reset_at, pr.wc_equity_reset_attempt_at))
           AS balance_reset_observed_at
    FROM payout_requests pr
    JOIN accounts reset_account ON reset_account.id = pr.account_id
   WHERE pr.wc_equity_reset_status IN ('submitted', 'v2_submitted')

     AND pr.wc_risk_reset_balance >= reset_account.account_size + 0.01
   GROUP BY pr.account_id
), balance_reset_attempt_latest AS (
  SELECT pr.account_id,
         MAX(pr.wc_equity_reset_attempt_at) AS balance_reset_attempt_observed_at
    FROM payout_requests pr
    JOIN accounts reset_account ON reset_account.id = pr.account_id
   WHERE pr.wc_equity_reset_status IN ('sending', 'v2_sending')
     AND pr.wc_equity_reset_attempt_at IS NOT NULL
     AND pr.wc_risk_reset_balance >= reset_account.account_size + 0.01
   GROUP BY pr.account_id
), threshold_reset_latest AS (
  SELECT pr.account_id, MAX(attempt.confirmed_at) AS threshold_reset_observed_at
    FROM payout_requests pr
    JOIN wc_payout_risk_reset_attempts attempt
      ON attempt.payout_request_id = pr.id
     AND attempt.generation = pr.wc_risk_reset_generation
   WHERE pr.wc_risk_reset_contract_version = 2
     AND pr.wc_risk_reset_status = 'v2_confirmed'
     AND attempt.contract_version = 2
     AND attempt.state = 'v2_confirmed'
     AND attempt.confirmation_status = 'v2_confirmed'
     AND attempt.confirmation_requirement = 'required'
     AND attempt.confirmed_at IS NOT NULL
   GROUP BY pr.account_id
)
SELECT a.id, a.external_account_id, a.account_type, a.account_size, a.created_at,
       u.email,
       s.any_provider_observed_at,
       s.balance_observed_at,
       s.status_observed_at,
       s.threshold_observed_at,
       s.trading_balance_observed_at,
       f.fill_observed_at,
       br.balance_reset_observed_at,
       bra.balance_reset_attempt_observed_at,
       tr.threshold_reset_observed_at
  FROM accounts a
  LEFT JOIN users u ON u.id = a.user_id
  LEFT JOIN snapshot_latest s ON s.external_account_id = a.external_account_id
  LEFT JOIN fill_latest f ON f.external_account_id = a.external_account_id
  LEFT JOIN balance_reset_latest br ON br.account_id = a.id
  LEFT JOIN balance_reset_attempt_latest bra ON bra.account_id = a.id
  LEFT JOIN threshold_reset_latest tr ON tr.account_id = a.id
 WHERE a.provider = 'wealthcharts'
   AND a.status IN ('active', 'passed', 'awaiting_activation')
   AND a.external_account_id IS NOT NULL
 ORDER BY a.created_at DESC`

export function isWcProviderStreamMessageId(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9]+-[0-9]+$/.test(value)
}

export function latestWcTradingActivityAt(row: Record<string, unknown>): string | Date | null {
  const balanceActivity = millis((row.trading_balance_observed_at as string | Date | null) ?? null)
  const fillActivity = millis((row.fill_observed_at as string | Date | null) ?? null)
  if (balanceActivity == null && fillActivity == null) return null
  return (fillActivity ?? Number.NEGATIVE_INFINITY) > (balanceActivity ?? Number.NEGATIVE_INFINITY)
    ? (row.fill_observed_at as string | Date)
    : (row.trading_balance_observed_at as string | Date)
}
