import { sql } from '@vercel/postgres'
import { payoutReadWriteQuery } from '@/lib/payout-write-db'
import {
  setPayoutAiEvalResult,
  setPayoutAiEvalPending,
  setPayoutAiEvalFailure,
  applyTerminalPayoutApproval,
  getUserById,
  getAccountById,
  getAccountsByUserId,
  getComplianceStrikeStats,
  recordComplianceWarning,
  userHasChargebackOrFraudFlag,
  mintConfirmedFraudActionCommand,
  markPendingFraudCommandAppliedForPayout,
  markPayoutActionCommandApplied,
  markPayoutActionCommandSuperseded,
  recordPayoutActionCommandError,
  type PayoutRequest,
  type PayoutActionCommand,
  type ComplianceWarning,
  type WarningType,
} from '@/lib/db'
import { logClaudeEvent } from '@/lib/claude-events'
import { recordPayoutTransition } from '@/lib/payoutEvents'
import {
  postEscalationAlert,
  postPayoutAutoApproveAlert,
  postPayoutAutoDenyAlert,
} from '@/lib/discord-bot-client'
import { loadBotConfig } from '@/lib/claude-config'
import {
  PAYOUT_EVALUATOR_REVISION,
  PAYOUT_EVIDENCE_SCHEMA_VERSION,
} from '@/lib/payout-evaluator-revision'
import {
  PAYOUT_CAP_BASIS_COVERAGE_TOKEN,
  evaluateRequestBoundPayoutCap,
} from '@/lib/payout-cap-proof'
import {
  classifyIrretrievablePayoutSnapshot,
  convergeLegacyPayoutPaymentTerms,
  markIrretrievablePayoutSnapshotsForSystemRemediation,
} from '@/lib/payout-restitution'
import {
  validatePayoutPaymentTermsBinding,
} from '@/lib/payout-dispatch-terms'
import {
  validatePayoutApprovalRecord,
  validatePayoutDenialBinding,
  buildPayoutVerdictBinding,
} from '@/lib/payout-verdict-binding'

export function isPayoutAutoEvalEnabled(): boolean {
  try {

    return loadBotConfig().botPolicy.payout_auto_eval_enabled === true
  } catch (err: any) {
    console.error(
      '[payout-ai-pipeline] bot-policy read failed — pausing auto-eval (fail-safe):',
      err?.message,
    )
    return false
  }
}

export function isConfirmedFraudAutoFinalizeEnabled(): boolean {
  try {
    return loadBotConfig().botPolicy.confirmed_fraud_auto_finalize_enabled === true
  } catch (err: any) {
    console.error(
      '[payout-ai-pipeline] bot-policy read failed — queueing fraud commands (fail-safe):',
      err?.message,
    )
    return false
  }
}

export const COMPLIANCE_STRIKE_REVIEW_THRESHOLD = 3
import { isLiveFundedAccount, ACCOUNT_STATUS, accountMaxPayoutGross, classifyGeneration, LEGACY_MIGRATION_BONUS_ORDER_REF } from '@/lib/accountRules'
import { evaluateFundedCap, fundedCapRejectionReason } from '@/lib/funded-cap'
import { getUserPayoutEligibility } from '@/lib/payout-eligibility'
import { isIdenfyVerified } from '@/lib/kyc'
import {
  sendAdminPayoutAutoActionEmail,
  sendPayoutFraudDeniedEmail,
  type PayoutAutoActionOutcome,
} from '@/lib/email'
import {
  CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
  classifyPayoutFraud,
  isConfirmedFraudReasonCode,
} from '@/lib/payout-fraud-disposition'
import {
  resolvePayoutProviderContext,
  resolveStrictPayoutProviderAttribution,
} from '@/lib/payout-provider-context'
import {
  guardPayoutModelJudgment,
  type PayoutModelFlagGuardResult,
  type PayoutModelFlagPolicy,
} from '@/lib/payout-model-flag-policy'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { checkWisePayoutEmailOwnership } from '@/lib/payout-wise-email-ownership'
import {
  buildServerOwnedPayoutDenialMessage,
  type FailedPayoutRule,
} from '@/lib/payout-trader-message'
import { type PayoutRuleId } from '@/lib/payout-verdict-binding'

const LEGACY_RULE_ID_TO_PAYOUT_RULE: Record<string, PayoutRuleId> = {
  absolute_payout_cap: 'payout_cap',
  minimum_trading_days: 'min_trading_days',
  minimum_winning_days: 'min_winning_days',
  profit_share_limit: 'profit_share_limit',
  profit_concentration: 'profit_concentration',
  consistency: 'consistency',
  open_position: 'open_positions',
  contracted_hold: 'contracted_holds',
  cross_account_hedge: 'cross_account_hedge',
  mae_limit: 'mae_limit',
  doubling_down: 'doubling_down',
  scheduled_event_pre_positioning: 'scheduled_event_pre_positioning',
  over_trading: 'over_trading',
  bot_like_execution: 'bot_like_execution',
  confirmed_fraud: 'fraud_confirmed',
  marketing_account: 'marketing_account',
  funded_account_cap: 'funded_account_cap',
}

function failedRulesFromReport(report: unknown): PayoutRuleId[] {
  const direct = (report as any)?.adjudication?.failed_rules
  const source = Array.isArray(direct)
    ? direct
    : Array.isArray((report as any)?.failed_rule_ids)
      ? (report as any).failed_rule_ids
      : ((report as any)?.evidence_receipts?.terminal_violation?.findings ?? [])
          .map((f: any) => LEGACY_RULE_ID_TO_PAYOUT_RULE[String(f?.ruleId ?? '')])
  const ids: PayoutRuleId[] = []
  for (const value of source) {
    if (typeof value === 'string' && !ids.includes(value as PayoutRuleId)) {
      ids.push(value as PayoutRuleId)
    }
  }
  return ids
}

function failedRulesFromReceipt(binding: unknown): FailedPayoutRule[] {

  const direct = (binding as any)?.adjudication?.failed_rules
  const ids: PayoutRuleId[] = []
  if (Array.isArray(direct)) {
    for (const value of direct) {
      if (typeof value === 'string' && !ids.includes(value as PayoutRuleId)) {
        ids.push(value as PayoutRuleId)
      }
    }
  } else {
    for (const finding of ((binding as any)?.findings ?? [])) {
      const mapped = LEGACY_RULE_ID_TO_PAYOUT_RULE[String(finding?.ruleId ?? '')]
      if (mapped && !ids.includes(mapped)) ids.push(mapped)
    }
  }
  return ids.map(id => ({ id }))
}

export interface EvalAndProposeResult {
  outcome:
    | 'approved'
    | 'approved_with_warning'
    | 'denied'
    | 'evidence_pending'
    | 'system_remediation'
    | 'eval_failed'
    | 'cap_exceeded'
    | 'skipped'
  reason?: string
}

export const TRADESEA_AUTO_APPROVAL_ROW_FENCE_SQL = `(
  (
    BTRIM(COALESCE(trade_data_snapshot->>'databaseAccountId', '')) = ''
    OR BTRIM(trade_data_snapshot->>'databaseAccountId') =
       BTRIM(payout_requests.account_id)
  )
  AND EXISTS (
    SELECT 1
      FROM accounts auto_approval_account
     WHERE auto_approval_account.id = payout_requests.account_id
  )
  AND (
    $4::boolean
    OR (
      LOWER(BTRIM(COALESCE(provider, ''))) <> 'tradesea'
      AND LOWER(BTRIM(COALESCE(trade_data_snapshot->>'provider', ''))) <> 'tradesea'
      AND NOT EXISTS (
        SELECT 1
          FROM accounts auto_approval_account
         WHERE auto_approval_account.id = payout_requests.account_id
           AND (
             LOWER(BTRIM(COALESCE(auto_approval_account.provider, ''))) = 'tradesea'
             OR (
               POSITION(
                 ':' IN COALESCE(
                   auto_approval_account.volumetrica_account_id,
                   ''
                 )
               ) > 0
               AND LOWER(BTRIM(SPLIT_PART(
                 auto_approval_account.volumetrica_account_id,
                 ':',
                 1
               ))) = 'tradesea'
             )
           )
      )
    )
  )
)`

export async function enforceTradeseaPayoutAutoApprovalCapability(
  payout: PayoutRequest,
  account?: Awaited<ReturnType<typeof getAccountById>> | null,
): Promise<EvalAndProposeResult | null> {
  let resolvedAccount = account
  if (resolvedAccount === undefined) {
    resolvedAccount = await getAccountById(payout.accountId).catch(() => null)
  }
  const attribution = resolveStrictPayoutProviderAttribution(
    payout,
    resolvedAccount,
  )
  if (attribution.kind === 'invalid') {
    return reviewPayout(
      payout,
      'data_unverifiable',
      `Automatic payout approval refused because provider attribution is ` +
        `unverified (${attribution.reason}). No approved status or payment ` +
        'proposal was created.',
    )
  }
  if (attribution.provider !== 'tradesea') return null

  const decision = getTradeseaReleaseDecision('payout_auto_approve')
  if (decision.allowed) return null

  return {
    outcome: 'skipped',
    reason:
      `Compliance decision APPROVE is preserved. TradeSea approved-status ` +
      `projection is disabled (payout_auto_approve: ${decision.reason}; ` +
      `release ceiling=${decision.ceiling}); no payment proposal was created.`,
  }
}

export function payoutConductMetricForPersistence(
  check: Record<string, unknown> | null | undefined,
  metric: string,
): number | null | undefined {
  if (typeof check?.dataComplete !== 'boolean') return undefined
  if (check.dataComplete === false) return null
  const value = check[metric]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

type LiteVerdict =
  | 'APPROVE'
  | 'DENY'
  | 'REVIEW'

type ReviewReasonLite = 'fraud' | 'data_unverifiable' | 'tradesea' | 'wealthcharts' | 'integrity'

interface EvalReportLite {
  decision: LiteVerdict | string

  proof_contract_activated_at?: string | null

  reason_code?: string | null

  failed_rule_ids?: PayoutRuleId[]
  adjudication?: {
    decision?: string
    reason_code?: string | null
    failed_rules?: PayoutRuleId[]
    authority?: 'server_deterministic'
  }

  review_reason?: ReviewReasonLite
  checks?: Record<string, { passed: boolean }>
  conduct_flags?: {
    worst_severity?: 'none' | 'warn' | 'deny' | 'terminate'
    rationale?: string[]

    lone_doubling_first_offense?: boolean

    lone_warn_flag_type?: string | null

    warn_flag_names?: string[]

    severe_flag_names?: string[]

    bot_like_execution?: {
      rapidRoundTrips?: number
      instantBigWins?: number
      severity?: 'none' | 'warn' | 'deny' | 'terminate'
    }

    doubling_down?: {
      severity: 'none' | 'warn' | 'deny' | 'terminate'
      hardDoublings: number
      sizeUpsAfterLoss: number
      samples?: Array<{ date: string; from: number; to: number; gapSeconds: number; symbolChange: boolean; type: string }>
    }
  }
  deterministic_verdict?: LiteVerdict | string

  llm_verdict?: LiteVerdict | string
  gambling_flags?: Array<{
    severity: 'severe' | 'moderate'
    type: string
    detail: string
    rule_key?: string
  }>

  review_only_model_flags?: Array<{
    severity: 'severe' | 'moderate'
    type: string
    detail: string
    rule_key?: string
  }>
  provider_data_coverage?: {
    complete?: boolean
    conductComplete?: boolean
    missing?: string[]
  }
  evidence_receipts?: {
    bars_recovery?: Record<string, unknown>
    wealthcharts_eod_boundary?: Record<string, unknown>
    wealthcharts_structural_exhaustion?: Record<string, unknown> | null
    sibling_scan?: Record<string, unknown> | null
  }
  violations_summary?: string
  recommended_message_to_trader?: string
  _llm_unavailable?: boolean
  fraud_disposition?: {
    disposition?: 'none' | 'review' | 'deny' | 'data_unverifiable'
    reasonCode?: string | null
    customerMessage?: string | null
  }
}

export async function claimOnePayoutForAiEval(
  payoutId: string,
  _maxAttempts = Number.POSITIVE_INFINITY,
): Promise<PayoutRequest | null> {
  const { rows } = await payoutReadWriteQuery(
    `UPDATE payout_requests
       SET ai_eval_status = 'running',
           ai_eval_attempts = COALESCE(ai_eval_attempts, 0) + 1,
           ai_eval_generation = COALESCE(ai_eval_generation, 0) + 1,
           updated_at = NOW()
     WHERE id = $1
       AND (ai_eval_status IS NULL OR ai_eval_status = 'pending')
       AND status IN ('pending', 'pending_review', 'awaiting_kyc')
       AND trade_data_snapshot IS NOT NULL
     RETURNING *`,
    [payoutId],
  )
  if (rows.length === 0) return null
  return mapRow(rows[0])
}

export async function applyRepeatConductLedger(input: {
  payout: { id: string; userId: string; accountId: string }
  conductFlags: any
  decision: LiteVerdict
  reviewReason: ReviewReasonLite
  violationsSummary?: string | null
  recommendedMessage?: string | null

  mode?: 'enforce' | 'observe'
}): Promise<{
  decision: LiteVerdict
  reviewReason: ReviewReasonLite
  warningEscalatedToDeny: boolean
  escalatedToBanReview: boolean
  pendingFirstOffenseWarning: Parameters<typeof recordComplianceWarning>[0] | null
  violationsSummary: string | null
  recommendedMessage: string | null
  primaryWarnType: WarningType | null
  primarySevereType: WarningType | null
  primaryLabel: string
  warningPersistenceFailed: boolean
}> {
  const { payout } = input
  const conductFlags: any = input.conductFlags ?? {}
  let decision: LiteVerdict = input.decision
  let reviewReason: ReviewReasonLite = input.reviewReason
  let violationsSummary: string | null = input.violationsSummary ?? null
  let recommendedMessage: string | null = input.recommendedMessage ?? null
  let warningEscalatedToDeny = false
  let escalatedToBanReview = false
  let pendingFirstOffenseWarning: Parameters<typeof recordComplianceWarning>[0] | null = null
  let warningPersistenceFailed = false

  const FLAG_LABELS: Record<string, string> = {
    doubling_down: 'doubling-down (increasing size after a loss)',
    bot_like_execution: 'bot-like / automated execution (sub-second wins)',
    scheduled_event_pre_positioning: 'scheduled-event pre-positioning',
    over_trading: 'over-trading',
    excessive_single_trade_risk: 'excessive single-trade risk',
    profit_concentration: 'profit concentration (one trade = most of the cycle)',
    cross_account_hedging: 'cross-account hedging (opposite positions on sibling accounts)',
  }

  const warnFlagTypes: string[] = (
    Array.isArray(conductFlags?.warn_flag_names) && conductFlags.warn_flag_names.length > 0
      ? (conductFlags.warn_flag_names as string[])
      : ((conductFlags?.lone_warn_flag_type ??
          (conductFlags?.lone_doubling_first_offense === true ? 'doubling_down' : null))
          ? [(conductFlags?.lone_warn_flag_type ??
              (conductFlags?.lone_doubling_first_offense === true ? 'doubling_down' : null)) as string]
          : [])
  )
  const primaryWarnType = (warnFlagTypes[0] as WarningType | undefined) ?? null
  const primaryLabel = (primaryWarnType && FLAG_LABELS[primaryWarnType]) || primaryWarnType || 'conduct'

  const severeFlagTypes: string[] =
    Array.isArray(conductFlags?.severe_flag_names)
      ? (conductFlags.severe_flag_names as string[])
      : []
  const primarySevereType = (severeFlagTypes[0] as WarningType | undefined) ?? null

  if ((warnFlagTypes.length > 0 || severeFlagTypes.length > 0) && (decision === 'APPROVE' || decision === 'DENY')) {

    let stats: { openCount: number; openTypes: string[]; lifetimeCount: number } | null = null
    try {
      stats = await getComplianceStrikeStats({
        userId: payout.userId,
        excludePayoutRequestId: payout.id,
        throwOnError: true,
      })
    } catch (err: any) {
      if (decision === 'APPROVE') {
        console.error(`[PayoutEval ${payout.id}] strike-stats lookup failed; routing APPROVE to REVIEW (data_unverifiable):`, err?.message)
        decision = 'REVIEW'
        reviewReason = 'data_unverifiable'
      } else {
        console.error(`[PayoutEval ${payout.id}] strike-stats lookup failed; preserving upstream DENY:`, err?.message)
      }
    }

    if (stats) {
      const wouldBeStrikeCount = stats.lifetimeCount + 1
      const observeOnly = input.mode === 'observe'
      const recordStrike = async (
        warningType: WarningType | null,
        detail: string,
      ): Promise<ComplianceWarning | null> => {
        if (!warningType) return null

        if (observeOnly) return null
        const warning = await recordComplianceWarning({
          userId: payout.userId,
          accountId: payout.accountId,
          payoutRequestId: payout.id,
          warningType,
          detail,
          conductPayload: (conductFlags as Record<string, unknown> | undefined)?.[warningType] ?? null,
        }).catch(() => null)
        if (!warning) warningPersistenceFailed = true
        return warning
      }

      if (decision === 'DENY') {

        if (severeFlagTypes.length > 0 && primarySevereType) {
          await recordStrike(primarySevereType, `Severe conduct DENY (${severeFlagTypes.join(', ')}). Strike recorded.`)
          escalatedToBanReview = wouldBeStrikeCount >= COMPLIANCE_STRIKE_REVIEW_THRESHOLD
        } else if (warnFlagTypes.length >= 2) {
          await recordStrike(primaryWarnType, `Conduct combination DENY (${warnFlagTypes.length} warn flags: ${warnFlagTypes.join(', ')}). Strike recorded.`)
          escalatedToBanReview = wouldBeStrikeCount >= COMPLIANCE_STRIKE_REVIEW_THRESHOLD
        }
      } else if (warnFlagTypes.length > 0 && stats.openCount > 0) {

        decision = 'DENY'
        warningEscalatedToDeny = true
        const atThreshold = wouldBeStrikeCount >= COMPLIANCE_STRIKE_REVIEW_THRESHOLD
        escalatedToBanReview = atThreshold
        await recordStrike(
          primaryWarnType,
          `${primaryLabel} while ${stats.openCount} warning(s) open (${stats.openTypes.join(', ') || 'n/a'}). ` +
          `Cross-type repeat-conduct auto-deny` +
          (atThreshold ? ` — lifetime strike #${wouldBeStrikeCount} (≥ ${COMPLIANCE_STRIKE_REVIEW_THRESHOLD}); flag for ban consideration §6.` : '.'),
        )
        violationsSummary =
          `DENIED — ${primaryLabel} pattern detected while the trader has ${stats.openCount} open compliance warning(s) ` +
          `(${stats.openTypes.join(', ') || 'n/a'}). Per the compliance policy, ANY further flagged conduct while a ` +
          `warning is open auto-denies the payout — warnings apply across all of the trader's accounts.` +
          (atThreshold
            ? ` This is lifetime conduct strike #${wouldBeStrikeCount} (threshold ${COMPLIANCE_STRIKE_REVIEW_THRESHOLD}; resolved strikes still count) — also flag the account for termination/forfeiture consideration under Funded Account Agreement §6.`
            : '')
        recommendedMessage =
          `Your payout request has been denied. You have an open compliance warning, and we detected a ${primaryLabel} ` +
          `pattern on this cycle. Per our compliance policy, any further flagged conduct while a warning is open ` +
          `auto-denies the payout (warnings apply across ALL of your accounts, not per-account). The warning remains ` +
          `until an admin clears it. Contact support if you believe the pattern detection was in error.`
      } else if (warnFlagTypes.length > 0 && wouldBeStrikeCount >= COMPLIANCE_STRIKE_REVIEW_THRESHOLD) {

        escalatedToBanReview = true
        await recordStrike(
          primaryWarnType,
          `${primaryLabel} — lifetime conduct strike #${wouldBeStrikeCount} (threshold ${COMPLIANCE_STRIKE_REVIEW_THRESHOLD}). ` +
          `Payout warning recorded; account flagged separately for ban consideration under Funded Account Agreement §6.`,
        )
        violationsSummary =
          `${primaryLabel} pattern on a trader who has now reached ${wouldBeStrikeCount} lifetime conduct strikes ` +
          `(threshold ${COMPLIANCE_STRIKE_REVIEW_THRESHOLD}; resolved strikes still count). The warning is nonblocking for this payout; ` +
          `account-level termination consideration is tracked separately.`
        recommendedMessage =
          `Your payout is approved with a compliance warning for a ${primaryLabel} pattern. ` +
          `This warning is recorded across your accounts; a future repeat while a warning is open may deny that payout.`
      } else if (warnFlagTypes.length > 0) {

        pendingFirstOffenseWarning = {
          userId: payout.userId,
          accountId: payout.accountId,
          payoutRequestId: payout.id,
          warningType: primaryWarnType as WarningType,
          detail: `Lone ${primaryLabel} warn-level conduct flag. First-offense warning - any future flagged conduct (any type, any account) auto-denies.`,
          conductPayload: (conductFlags as Record<string, unknown> | undefined)?.[primaryWarnType as string] ?? null,
        }
        const warningText =
          `\n\nCompliance warning: We detected a ${primaryLabel} pattern on this cycle. ` +
          `This is a FIRST-OFFENSE warning - your payout is approved this time. ` +
          `If ANY flagged conduct is detected on a future payout cycle (on any of your accounts), the next payout ` +
          `will be auto-denied per our compliance policy. Please review the conduct rules in your trader agreement.`
        recommendedMessage = recommendedMessage
          ? `${recommendedMessage}${warningText}`
          : warningText.trimStart()
      }

      if (warningPersistenceFailed && decision === 'APPROVE') {
        decision = 'REVIEW'
        reviewReason = 'data_unverifiable'
        escalatedToBanReview = false
        pendingFirstOffenseWarning = null
        violationsSummary =
          'The conduct finding is nonblocking, but its required compliance warning could not be persisted. Automatic retry scheduled; no payout decision was applied.'
        recommendedMessage = null
      }
    }
  }

  return {
    decision,
    reviewReason,
    warningEscalatedToDeny,
    escalatedToBanReview,
    pendingFirstOffenseWarning,
    violationsSummary,
    recommendedMessage,
    primaryWarnType,
    primarySevereType,
    primaryLabel,
    warningPersistenceFailed,
  }
}

export type FirstOffenseConductWarningCommit =
  | {
      outcome: 'ready'
      warning: ComplianceWarning
      otherWarningStats: {
        openCount: number
        openTypes: string[]
        lifetimeCount: number
      }
    }
  | {
      outcome: 'evidence_pending'
      failedStage: 'warning_write' | 'repeat_ledger_recheck'
      detail: string
    }

export async function commitFirstOffenseConductWarning(input: {
  payout: { id: string; userId: string }
  warning: Parameters<typeof recordComplianceWarning>[0]
}): Promise<FirstOffenseConductWarningCommit> {
  const warning = await recordComplianceWarning(input.warning)
    .catch(() => null)
  if (!warning) {
    return {
      outcome: 'evidence_pending',
      failedStage: 'warning_write',
      detail:
        'The first-offense compliance warning could not be persisted. Automatic retry scheduled; no payout decision was applied.',
    }
  }

  try {
    const otherWarningStats = await getComplianceStrikeStats({
      userId: input.payout.userId,
      excludePayoutRequestId: input.payout.id,
      throwOnError: true,
    })
    return {
      outcome: 'ready',
      warning,
      otherWarningStats,
    }
  } catch (err: any) {
    console.error(
      `[PayoutEval ${input.payout.id}] batch-race repeat-ledger recheck failed; routing payout to machine-pending:`,
      err?.message,
    )
    return {
      outcome: 'evidence_pending',
      failedStage: 'repeat_ledger_recheck',
      detail:
        'The compliance warning was recorded, but the concurrent repeat-conduct ledger could not be verified. Automatic retry scheduled; no payout decision was applied.',
    }
  }
}

export async function runPayoutEvalAndPropose(
  payout: PayoutRequest,
  origin: string,
): Promise<EvalAndProposeResult> {

  if (classifyIrretrievablePayoutSnapshot(payout.tradeDataSnapshot) !== null) {
    const remediated =
      await markIrretrievablePayoutSnapshotsForSystemRemediation(
        1,
        payout.id,
        Number(payout.aiEvalGeneration),
      )
    if (remediated.some(row => row.payoutRequestId === payout.id)) {
      return {
        outcome: 'system_remediation',
        reason:
          'The immutable legacy payout snapshot is unavailable. The request was preserved in a Pilot-owned correction state; no approval, denial, or manual compliance sign-off was created.',
      }
    }
    return {
      outcome: 'eval_failed',
      reason:
        'The legacy snapshot defect could not acquire current evaluator ownership; no payout decision was applied.',
    }
  }

  const payoutCapCheck = payout.tradeDataSnapshot
    ? evaluateRequestBoundPayoutCap({
        snapshot: payout.tradeDataSnapshot,
        expectedAccountId: payout.accountId,
        expectedRequestAmountUsd: Number(payout.amount),
        expectedRequestCreatedAt: payout.createdAt,
      })
    : null

  let capWithinLiveLimit = false
  if (payoutCapCheck != null && payoutCapCheck.basis_exact !== true) {
    const capAccount = await getAccountById(payout.accountId).catch(() => null)
    const capSize = Number((capAccount as any)?.accountSize)
    const capStyle = (capAccount as any)?.accountStyle
    const capBasis = (capAccount as any)?.splitBasisAt ?? (capAccount as any)?.createdAt
    if (Number.isFinite(capSize) && capStyle && capBasis) {
      const liveCap = accountMaxPayoutGross(
        capSize,
        capBasis,
        classifyGeneration({
          accountStyle: capStyle,
          splitBasisAt: capBasis,
          legacyMigrationBonus:
            (capAccount as any)?.powerups?.profit_bonus?.orderRef
              === LEGACY_MIGRATION_BONUS_ORDER_REF,
        }),
      )
      if (Number.isFinite(liveCap)) {
        capWithinLiveLimit = Number(payout.amount) <= Number(liveCap)
        if (!capWithinLiveLimit) {
          console.warn(
            `[PayoutEval] ${payout.id} exceeds the recomputed account cap `
            + `($${payout.amount} > $${liveCap}); frozen basis unavailable.`,
          )
        }
      }
    }
  }
  if (
    payoutCapCheck != null
    && !capWithinLiveLimit
    && (
      payoutCapCheck.verifiable !== true
      || payoutCapCheck.basis_exact !== true
    )
  ) {
    const pendingCapReport: EvalReportLite = {
      decision: 'REVIEW',
      review_reason: 'data_unverifiable',
      deterministic_verdict: 'REVIEW',
      checks: { payout_cap: payoutCapCheck },
      provider_data_coverage: {
        complete: false,
        conductComplete: false,
        missing: [PAYOUT_CAP_BASIS_COVERAGE_TOKEN],
      },
      violations_summary:
        `The immutable payout-cap basis is unavailable (${payoutCapCheck.basis_failure_reason ?? 'unknown'}). Automatic evidence recovery is required.`,
    }
    return reviewPayout(
      payout,
      'data_unverifiable',
      'The immutable account-size payout-cap basis could not be verified. Automatic retry scheduled; no payout decision was applied.',
      pendingCapReport,
    )
  }

  if (payoutCapCheck?.passed === false) {
    const reason =
      `Amount $${payout.amount} exceeds the exact account payout cap ` +
      `$${payoutCapCheck.effective_cap_usd}.`
    const capReport: EvalReportLite = {
      decision: 'DENY',
      reason_code: 'payout_cap_exceeded',
      deterministic_verdict: 'DENY',
      checks: { payout_cap: payoutCapCheck },
      provider_data_coverage: {
        complete: true,
        conductComplete: true,
        missing: [],
      },
    }
    const capEvidence = buildGenerationBoundDenialEvidence({
      payout,
      reasonCode: 'payout_cap_exceeded',
      failedRules: ['payout_cap'],
      baseEvidence: buildPipelineEvidence(payout, capReport, 'DENY'),
    })
    if (!capEvidence) {
      return reviewPayout(
        payout,
        'data_unverifiable',
        'The payout cap calculation could not mint a current generation-bound violation proof. Automatic retry scheduled.',
        capReport,
      )
    }
    const customerMessage = buildServerOwnedPayoutDenialMessage({
      failedRules: [{
        id: 'payout_cap',
        detail: payoutCapCheck?.effective_cap_usd != null
          ? `$${Number(payout.amount).toLocaleString('en-US')} requested, $${Number(payoutCapCheck.effective_cap_usd).toLocaleString('en-US')} cap`
          : null,
      }],
    })

    const capResultPersisted = await setPayoutAiEvalResult(payout.id, {
      evalGeneration: Number(payout.aiEvalGeneration),
      decision: 'DENY',
      reasonCode: 'payout_cap_exceeded',
      reasoning: reason,
      recommendedMessage: customerMessage,
      flags: [],
      evidence: capEvidence,
    }).catch(() => false)
    if (!capResultPersisted) {
      return {
        outcome: 'eval_failed',
        reason: 'Payout cap denial could not acquire the current evaluator result ownership; no customer notice was sent.',
      }
    }
    const transitioned = await applyDeny(payout.id, reason, {
      evalGeneration: Number(payout.aiEvalGeneration),
      expectedDecisions: ['DENY'],
      reasonCode: 'payout_cap_exceeded',
      customerMessage,
      denialEvidence: capEvidence,
    })
    if (transitioned) {
      await fireAutoActionNotifications({
        payout,
        outcome: 'denied',
        recommendedMessage: customerMessage,
        violationsSummary: reason,
        conductRationale: null,
        denialReasonCode: 'payout_cap_exceeded',
        denialEvidence: capEvidence,
      })
    }
    return { outcome: 'cap_exceeded', reason }
  }

  let evalRes: Response
  try {
    const evaluatorUrl = new URL(
      `/api/admin/payouts/evaluate/${encodeURIComponent(payout.id)}`,
      origin,
    )
    evaluatorUrl.searchParams.set('caller', 'pipeline')
    evaluatorUrl.searchParams.set(
      'eval_generation',
      String(Number(payout.aiEvalGeneration ?? 0)),
    )
    evalRes = await fetch(evaluatorUrl, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Authorization': `Bearer ${process.env.CRON_SECRET}`,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
      body: JSON.stringify({}),

      signal: AbortSignal.timeout(250_000),
    })
  } catch (err: any) {

    await setPayoutAiEvalFailure(payout.id, `evaluator fetch failed: ${err?.message ?? 'unknown'}`, Number(payout.aiEvalGeneration))
      .catch(() => {})
    return reviewPayout(payout, 'data_unverifiable',
      `AI eval could not be reached (fetch failed: ${err?.message ?? 'unknown'}). Automatic retry scheduled.`)
  }

  if (!evalRes.ok) {
    const text = await evalRes.text().catch(() => '')
    let errorCode = ''
    try {
      const parsed = JSON.parse(text) as { code?: unknown }
      errorCode = String(parsed?.code ?? '')
    } catch {

    }
    if (
      evalRes.status === 422
      && errorCode === 'payout_snapshot_unavailable'
    ) {
      const remediated =
        await markIrretrievablePayoutSnapshotsForSystemRemediation(
          1,
          payout.id,
          Number(payout.aiEvalGeneration),
        )
      if (remediated.some(row => row.payoutRequestId === payout.id)) {
        return {
          outcome: 'system_remediation',
          reason:
            'The immutable legacy payout snapshot is unavailable. The request was preserved in a Pilot-owned correction state; no approval, denial, or manual compliance sign-off was created.',
        }
      }
      return {
        outcome: 'eval_failed',
        reason:
          'The legacy snapshot defect could not acquire current evaluator ownership; no payout decision was applied.',
      }
    }
    await setPayoutAiEvalFailure(payout.id, `evaluator ${evalRes.status}: ${text.slice(0, 500)}`, Number(payout.aiEvalGeneration))
      .catch(() => {})

    return reviewPayout(payout, 'data_unverifiable',
      `AI eval returned HTTP ${evalRes.status} (could not verify trade data). Automatic retry scheduled.`)
  }

  const data = (await evalRes.json().catch(() => null)) as {
    success?: boolean
    report?: EvalReportLite
    meta?: {
      evaluatorRevision?: unknown
      evalGeneration?: unknown
    }
  } | null
  const report = data?.report
  if (!report) {
    await setPayoutAiEvalFailure(payout.id, 'evaluator returned no report', Number(payout.aiEvalGeneration)).catch(() => {})
    return reviewPayout(payout, 'data_unverifiable',
      'AI eval returned no report (unparseable response). Automatic retry scheduled.')
  }
  const responseRevision = String(data?.meta?.evaluatorRevision ?? '')
  const responseGeneration = Number(data?.meta?.evalGeneration)
  if (
    responseRevision !== PAYOUT_EVALUATOR_REVISION
    || responseGeneration !== Number(payout.aiEvalGeneration)
  ) {
    return reviewPayout(
      payout,
      'data_unverifiable',
      `Evaluator rollout fence rejected response revision '${responseRevision || '(missing)'}' generation ${Number.isFinite(responseGeneration) ? responseGeneration : '(missing)'}; expected revision '${PAYOUT_EVALUATOR_REVISION}' generation ${Number(payout.aiEvalGeneration)}. Automatic retry scheduled.`,
    )
  }

  const modelGuard = guardEvalReportModelJudgment(report)
  report.review_only_model_flags = [
    ...(report.review_only_model_flags ?? []),
    ...modelGuard.reviewOnlyFlags,
  ]
  report.gambling_flags = modelGuard.enforceableFlags
  report.llm_verdict = modelGuard.effectiveModelVerdict

  let strictDecision = resolveStrictPayoutEvalDecision(report, payout)

  let reviewReason: ReviewReasonLite =
    report.review_reason ?? 'integrity'

  let newWarning: ComplianceWarning | null = null
  const ledger = await applyRepeatConductLedger({
    payout: { id: payout.id, userId: payout.userId, accountId: payout.accountId },
    conductFlags: report.conduct_flags,
    decision: strictDecision,
    reviewReason,
    violationsSummary: report.violations_summary ?? null,
    recommendedMessage: report.recommended_message_to_trader ?? null,
  })
  strictDecision = ledger.decision
  reviewReason = ledger.reviewReason
  const warningEscalatedToDeny = ledger.warningEscalatedToDeny
  const escalatedToBanReview = ledger.escalatedToBanReview
  const pendingFirstOffenseWarning = ledger.pendingFirstOffenseWarning
  const primaryWarnType = ledger.primaryWarnType
  const primarySevereType = ledger.primarySevereType
  const primaryLabel = ledger.primaryLabel
  report.violations_summary = ledger.violationsSummary ?? report.violations_summary
  report.recommended_message_to_trader = ledger.recommendedMessage ?? report.recommended_message_to_trader

  if (escalatedToBanReview) {
    await logClaudeEvent({
      type: 'admin_rejected',
      surface: 'ban_consideration',
      userId: payout.userId,
      data: { payoutRequestId: payout.id, primaryWarnType: (primaryWarnType ?? primarySevereType) ?? 'unknown', decision: strictDecision },
    }).catch(() => {})
  }

  if (
    strictDecision === 'DENY'
    && warningEscalatedToDeny
    && report.provider_data_coverage?.conductComplete === true
  ) {
    report.reason_code = 'repeat_conduct_violation'
    const repeatFailedRules = Array.from(new Set([
      ...failedRulesFromReport(report),
      'repeat_conduct' as PayoutRuleId,
    ]))
    report.failed_rule_ids = repeatFailedRules
    report.adjudication = {
      decision: 'DENY',
      reason_code: report.reason_code,
      failed_rules: repeatFailedRules,
      authority: 'server_deterministic',
    }
    const repeatEvidence = buildGenerationBoundDenialEvidence({
      payout,
      reasonCode: 'repeat_conduct_violation',
      failedRules: repeatFailedRules,
      baseEvidence: buildPipelineEvidence(payout, report, 'DENY'),
    })
    if (repeatEvidence) {
      report.evidence_receipts = {
        ...(report.evidence_receipts ?? {}),
      }
    }
  }

  if (strictDecision === 'REVIEW') {
    const detail =
      report.violations_summary
      || report.recommended_message_to_trader
      || `Required evidence is not yet conclusive (${reviewReason}).`
    return reviewPayout(payout, reviewReason, detail, report)
  }

  let approvalGate:
    | Awaited<ReturnType<typeof runPrePayGate>>
    | null = null
  if (strictDecision === 'APPROVE') {
    approvalGate = await runPrePayGate(payout, {
      strictRingScreens: true,
    })
    if (approvalGate.outcome === 'pass') {
      const tradeseaReleaseFence =
        await enforceTradeseaPayoutAutoApprovalCapability(
          payout,
          approvalGate.account,
        )
      if (tradeseaReleaseFence) return tradeseaReleaseFence

      let paymentTermsValidation = validatePayoutPaymentTermsBinding({
        value: payout.tradeDataSnapshot?.payoutPaymentTerms,
        payoutId: payout.id,
        accountId: payout.accountId,
        requestCreatedAt: payout.createdAt,
        grossAmountUsd: Number(payout.amount),
        paymentMethod: payout.paymentMethod,
        paymentDetails: payout.paymentDetails,
        tradeDataSnapshot: payout.tradeDataSnapshot,
        payoutTosVersion: payout.tosAckVersion,
        payoutTosSha256: payout.tosAckSha256,
        payoutTosSnapshot: payout.tosAckSnapshot,
      })
      if (!paymentTermsValidation.ok) {
        const convergence = await convergeLegacyPayoutPaymentTerms(
          payout.id,
          Number(payout.aiEvalGeneration),
          payout.tradeDataSnapshot?.payoutPaymentTerms != null,
        )
        if (convergence.outcome === 'system_remediation') {
          return {
            outcome: 'system_remediation',
            reason:
              'The exact signed legacy payout payment contract is unavailable. The otherwise-eligible request was preserved in a Pilot-owned correction state; no approval, denial, payment action, or manual compliance sign-off was created.',
          }
        }
        if (convergence.outcome !== 'migrated') {
          await setPayoutAiEvalFailure(
            payout.id,
            `legacy payment-terms convergence did not acquire the current evaluator row: ${paymentTermsValidation.reason}`,
            Number(payout.aiEvalGeneration),
          ).catch(() => {})
          return {
            outcome: 'eval_failed',
            reason:
              'The immutable payout payment contract could not be acquired for automatic convergence. No decision or payment action was applied; the row remains retryable.',
          }
        }
        payout.tradeDataSnapshot = convergence.tradeDataSnapshot
        paymentTermsValidation = validatePayoutPaymentTermsBinding({
          value: convergence.terms,
          payoutId: payout.id,
          accountId: payout.accountId,
          requestCreatedAt: payout.createdAt,
          grossAmountUsd: Number(payout.amount),
          paymentMethod: payout.paymentMethod,
          paymentDetails: payout.paymentDetails,
          tradeDataSnapshot: convergence.tradeDataSnapshot,
          payoutTosVersion: payout.tosAckVersion,
          payoutTosSha256: payout.tosAckSha256,
          payoutTosSnapshot: payout.tosAckSnapshot,
        })
        if (!paymentTermsValidation.ok) {
          throw new Error(
            `legacy payment-terms migration failed its post-CAS binding: ${paymentTermsValidation.reason}`,
          )
        }
      }
    }
  }

  const terminalEvidence = buildPipelineEvidence(payout, report, strictDecision)
  if (strictDecision === 'DENY') {
    const expectedProvider = expectedViolationProviderForPayout(payout)
    const denialValidation = expectedProvider
      ? validatePayoutDenialBinding({
          evidence: terminalEvidence,
          expectedPayoutId: payout.id,
          expectedUserId: payout.userId,
          expectedAccountId: payout.accountId,
          expectedRequestCreatedAt: payout.createdAt,
          expectedProvider,
          expectedEvalGeneration: Number(payout.aiEvalGeneration),
          expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
        })
      : { ok: false as const, reason: 'provider is outside the WealthCharts/DeepCharts terminal contract' }
    if (!denialValidation.ok) {
      return reviewPayout(
        payout,
        'data_unverifiable',
        `A potential payout-rule failure lacks a current typed violation proof (${denialValidation.reason}). Automatic retry scheduled.`,
        {
          ...report,
          decision: 'REVIEW',
          review_reason: 'data_unverifiable',
          provider_data_coverage: {
            ...(report.provider_data_coverage ?? {}),
            complete: false,
            conductComplete: false,
            missing: Array.from(new Set([
              ...(report.provider_data_coverage?.missing ?? []),
              'terminal_denial_proof_incomplete',
            ])),
          },
        },
      )
    }
  }

  const cf: any = report.conduct_flags ?? {}
  const pickNumber = (v: any): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined
  const evalPersisted = await setPayoutAiEvalResult(payout.id, {
    evalGeneration: Number(payout.aiEvalGeneration),
    decision: strictDecision,
    reasonCode: report.reason_code ?? report.fraud_disposition?.reasonCode ?? null,
    reasoning: report.violations_summary ?? '',
    recommendedMessage: report.recommended_message_to_trader ?? undefined,
    flags: report.gambling_flags ?? [],
    evidence: terminalEvidence,
    maxMaePct: payoutConductMetricForPersistence(
      cf?.excessive_single_trade_risk,
      'maxMaePctDd',
    ),
    hardDoublings: pickNumber(cf?.doubling_down?.hardDoublings),
    scheduledEventInstances: payoutConductMetricForPersistence(
      cf?.scheduled_event_pre_positioning,
      'instances',
    ),
    overTradingMaxDayTrades: pickNumber(cf?.over_trading?.maxTradesPerDay),
    profitConcentrationTop1Pct: pickNumber(cf?.profit_concentration?.top1Pct),
    botLikeInstantWins: pickNumber(cf?.bot_like_execution?.instantBigWins),

    fraudActionAuthorization: {
      via: 'pipeline',
      by: 'auto-eval',
      internalReason: report.violations_summary || 'Confirmed fraud/integrity evidence.',
      customerMessage: report.fraud_disposition?.customerMessage ?? null,
    },
  }).catch(err => {
    console.error('[payout-ai-pipeline] eval persist failed:', err?.message)
    return false
  })
  if (!evalPersisted) {

    return {
      outcome: 'eval_failed',
      reason: 'Evaluator result was not persisted because a newer protected result won or the database write failed.',
    }
  }

  if (strictDecision === 'DENY') {
    const reason =
      report.recommended_message_to_trader ||
      report.violations_summary ||
      'AI eval denied this payout - eligibility or compliance criteria not met.'
    const confirmedFraud = isConfirmedFraudReasonCode(
      report.reason_code ?? report.fraud_disposition?.reasonCode,
    )
    if (confirmedFraud) {
      const customerMessage = report.fraud_disposition?.customerMessage
        || CONFIRMED_FRAUD_CUSTOMER_MESSAGE

      if (!isConfirmedFraudAutoFinalizeEnabled()) {
        return {
          outcome: 'eval_failed',
          reason: 'Confirmed fraud verdict recorded; finalize command is queued while automatic fraud finalization is disabled.',
        }
      }
      const finalized = await finalizeConfirmedFraudDenial({
        payout,
        internalReason: report.violations_summary || 'Confirmed fraud/integrity evidence.',
        customerMessage,
        violationsSummary: report.violations_summary,
        conductRationale: report.conduct_flags?.rationale,
        denialEvidence: terminalEvidence,
      })
      if (!finalized) {
        return { outcome: 'eval_failed', reason: 'Confirmed fraud was detected, but the payout could not be atomically rejected because a payment rail is already in flight.' }
      }
      return { outcome: 'denied', reason }
    }

    const transitioned = await applyDeny(payout.id, reason, {
      evalGeneration: Number(payout.aiEvalGeneration),
      expectedDecisions: ['DENY', 'DENY_AND_TERMINATE'],
      reasonCode: report.reason_code ?? 'payout_rule_violation',
      customerMessage: report.recommended_message_to_trader ?? null,
      denialEvidence: terminalEvidence,
    })
    if (transitioned && warningEscalatedToDeny) {
      await logClaudeEvent({
        type: 'admin_rejected',
        surface: 'warning_escalation',
        userId: payout.userId,
        data: { payoutRequestId: payout.id, warningType: primaryWarnType ?? 'unknown', reason: reason.slice(0, 500) },
      }).catch(() => {})
    }
    if (transitioned) void (async () => {
      try {
        const [user, account] = await Promise.all([
          getUserById(payout.userId).catch(() => null),
          getAccountById(payout.accountId).catch(() => null),
        ])
        if (user) {
          const discordResult = await postPayoutAutoDenyAlert({
            payoutId: payout.id,
            amount: Number(payout.amount),
            traderName: user.name || 'trader',
            traderEmail: user.email || 'unknown',
            kycStatus: (user as any).kycStatus ?? null,
            accountId: resolvePayoutProviderContext(payout, account).accountReference,
            violationsSummary: report.violations_summary ?? '',
            conductRationale: report.conduct_flags?.rationale,
          })
          if (!discordResult.ok) {
            throw new Error(discordResult.error || 'Discord did not accept the payout denial alert')
          }
        }
      } catch (err: any) {
        console.error('[payout-ai-pipeline] auto-deny Discord post failed:', err?.message)
      }
    })()
    if (transitioned) {
      await fireAutoActionNotifications({
        payout,
        outcome: 'denied',
        recommendedMessage: report.recommended_message_to_trader,
        violationsSummary: report.violations_summary,
        conductRationale: report.conduct_flags?.rationale,
        denialReasonCode:
          report.reason_code ?? report.fraud_disposition?.reasonCode
          ?? 'payout_rule_violation',
        denialEvidence: terminalEvidence,
      })
    }
    return { outcome: 'denied', reason }
  }

  const gate =
    approvalGate
    ?? await runPrePayGate(payout, { strictRingScreens: true })
  if (gate.outcome === 'deny') {
    const reason = gate.reason
    const gateReasonCode = gate.reasonCode
      ?? (isConfirmedFraudReasonCode(gate.reasonCode)
        ? 'fraud_confirmed'
        : 'payout_eligibility_failed')
    const gateRule = applyTimeRuleForReasonCode(gateReasonCode)
    if (!gateRule) {
      return reviewPayout(
        payout,
        'data_unverifiable',
        `Pre-pay gate finding '${gateReasonCode}' has no exact terminal violation contract. Automatic evaluator replay is required.`,
        report,
      )
    }
    const gateDenial = await persistApplyTimeDenialProof({
      payout,
      reasonCode: gateReasonCode,
      reason,
      checks: report.checks ?? {},
      customerMessage: isConfirmedFraudReasonCode(gateReasonCode)
        ? gate.customerMessage
        : null,
      failedRules: [gateRule],
      confirmedFraud: isConfirmedFraudReasonCode(gateReasonCode),
    })
    if (!gateDenial) {
      return reviewPayout(
        payout,
        'data_unverifiable',
        `Pre-pay gate finding '${gateReasonCode}' could not persist a current generation-bound violation proof. Automatic retry scheduled.`,
        report,
      )
    }
    const {
      evidence: gateDenialEvidence,
      customerMessage: gateCustomerMessage,
    } = gateDenial
    if (isConfirmedFraudReasonCode(gate.reasonCode)) {

      if (!isConfirmedFraudAutoFinalizeEnabled()) {
        return {
          outcome: 'eval_failed',
          reason: 'Pre-pay gate confirmed fraud; finalize command is queued while automatic fraud finalization is disabled.',
        }
      }
      const finalized = await finalizeConfirmedFraudDenial({
        payout,
        internalReason: reason,
        customerMessage: gateCustomerMessage,
        violationsSummary: reason,
        conductRationale: report.conduct_flags?.rationale,
        denialEvidence: gateDenialEvidence,
      })
      if (!finalized) {
        return { outcome: 'eval_failed', reason: 'Confirmed fraud was detected, but the payout could not be atomically rejected because a payment rail is already in flight.' }
      }
    } else {
      const transitioned = await applyDeny(payout.id, reason, {
        evalGeneration: Number(payout.aiEvalGeneration),
        expectedDecisions: ['DENY'],
        reasonCode: gateReasonCode,
        customerMessage: gateCustomerMessage,
        denialEvidence: gateDenialEvidence,
      })
      if (transitioned) {
        await fireAutoActionNotifications({
          payout,
          outcome: 'denied',
          recommendedMessage: gateCustomerMessage,
          violationsSummary: reason,
          conductRationale: report.conduct_flags?.rationale,
          denialReasonCode: gateReasonCode,
          denialEvidence: gateDenialEvidence,
        })
      }
    }
    return { outcome: 'denied', reason }
  }
  if (gate.outcome === 'review') {
    return reviewPayout(payout, gate.reviewReason, gate.reason)
  }

  if (pendingFirstOffenseWarning) {
    const warningCommit = await commitFirstOffenseConductWarning({
      payout: { id: payout.id, userId: payout.userId },
      warning: pendingFirstOffenseWarning,
    })
    if (warningCommit.outcome === 'evidence_pending') {
      return reviewPayout(
        payout,
        'data_unverifiable',
        warningCommit.detail,
        report,
      )
    }
    newWarning = warningCommit.warning
    const recheck = warningCommit.otherWarningStats

    if (recheck.openCount > 0) {
      const reason =
        `${primaryLabel} pattern while ${recheck.openCount} other compliance warning(s) ` +
        `(${recheck.openTypes.join(', ') || 'n/a'}) opened concurrently this cycle. Cross-type ` +
        `repeat-conduct auto-deny — warnings apply across ALL of your accounts, not per-payout.`
      if (report.provider_data_coverage?.conductComplete !== true) {
        return reviewPayout(
          payout,
          'data_unverifiable',
          'A concurrent repeat-conduct pattern was observed, but the current cycle does not have a complete exact-fill conduct universe. Automatic retry scheduled.',
          report,
        )
      }
      const repeatDenial = await persistApplyTimeDenialProof({
        payout,
        reasonCode: 'repeat_conduct_violation',
        reason,
        checks: report.checks ?? {},
        failedRules: failedRulesFromReport(report),
      })
      if (!repeatDenial) {
        return reviewPayout(
          payout,
          'data_unverifiable',
          'The concurrent repeat-conduct finding could not persist a current generation-bound violation proof. Automatic retry scheduled.',
          report,
        )
      }
      const {
        evidence: repeatDenialEvidence,
        customerMessage,
      } = repeatDenial
      const transitioned = await applyDeny(payout.id, reason, {
        evalGeneration: Number(payout.aiEvalGeneration),
        expectedDecisions: ['DENY'],
        reasonCode: 'repeat_conduct_violation',
        customerMessage,
        denialEvidence: repeatDenialEvidence,
      })
      await logClaudeEvent({
        type: 'admin_rejected',
        surface: 'warning_escalation',
        userId: payout.userId,
        data: { payoutRequestId: payout.id, warningType: primaryWarnType ?? 'unknown', reason: 'batch_race_guard' },
      }).catch(() => {})
      if (transitioned) {
        await fireAutoActionNotifications({
          payout,
          outcome: 'denied',
          recommendedMessage: customerMessage,
          violationsSummary: reason,
          conductRationale: report.conduct_flags?.rationale,
          denialReasonCode: 'repeat_conduct_violation',
          denialEvidence: repeatDenialEvidence,
        })
      }
      return { outcome: 'denied', reason }
    }
  }

  const proposeEndpoint = dispatchProposeEndpoint(payout.paymentMethod)
  const railAutoSendEnabled =
    proposeEndpoint != null && isPayoutRailAutoSendEnabled(payout.paymentMethod)

  const warnNoteSuffix = newWarning ? ` + ${newWarning.warningType} warning issued (#${newWarning.id})` : ''
  const isApproveWithWarning = !!newWarning
  const noteSuffix = `\n[auto-approved${isApproveWithWarning ? ' WITH WARNING' : ''} by AI eval at ${new Date().toISOString()}${warnNoteSuffix}]`
  const approvalApplication = await applyTerminalPayoutApproval({
    payoutRequestId: payout.id,
    evalGeneration: Number(payout.aiEvalGeneration),
    authorizedVia: 'pipeline',
    note: noteSuffix,
  })
  if (!approvalApplication.applied) {
    return {
      outcome: approvalApplication.reason === 'tradesea_unavailable'
        ? 'evidence_pending'
        : 'eval_failed',
      reason: `Terminal approval was not committed: ${approvalApplication.detail}`,
    }
  }

  await logClaudeEvent({
    type: 'admin_approved',
    surface: 'auto_approve',
    userId: payout.userId,
    data: {
      payoutRequestId: payout.id,
      amount: payout.amount,
      dispatchCommandId: approvalApplication.command.id,
      dispatchAttemptId: approvalApplication.command.executionAttemptId,
      paymentRail: approvalApplication.paymentRail,
      checks_passed: Object.keys(report.checks ?? {}).length,
      verdict: strictDecision,
      conduct_rationale: report.conduct_flags?.rationale ?? [],
      flags: report.gambling_flags ?? [],
    },
  }).catch(() => {})

  await fireAutoActionNotifications({
    payout,
    outcome: isApproveWithWarning ? 'approved_with_warning' : 'approved',
    recommendedMessage: report.recommended_message_to_trader,
    violationsSummary: report.violations_summary,
    conductRationale: report.conduct_flags?.rationale,
  })

  return {
    outcome: isApproveWithWarning ? 'approved_with_warning' : 'approved',
    reason: railAutoSendEnabled
      ? 'Compliance approved; durable payment dispatch is queued.'
      : proposeEndpoint
        ? `Compliance approved; payment dispatch command is durable while ${proposeEndpoint} automatic execution is disabled.`
        : `Compliance approved; payment method '${payout.paymentMethod ?? '(none)'}' is durably queued for system remediation.`,
  }
}

async function runPrePayGate(
  payout: PayoutRequest,
  opts?: { strictRingScreens?: boolean },
): Promise<
  | {
      outcome: 'pass'
      account: NonNullable<Awaited<ReturnType<typeof getAccountById>>>
    }
  | { outcome: 'deny'; reason: string; reasonCode?: string; customerMessage?: string }
  | { outcome: 'review'; reviewReason: ReviewReasonLite; reason: string }
> {

  const account = await getAccountById(payout.accountId).catch(() => null)
  if (!account) {

    return {
      outcome: 'review',
      reviewReason: 'data_unverifiable',
      reason: 'Pre-pay gate: account row not found - could not verify the account is payable. Queued for automatic retry.',
    }
  }

  if (account.isMarketing) {
    return {
      outcome: 'deny',
      reason: 'Pre-pay gate: internal marketing/owner account (is_marketing) — not payable.',
      reasonCode: 'marketing_account',
    }
  }

  const failedAfterRequest =
    account.accountType === 'funded' &&
    account.status === ACCOUNT_STATUS.FAILED &&
    !!account.failedAt &&
    Number.isFinite(new Date(account.failedAt).getTime()) &&
    new Date(account.failedAt).getTime() > new Date(payout.createdAt).getTime()
  if ((!failedAfterRequest && !isLiveFundedAccount(account))
      || account.status === ACCOUNT_STATUS.CANCELLED) {
    return {
      outcome: 'deny',
      reason: `Pre-pay gate: account is not a live funded account (status='${account.status}'). Payout denied - a dead/disabled/cancelled account is not payable.`,
      reasonCode: 'funded_account_status_ineligible',
    }
  }
  const isActiveOrPassed =
    account.status === ACCOUNT_STATUS.ACTIVE
    || account.status === ACCOUNT_STATUS.PASSED
    || failedAfterRequest
  if (!isActiveOrPassed) {
    return {
      outcome: 'deny',
      reason: `Pre-pay gate: account status='${account.status}' is not active/passed. Payout denied - only an active funded account can be paid.`,
      reasonCode: 'funded_account_status_ineligible',
    }
  }

  const trader = await getUserById(payout.userId).catch(() => null)
  if (!trader) {
    return {
      outcome: 'review',
      reviewReason: 'data_unverifiable',
      reason: 'Pre-pay gate: could not load the trader to verify iDenfy identity. Queued for automatic retry - never a silent pay.',
    }
  }
  if (!isIdenfyVerified(trader)) {
    return {
      outcome: 'review',
      reviewReason: 'data_unverifiable',
      reason: `Pre-pay gate: trader is not iDenfy-verified (kyc_status='${trader.kycStatus ?? 'none'}', kyc_provider='${trader.kycProvider ?? 'none'}'). A legacy non-iDenfy KYC record does not qualify to move payout money; the payment remains pending until the trader completes iDenfy verification.`,
    }
  }

  const wiseEmailOwnership = checkWisePayoutEmailOwnership({
    paymentMethod: payout.paymentMethod,
    paymentDetails: payout.paymentDetails,
    ownerEmail: trader.email,
    ownerEmailVerified: trader.emailVerified,
  })
  if (!wiseEmailOwnership.ok) {
    if (
      wiseEmailOwnership.reason === 'wise_email_mismatch'
      || wiseEmailOwnership.reason === 'wise_owner_email_unverified'
    ) {
      return {
        outcome: 'review',
        reviewReason: 'integrity',
        reason: wiseEmailOwnership.reason === 'wise_email_mismatch'
          ? 'Pre-pay gate: Wise payout email does not match the payout owner\'s Pilot account email. Payment is blocked for compliance and provider reconciliation.'
          : 'Pre-pay gate: the payout owner has not verified control of the matching Pilot account email. Payment remains blocked until mailbox verification succeeds.',
      }
    }
    return {
      outcome: 'review',
      reviewReason: 'data_unverifiable',
      reason: 'Pre-pay gate: Wise payout email ownership could not be verified. Payment remains pending for automatic recovery.',
    }
  }

  let eligibility: Awaited<ReturnType<typeof getUserPayoutEligibility>> | null = null
  try {
    eligibility = await getUserPayoutEligibility(payout.userId, payout.createdAt)
  } catch (err: any) {

    return {
      outcome: 'review',
      reviewReason: 'data_unverifiable',
      reason: `Pre-pay gate: eligibility recompute failed (${err?.message ?? 'unknown'}). Could not confirm the account is eligible. Queued for automatic retry.`,
    }
  }

  const submitTD = Number(payout.tradingDays ?? 0)
  const submitWD = Number(payout.winningDays ?? 0)
  const submitMeetsMins =
    submitTD >= eligibility.minTradingDays && submitWD >= eligibility.minWinningDays
  if (!eligibility.eligible) {
    if (eligibility.reason === 'insufficient_days' && submitMeetsMins) {
      console.log(
        `[PrePayGate] payout=${payout.id}: pay-time recount low ` +
        `(best ${eligibility.bestTradingDays}/${eligibility.bestWinningDays}) but submit-time Gate-1 counts ` +
        `(${submitTD}/${submitWD}) meet minimums — trusting stored submit counts, not denying for days.`,
      )

    } else {
      return {
        outcome: 'review',
        reviewReason: 'data_unverifiable',
        reason:
          `Pre-pay gate: the user-wide eligibility recompute reported '${eligibility.reason}' `
          + `after the exact payout account had already been loaded as funded/live `
          + `(best ${eligibility.bestTradingDays}/${eligibility.minTradingDays} trading, `
          + `${eligibility.bestWinningDays}/${eligibility.minWinningDays} winning days). `
          + 'That contradictory/non-cycle-bounded result is not a terminal denial proof; automatic evaluator replay is required.',
      }
    }
  }

  const userAccountsForCap = await getAccountsByUserId(payout.userId)

  if (!userAccountsForCap.some(a => a.id === payout.accountId)) {
    return {
      outcome: 'review',
      reviewReason: 'data_unverifiable',
      reason: 'Pre-pay gate: could not load the trader account list to verify the funded-account payout cap. Queued for automatic retry.',
    }
  }
  const capVerdict = evaluateFundedCap(userAccountsForCap, payout.accountId)
  if (capVerdict.overCap) {
    return {
      outcome: 'deny',
      reason: `Pre-pay gate: ${fundedCapRejectionReason(capVerdict)} (over-cap rank ${capVerdict.rank}/${capVerdict.cap}).`,
      reasonCode: 'funded_account_cap_exceeded',
    }
  }

  try {
    const fraud = await userHasChargebackOrFraudFlag(payout.userId)
    if (fraud.flagged) {
      const disposition = classifyPayoutFraud({ accountSignals: fraud.signals })
      if (disposition.disposition !== 'deny') {
        console.warn(
          `[PrePayGate] non-conclusive fraud-awareness annotation on payout ${payout.id}: ${fraud.reason}`,
        )
        await logClaudeEvent({
          type: 'admin_action_proposed',
          surface: 'payout_nonconclusive_fraud_annotation',
          userId: payout.userId,
          data: { payoutRequestId: payout.id, signal: fraud.reason },
        }).catch(() => {})
      } else {
        return {
          outcome: 'deny',
          reason: `Pre-pay gate: account has chargeback/fraud signals — ${fraud.reason} Payout auto-denied per the 2026-06-11 policy; clear the fired signal before any payout can be considered.`,
          reasonCode: disposition.reasonCode ?? 'fraud_confirmed',
          customerMessage: disposition.customerMessage ?? undefined,
        }
      }
    }
  } catch (err: any) {

    return {
      outcome: 'review',
      reviewReason: 'data_unverifiable',
      reason: `Pre-pay gate: chargeback/fraud lookup failed (${err?.message ?? 'unknown'}). Could not confirm the account is clean. Queued for automatic retry.`,
    }
  }

  try {
    const { getUserById, updateUserDxCertification } = await import('@/lib/db')
    const traderRow = await getUserById(payout.userId)
    if (traderRow?.volumetricaUserId) {
      const { getSubscription } = await import('@/lib/volumetrica')
      const sub = await getSubscription(traderRow.volumetricaUserId)
      if (sub.success) {
        const cert = (sub.data as any)?.dxSelfCertification ?? null
        await updateUserDxCertification(payout.userId, cert)
        if (cert === 'PRO') {
          console.log("[PrePayGate] PRO data-feed user on payout [lib/payout-ai-pipeline.ts:1629]")
        }
      }
    }
  } catch (err: any) {
    console.warn('[PrePayGate] dx-certification refresh failed (non-blocking):', err?.message)
  }

  try {
    const { computeIdentityOverlapForPayout } = await import('@/lib/payout-identity-overlap')
    const overlap = await computeIdentityOverlapForPayout(payout.id)
    if (overlap && overlap.sharedBank.length > 0) {
      const peers = overlap.sharedBank.map(x => x.email).join(', ')

      try {
        const { lockUsersForReview } = await import('@/lib/fraud-lock')
        await lockUsersForReview(
          [payout.userId, ...overlap.sharedBank.map(x => x.userId)],
          { reason: 'shared_bank_ring', actor: 'system:prepay-gate' },
        )
      } catch (lockErr: any) {
        console.warn("[PrePayGate] shared-bank ring auto-lock failed (non-fatal) [lib/payout-ai-pipeline.ts:1650]")
      }
      const disposition = classifyPayoutFraud({ sharedPayoutDestination: true })
      return {
        outcome: 'deny',
        reason: `Pre-pay gate: this payout's bank account (routing+account) ALSO receives payouts for ${overlap.sharedBank.length} other user(s): ${peers}. Multiple identities cashing out to one bank account is confirmed ring-pattern fraud.`,
        reasonCode: disposition.reasonCode ?? 'fraud_confirmed',
        customerMessage: disposition.customerMessage ?? undefined,
      }
    }
  } catch (err: any) {
    console.warn('[PrePayGate] identity-overlap check failed:', err?.message)

    if (opts?.strictRingScreens) {
      return {
        outcome: 'review',
        reviewReason: 'data_unverifiable',
        reason: `Pre-pay gate: identity-overlap (shared-bank) screen could not run (${err?.message ?? 'unknown'}). Ring screen unverifiable — queued for automatic retry.`,
      }
    }
  }

  try {
    const { screenCopyTradePeers } = await import('@/lib/copy-trade-similarity')
    const copyScreen = await screenCopyTradePeers(payout.id)
    if (copyScreen.matches.length > 0) {
      const top = copyScreen.matches.slice(0, 3)
        .map(p => `${p.peerEmail} (${p.matchedTrades} matched trades, ${Math.round(p.similarity * 100)}% lock-step, their payout ${p.peerStatus})`)
        .join('; ')
      console.warn(
        `[PrePayGate] copy-trade similarity annotation on payout ${payout.id}: ${top}`,
      )
      await logClaudeEvent({
        type: 'admin_action_proposed',
        surface: 'payout_copy_trade_similarity_annotation',
        userId: payout.userId,
        data: {
          payoutRequestId: payout.id,
          matches: copyScreen.matches.length,
          top,
        },
      }).catch(() => {})
    }
    const collapsed = (copyScreen.coverage.viable > 0 && copyScreen.coverage.resolved === 0)
      || copyScreen.coverage.truncated
    if (collapsed) {
      const detail = copyScreen.coverage.truncated
        ? `candidate set truncated at the scan cap (${copyScreen.coverage.candidates} scanned)`
        : `all ${copyScreen.coverage.viable} viable peer(s) unresolvable (${copyScreen.coverage.unresolved.slice(0, 2).map(u => u.reason).join('; ')})`
      console.warn(`[PrePayGate] copy-trade screen coverage collapsed for ${payout.id}: ${detail}`)
    } else if (copyScreen.coverage.unresolved.length > 0) {
      console.warn(`[PrePayGate] copy-trade screen coverage partial for ${payout.id}:`,
        `${copyScreen.coverage.unresolved.length} unresolved of ${copyScreen.coverage.candidates} candidates`)
    }
  } catch (err: any) {
    console.warn('[PrePayGate] copy-trade similarity check failed:', err?.message)
  }

  return { outcome: 'pass', account }
}

const DISPATCHABLE_VERDICTS = new Set(['APPROVE'])

export async function enforcePayoutDispatchGate(payout: PayoutRequest): Promise<
  | { ok: true }
  | { ok: false; status: number; error: string; gate: string }
> {

  const evalStatus = String(payout.aiEvalStatus ?? '').trim().toLowerCase()
  if (evalStatus !== 'complete') {
    return {
      ok: false,
      status: 403,
      gate: evalStatus === 'running' ? 'ai_eval_running' : 'ai_eval_incomplete',
      error: evalStatus === 'running'
        ? 'Refusing to dispatch: Compliance Eval is still running. Wait for its final result and refresh.'
        : 'Refusing to dispatch: Compliance Eval does not have a settled result. Run the evaluator before any payout send.',
    }
  }
  const decision = String(payout.aiEvalDecision ?? '').trim().toUpperCase()
  if (!DISPATCHABLE_VERDICTS.has(decision)) {
    const notEvaluated = decision === ''
    return {
      ok: false,
      status: 403,
      gate: notEvaluated ? 'ai_not_evaluated' : 'ai_verdict',
      error: notEvaluated
        ? `Refusing to dispatch: this payout has not been run through the AI compliance ` +
          `evaluator, so the conduct / gambling / cross-account-hedging analysis never ran. ` +
          `Wait for the automatic evaluator to produce a clean APPROVE before sending.`
        : `Refusing to dispatch: the AI compliance evaluator's verdict on this payout is ` +
          `'${decision}', not APPROVE. The auto-eval path never pays a ${decision} payout — ` +
          `the underlying evidence must be re-evaluated to APPROVE first.`,
    }
  }
  const persistedEvidence = payout.aiEvalEvidence ?? null
  const evidenceValidation = validatePayoutApprovalRecord({
    payout,
    expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
    allowedStatuses: ['approved', 'paid'],
  })
  if (!evidenceValidation.ok) {
    return {
      ok: false,
      status: 403,
      gate: 'ai_approval_evidence_invalid',
      error:
        `Refusing to dispatch: the stored approval proof is incomplete or stale (${evidenceValidation.reason}). The automatic evaluator must replay it before payment.`,
    }
  }

  const gate = await runPrePayGate(payout, { strictRingScreens: true })
  if (gate.outcome === 'deny') {
    return { ok: false, status: 403, gate: 'prepay_deny', error: gate.reason }
  }
  if (gate.outcome === 'review') {
    return { ok: false, status: 403, gate: `prepay_review_${gate.reviewReason}`, error: gate.reason }
  }
  return { ok: true }
}

function buildPipelineEvidence(
  payout: PayoutRequest,
  report?: EvalReportLite,
  finalDecision?: LiteVerdict,
): Record<string, unknown> {
  const coverageTokens = Array.from(new Set(
    (report?.provider_data_coverage?.missing ?? []).filter(Boolean),
  ))
  return {
    v: PAYOUT_EVIDENCE_SCHEMA_VERSION,
    run: {
      mode: 'pipeline',
      evaluator_rev: PAYOUT_EVALUATOR_REVISION,
      payout_id: payout.id,
      user_id: payout.userId,
      account_id: payout.accountId,
      provider: strictImmutablePayoutProvider(payout),
      request_created_at: new Date(payout.createdAt).toISOString(),
      ...(report?.proof_contract_activated_at
        ? {
            proof_contract_activated_at:
              report.proof_contract_activated_at,
          }
        : {}),
      eval_generation: Number(payout.aiEvalGeneration ?? 0),
      deploy_sha: (process.env.VERCEL_GIT_COMMIT_SHA ?? '').slice(0, 12) || null,
    },
    adjudication: {
      decision: finalDecision ?? normalizeVerdict(report?.deterministic_verdict),
      reason_code: report?.reason_code ?? null,
      failed_rules: failedRulesFromReport(report),
      authority: 'server_deterministic',
    },

    approval_checks: Object.fromEntries(
      Object.entries(report?.checks ?? {}).map(([id, check]) => [
        id,
        (check as any)?.passed === true,
      ]),
    ),
    payment_terms:
      payout.tradeDataSnapshot?.payoutPaymentTerms ?? null,
    coverage_missing: coverageTokens,
    evidence_receipts: report?.evidence_receipts ?? {},
  }
}

function strictImmutablePayoutProvider(
  payout: Pick<PayoutRequest, 'accountId' | 'provider' | 'tradeDataSnapshot'>,
): 'wealthcharts' | 'volumetrica' | 'tradesea' | null {
  const canonical = (value: unknown) => {
    const provider = String(value ?? '').trim().toLowerCase()
    return provider === 'wealthcharts'
      || provider === 'volumetrica'
      || provider === 'tradesea'
      ? provider
      : null
  }
  const persisted = payout.provider == null
    ? null
    : canonical(payout.provider)
  const snapshotValue = payout.tradeDataSnapshot?.provider
  const snapshot = snapshotValue == null
    ? null
    : canonical(snapshotValue)
  if (
    (payout.provider != null && persisted == null)
    || (snapshotValue != null && snapshot == null)
    || (persisted != null && snapshot != null && persisted !== snapshot)
    || (
      payout.tradeDataSnapshot?.databaseAccountId != null
      && String(payout.tradeDataSnapshot.databaseAccountId).trim()
        !== String(payout.accountId).trim()
    )
  ) return null
  return snapshot ?? persisted
}

function buildGenerationBoundDenialEvidence(input: {
  payout: PayoutRequest
  reasonCode: string
  failedRules: readonly PayoutRuleId[]
  baseEvidence?: Record<string, unknown> | null
}): Record<string, unknown> | null {
  const provider = strictImmutablePayoutProvider(input.payout)
  if (provider !== 'wealthcharts' && provider !== 'volumetrica') return null
  const evalGeneration = Number(input.payout.aiEvalGeneration ?? 0)
  const binding = buildPayoutVerdictBinding({
    payoutId: input.payout.id,
    userId: input.payout.userId,
    accountId: input.payout.accountId,
    requestCreatedAt: input.payout.createdAt,
    provider,
    evaluatorRevision: PAYOUT_EVALUATOR_REVISION,
    evalGeneration,
    decision: 'DENY',
    reasonCode: input.reasonCode,
    failedRules: input.failedRules,
  })
  if (!binding) return null

  const base = input.baseEvidence ?? {}
  return {
    ...base,
    v: PAYOUT_EVIDENCE_SCHEMA_VERSION,
    run: {
      ...(base.run !== null
        && typeof base.run === 'object'
        && !Array.isArray(base.run)
          ? base.run as Record<string, unknown>
          : {}),
      ...binding.run,
      mode: 'pipeline',
    },
    adjudication: binding.adjudication,
  }
}

function expectedViolationProviderForPayout(
  payout: PayoutRequest,
): 'wealthcharts' | 'volumetrica' | null {
  const provider = strictImmutablePayoutProvider(payout)
  return provider === 'wealthcharts' || provider === 'volumetrica'
    ? provider
    : null
}

async function persistApplyTimeDenialProof(input: {
  payout: PayoutRequest
  reasonCode: string
  reason: string
  checks?: Record<string, any>
  customerMessage?: string | null
  failedRules: readonly PayoutRuleId[]
  confirmedFraud?: boolean
}): Promise<{
  evidence: Record<string, unknown>
  customerMessage: string
} | null> {
  const evidence = buildGenerationBoundDenialEvidence({
    payout: input.payout,
    reasonCode: input.reasonCode,
    failedRules: input.failedRules,
    baseEvidence: input.payout.aiEvalEvidence ?? null,
  })
  if (!evidence) return null
  const expectedProvider = expectedViolationProviderForPayout(input.payout)
  if (!expectedProvider) return null
  const validated = validatePayoutDenialBinding({
    evidence,
    expectedPayoutId: input.payout.id,
    expectedUserId: input.payout.userId,
    expectedAccountId: input.payout.accountId,
    expectedRequestCreatedAt: input.payout.createdAt,
    expectedProvider,
    expectedEvalGeneration: Number(input.payout.aiEvalGeneration ?? 0),
    expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
  })
  if (!validated.ok) return null
  const customerMessage = input.confirmedFraud
    ? (
        input.customerMessage?.trim()
        || CONFIRMED_FRAUD_CUSTOMER_MESSAGE
      )
    : buildServerOwnedPayoutDenialMessage({
        failedRules: failedRulesFromReceipt(validated.binding),
      })
  const persisted = await setPayoutAiEvalResult(input.payout.id, {
    evalGeneration: Number(input.payout.aiEvalGeneration ?? 0),
    decision: 'DENY',
    reasonCode: input.reasonCode,
    reasoning: input.reason,
    recommendedMessage: customerMessage,
    flags: [],
    evidence,
    fraudActionAuthorization: input.confirmedFraud ? {
      via: 'pipeline',
      by: 'pre-pay-gate',
      internalReason: input.reason,
      customerMessage,
    } : null,
  }).catch(() => false)
  return persisted ? { evidence, customerMessage } : null
}

function applyTimeRuleForReasonCode(reasonCode: string): PayoutRuleId | null {
  switch (reasonCode) {
    case 'marketing_account': return 'marketing_account'
    case 'funded_account_cap_exceeded': return 'funded_account_cap'
    case 'fraud_confirmed': return 'fraud_confirmed'
    case 'kyc_unverified': return 'kyc_unverified'

    default: return null
  }
}

async function reviewPayout(
  payout: PayoutRequest,
  reviewReason: ReviewReasonLite,
  detail: string,
  report?: EvalReportLite,
): Promise<EvalAndProposeResult> {
  const fallbackToken = `${reviewReason}_verification_pending`
  const evidence = buildPipelineEvidence(payout, report ?? {
    decision: 'REVIEW',
    provider_data_coverage: {
      complete: false,
      conductComplete: false,
      missing: [fallbackToken],
    },
  })

  const retryAt = new Date(Date.now() + 5 * 60_000).toISOString()
  const transitioned = await setPayoutAiEvalPending(payout.id, {
    evalGeneration: Number(payout.aiEvalGeneration),
    reasonCode: `evidence_pending_${reviewReason}`.slice(0, 64),
    reasoning: detail,
    evidence,
    retryAt,
  }).catch(err => {
    console.error('[payout-ai-pipeline] setPayoutAiEvalPending failed:', err?.message)
    return false
  })
  if (!transitioned) {
    return {
      outcome: 'skipped',
      reason: `Evidence-pending transition did not apply (${reviewReason}).`,
    }
  }
  await logClaudeEvent({
    type: 'cap_blocked',
    surface: 'payout_evidence_pending',
    userId: payout.userId,
    data: {
      payoutRequestId: payout.id,
      reviewReason,
      reason: detail.slice(0, 500),
      automaticRetry: true,
    },
  }).catch(() => {})
  return {
    outcome: 'evidence_pending',
    reason: `${reviewReason}: ${detail.slice(0, 200)}`,
  }
}

export async function evalAndProposeIfClaimable(
  payoutId: string,
  origin: string,
): Promise<EvalAndProposeResult> {

  if (!isPayoutAutoEvalEnabled()) {
    return { outcome: 'skipped', reason: 'auto-eval paused; payout remains queued for automatic retry' }
  }
  const claimed = await claimOnePayoutForAiEval(payoutId).catch(err => {
    console.error('[payout-ai-pipeline] claim error:', err?.message)
    return null
  })
  if (!claimed) return { outcome: 'skipped', reason: 'already claimed' }
  return runPayoutEvalAndPropose(claimed, origin)
}

export function canApplyStoredPayoutVerdict(
  status: unknown,
  decision: unknown,
): boolean {
  const normalizedStatus = String(status ?? '').trim().toLowerCase()
  const normalizedDecision = String(decision ?? '').trim().toUpperCase()
  return normalizedStatus === 'pending'
    || normalizedStatus === 'pending_review'
    || (
      normalizedStatus === 'awaiting_kyc'
      && normalizedDecision === 'DENY'
    )
}

export async function applyStoredVerdict(
  payout: PayoutRequest,
  origin: string,
): Promise<EvalAndProposeResult> {
  const rawStoredDecision = String((payout as any).aiEvalDecision ?? '').trim().toUpperCase()
  const verdict = normalizeVerdict(rawStoredDecision)
  const storedReasonCode = (payout as any).aiEvalReasonCode as string | null | undefined
  if (!canApplyStoredPayoutVerdict(payout.status, rawStoredDecision)) {
    return {
      outcome: 'skipped',
      reason: `status=${payout.status}, decision=${rawStoredDecision || '(none)'} is not recoverable`,
    }
  }
  if (isConfirmedFraudReasonCode(storedReasonCode)) {
    return {
      outcome: 'skipped',
      reason: 'confirmed-fraud verdict requires an action command (owned by the command consumer)',
    }
  }
  const persistedEvidence = (payout.aiEvalEvidence ?? {}) as any
  if (
    persistedEvidence?.run?.evaluator_rev !== PAYOUT_EVALUATOR_REVISION
    || persistedEvidence?.v !== PAYOUT_EVIDENCE_SCHEMA_VERSION
  ) {
    return {
      outcome: 'skipped',
      reason: 'stored verdict predates the current evidence contract and must be re-evaluated',
    }
  }
  if (rawStoredDecision !== 'APPROVE' && rawStoredDecision !== 'DENY') {
    return {
      outcome: 'skipped',
      reason: `stored decision '${rawStoredDecision || '(none)'}' is nonterminal or noncanonical and must be re-evaluated`,
    }
  }
  if (rawStoredDecision === 'APPROVE') {
    const approvalEvidence = validatePayoutApprovalRecord({
      payout,
      expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
      allowedStatuses: ['pending', 'pending_review'],
    })
    if (!approvalEvidence.ok) {
      return {
        outcome: 'skipped',
        reason: `stored approval proof is invalid and must be re-evaluated: ${approvalEvidence.reason}`,
      }
    }
  } else {
    const expectedProvider = expectedViolationProviderForPayout(payout)
    const denialEvidence = expectedProvider
      ? validatePayoutDenialBinding({
          evidence: persistedEvidence,
          expectedPayoutId: payout.id,
          expectedUserId: payout.userId,
          expectedAccountId: payout.accountId,
          expectedRequestCreatedAt: payout.createdAt,
          expectedProvider,
          expectedEvalGeneration: Number(payout.aiEvalGeneration ?? 0),
          expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
        })
      : { ok: false as const, reason: 'provider is outside the WealthCharts/DeepCharts terminal contract' }
    if (!denialEvidence.ok) {
      return {
        outcome: 'skipped',
        reason: `stored denial proof is invalid and must be re-evaluated: ${denialEvidence.reason}`,
      }
    }
  }

  const persistedRunStamp = ((payout as any).aiEvalEvidence as any)?.run ?? null
  const persistedRunMode = persistedRunStamp?.mode ?? null
  const runStampIsCurrent = Number(persistedRunStamp?.eval_generation)
    === Number(payout.aiEvalGeneration ?? 0)
  if (persistedRunMode === 'persist_only' && runStampIsCurrent && verdict !== 'REVIEW') {
    return { outcome: 'skipped', reason: 'persist-only verdict is evidence without apply authority — the automatic claim loop will re-evaluate it through the enforce path' }
  }
  const reason =
    ((payout as any).aiEvalMessage as string | null)
    || ((payout as any).aiEvalReasoning as string | null)
    || 'AI eval recommendation applied by cron sweep.'

  const aiEvalReasoning = ((payout as any).aiEvalReasoning as string | null) ?? null
  const aiEvalMessage = ((payout as any).aiEvalMessage as string | null) ?? null

  const storedReviewReason: ReviewReasonLite =
    (((payout as any).reviewReason as ReviewReasonLite | null | undefined)) ?? 'integrity'

  if (verdict === 'DENY') {
    const transitioned = await applyDeny(payout.id, reason, {
      evalGeneration: Number(payout.aiEvalGeneration ?? 0),
      expectedDecisions: ['DENY', 'DENY_AND_TERMINATE'],
      reasonCode: storedReasonCode ?? 'payout_rule_violation',
      customerMessage: aiEvalMessage,
      denialEvidence: persistedEvidence,
    })
    if (transitioned) void (async () => {
      try {
        const [user, account] = await Promise.all([
          getUserById(payout.userId).catch(() => null),
          getAccountById(payout.accountId).catch(() => null),
        ])
        if (user) {
          const discordResult = await postPayoutAutoDenyAlert({
            payoutId: payout.id,
            amount: Number(payout.amount),
            traderName: user.name || 'trader',
            traderEmail: user.email || 'unknown',
            kycStatus: (user as any).kycStatus ?? null,
            accountId: resolvePayoutProviderContext(payout, account).accountReference,
            violationsSummary: aiEvalReasoning ?? '',
            conductRationale: null,
          })
          if (!discordResult.ok) {
            throw new Error(discordResult.error || 'Discord did not accept the payout denial alert')
          }
        }
      } catch (err: any) {
        console.error('[payout-ai-pipeline] stored-verdict auto-deny Discord post failed:', err?.message)
      }
    })()
    if (transitioned) {
      await fireAutoActionNotifications({
        payout,
        outcome: 'denied',
        recommendedMessage: aiEvalMessage,
        violationsSummary: aiEvalReasoning,
        conductRationale: null,
        denialReasonCode: storedReasonCode ?? 'payout_rule_violation',
        denialEvidence: persistedEvidence,
      })
    }
    return { outcome: 'denied', reason }
  }

  if (verdict === 'REVIEW') {
    return reviewPayout(payout, storedReviewReason, aiEvalReasoning || reason)
  }

  const gate = await runPrePayGate(payout, { strictRingScreens: true })
  if (gate.outcome === 'deny') {
    const gateReasonCode = gate.reasonCode
      ?? (isConfirmedFraudReasonCode(gate.reasonCode)
        ? 'fraud_confirmed'
        : 'payout_eligibility_failed')
    const gateRule = applyTimeRuleForReasonCode(gateReasonCode)
    if (!gateRule) {
      return reviewPayout(
        payout,
        'data_unverifiable',
        `Stored-verdict pre-pay finding '${gateReasonCode}' has no exact terminal violation contract. Automatic replay is required.`,
      )
    }
    const gateDenial = await persistApplyTimeDenialProof({
      payout,
      reasonCode: gateReasonCode,
      reason: gate.reason,
      customerMessage: isConfirmedFraudReasonCode(gateReasonCode)
        ? gate.customerMessage
        : null,
      failedRules: [gateRule],
      confirmedFraud: isConfirmedFraudReasonCode(gateReasonCode),
    })
    if (!gateDenial) {
      return reviewPayout(
        payout,
        'data_unverifiable',
        `Stored-verdict pre-pay finding '${gateReasonCode}' could not persist a current violation proof. Automatic retry scheduled.`,
      )
    }
    const {
      evidence: gateDenialEvidence,
      customerMessage: gateCustomerMessage,
    } = gateDenial
    if (isConfirmedFraudReasonCode(gate.reasonCode)) {

      if (!isConfirmedFraudAutoFinalizeEnabled()) {
        return {
          outcome: 'eval_failed',
          reason: 'Pre-pay gate confirmed fraud; finalize command is queued while automatic fraud finalization is disabled.',
        }
      }
      const finalized = await finalizeConfirmedFraudDenial({
        payout,
        internalReason: gate.reason,
        customerMessage: gateCustomerMessage,
        violationsSummary: gate.reason,
        denialEvidence: gateDenialEvidence,
      })
      if (!finalized) {
        return { outcome: 'eval_failed', reason: 'Pre-pay fraud gate could not reject the payout because a payment rail is already in flight.' }
      }
    } else {
      const transitioned = await applyDeny(payout.id, gate.reason, {
        evalGeneration: Number(payout.aiEvalGeneration ?? 0),
        expectedDecisions: ['DENY'],
        reasonCode: gateReasonCode,
        customerMessage: gateCustomerMessage,
        denialEvidence: gateDenialEvidence,
      })
      if (transitioned) {
        await fireAutoActionNotifications({
          payout,
          outcome: 'denied',
          recommendedMessage: gateCustomerMessage,
          violationsSummary: gate.reason,
          conductRationale: null,
          denialReasonCode: gateReasonCode,
          denialEvidence: gateDenialEvidence,
        })
      }
    }
    return { outcome: 'denied', reason: gate.reason }
  }
  if (gate.outcome === 'review') {
    return reviewPayout(payout, gate.reviewReason, gate.reason)
  }

  const tradeseaReleaseReview =
    await enforceTradeseaPayoutAutoApprovalCapability(payout, gate.account)
  if (tradeseaReleaseReview) return tradeseaReleaseReview

  const proposeEndpoint = dispatchProposeEndpoint(payout.paymentMethod)
  const railAutoSendEnabled =
    proposeEndpoint != null && isPayoutRailAutoSendEnabled(payout.paymentMethod)

  const noteSuffix = `\n[auto-approved from stored verdict at ${new Date().toISOString()}]`
  const approvalApplication = await applyTerminalPayoutApproval({
    payoutRequestId: payout.id,
    evalGeneration: Number(payout.aiEvalGeneration ?? 0),
    authorizedVia: 'stored_recovery',
    note: noteSuffix,
  })
  if (!approvalApplication.applied) {
    return {
      outcome: approvalApplication.reason === 'tradesea_unavailable'
        ? 'evidence_pending'
        : 'eval_failed',
      reason: `Stored terminal approval was not committed: ${approvalApplication.detail}`,
    }
  }

  await logClaudeEvent({
    type: 'admin_approved',
    surface: 'auto_approve',
    userId: payout.userId,
    data: {
      payoutRequestId: payout.id,
      amount: payout.amount,
      verdict,
      source: 'stuck_verdict_sweep',
      dispatchCommandId: approvalApplication.command.id,
      dispatchAttemptId: approvalApplication.command.executionAttemptId,
      paymentRail: approvalApplication.paymentRail,
    },
  }).catch(() => {})

  await fireAutoActionNotifications({
    payout,
    outcome: 'approved',
    recommendedMessage: aiEvalMessage,
    violationsSummary: aiEvalReasoning,
    conductRationale: null,
  })

  return {
    outcome: 'approved',
    reason: railAutoSendEnabled
      ? 'Compliance approved; durable payment dispatch is queued.'
      : proposeEndpoint
        ? `Compliance approved; payment dispatch command is durable while ${proposeEndpoint} automatic execution is disabled.`
        : `Compliance approved; payment method '${payout.paymentMethod ?? '(none)'}' is durably queued for system remediation.`,
  }
}

const CONFIRMED_FRAUD_SAFE_RAIL_SQL = `(
  mercury_transaction_id IS NULL
  AND (
    (
      mercury_send_status IS NULL
      AND mercury_request_id IS NULL
      AND mercury_execution_attempt_id IS NULL
    )
    OR (
      mercury_send_status = 'proposing_v2'
      AND mercury_request_id IS NULL
    )
    OR (
      mercury_send_status = 'failed'
      AND mercury_request_id IS NULL
      AND mercury_execution_attempt_id IS NOT NULL
    )
    OR mercury_send_status IN ('rejected', 'cancelled')
  )
  AND (
    (
      wise_send_status IS NULL
      AND wise_transfer_id IS NULL
      AND wise_execution_attempt_id IS NULL
    )
    OR (
      wise_send_status = 'proposing_v2'
      AND wise_transfer_id IS NULL
    )
    OR (
      wise_send_status = 'failed'
      AND wise_transfer_id IS NULL
      AND wise_execution_attempt_id IS NOT NULL
    )
    OR wise_send_status IN ('cancelled', 'funds_refunded')
  )
)`

async function loadCurrentDenialBinding(payoutId: string): Promise<{
  userId: string
  accountId: string
  requestCreatedAt: string
  provider: 'wealthcharts' | 'volumetrica'
} | null> {
  const { rows } = await sql.query(
    `SELECT pr.account_id,
            pr.user_id,
            pr.created_at,
            pr.provider AS payout_provider,
            pr.trade_data_snapshot,
            a.provider AS account_provider,
            a.external_account_id,
            a.volumetrica_account_id
       FROM payout_requests pr
       LEFT JOIN accounts a ON a.id = pr.account_id
      WHERE pr.id = $1
      LIMIT 1`,
    [payoutId],
  )
  const row = rows[0]
  if (!row) return null
  const attribution = resolveStrictPayoutProviderAttribution({
    accountId: row.account_id,
    provider: row.payout_provider,
    tradeDataSnapshot: row.trade_data_snapshot,
  }, row.account_provider == null ? null : {
    provider: row.account_provider,
    externalAccountId: row.external_account_id,
    volumetricaAccountId: row.volumetrica_account_id,
  })
  if (
    attribution.kind !== 'resolved'
    || (
      attribution.provider !== 'wealthcharts'
      && attribution.provider !== 'volumetrica'
    )
  ) {
    return null
  }
  const requestCreatedAt = new Date(row.created_at).toISOString()
  return {
    userId: String(row.user_id),
    accountId: String(row.account_id),
    requestCreatedAt,
    provider: attribution.provider,
  }
}

export async function applyDeny(
  payoutId: string,
  reason: string,
  opts: {
    confirmedFraud?: boolean
    evalGeneration: number
    expectedDecisions: string[]

    reasonCode: string

    customerMessage?: string | null

    denialEvidence: unknown
  },
): Promise<boolean> {
  if (
    !Number.isInteger(opts.evalGeneration)
    || opts.evalGeneration < 0
    || opts.expectedDecisions.length === 0
    || !opts.reasonCode.trim()
  ) {
    return false
  }
  const currentBinding = await loadCurrentDenialBinding(payoutId).catch(() => null)
  if (!currentBinding) return false
  const denialValidation = validatePayoutDenialBinding({
    evidence: opts.denialEvidence,
    expectedPayoutId: payoutId,
    expectedUserId: currentBinding.userId,
    expectedAccountId: currentBinding.accountId,
    expectedRequestCreatedAt: currentBinding.requestCreatedAt,
    expectedProvider: currentBinding.provider,
    expectedEvalGeneration: opts.evalGeneration,
    expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
  })
  if (!denialValidation.ok) {
    console.error(
      `[payout-ai-pipeline] refused unproven DENY for ${payoutId}:`,
      denialValidation.reason,
    )
    return false
  }
  const customerMessage = opts.confirmedFraud === true
    ? null
    : buildServerOwnedPayoutDenialMessage({
        failedRules: failedRulesFromReceipt(denialValidation.binding),
      }).slice(0, 4000)
  const noticeIdempotencyKey =
    `payout-denied-${payoutId}-g${opts.evalGeneration}`
  const denyFlip = await payoutReadWriteQuery(
    `WITH eligible AS MATERIALIZED (
       SELECT pr.id, pr.user_id
         FROM payout_requests AS pr
        WHERE pr.id = $1
          AND pr.status IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')
          AND pr.ai_eval_status = 'complete'
          AND pr.ai_eval_generation = $5
          AND UPPER(COALESCE(pr.ai_eval_decision, '')) = ANY($6::text[])
          AND pr.ai_eval_evidence = $9::jsonb
          AND ${CONFIRMED_FRAUD_SAFE_RAIL_SQL}
        FOR UPDATE
     ), customer_notice AS (
       INSERT INTO payout_customer_notice_outbox (
         payout_request_id, eval_generation, notice_type, status,
         reason_code, customer_message, provider_idempotency_key,
         attempts, claimed_at, next_attempt_at, created_at, updated_at
       )
       SELECT
         eligible.id, $5, 'rejected_generic', 'pending',
         $7, $8, $10,
         0, NULL, NOW(), NOW(), NOW()
         FROM eligible
        WHERE NOT $4::boolean
       ON CONFLICT (payout_request_id, eval_generation, notice_type)
       DO UPDATE
          SET updated_at = payout_customer_notice_outbox.updated_at
        WHERE payout_customer_notice_outbox.reason_code
                IS NOT DISTINCT FROM EXCLUDED.reason_code
          AND payout_customer_notice_outbox.customer_message
                = EXCLUDED.customer_message
          AND payout_customer_notice_outbox.provider_idempotency_key
                = EXCLUDED.provider_idempotency_key
          AND payout_customer_notice_outbox.status
                IN ('pending', 'sending', 'failed', 'sent')
       RETURNING payout_request_id
     ), denied AS (
     UPDATE payout_requests AS pr
       SET status = 'rejected',
           rejection_reason = $2,
           review_reason = NULL,
           reviewed_at = NOW(),
           admin_notes = COALESCE(admin_notes, '') || $3,

           ai_eval_status = 'complete',
           ai_eval_decision = 'DENY',
           ai_eval_reason_code = CASE WHEN $4::boolean THEN 'fraud_confirmed' ELSE $7 END,
           ai_eval_reasoning = $2,
           ai_eval_message = CASE WHEN $4::boolean THEN NULL ELSE COALESCE($8, ai_eval_message) END,
           ai_eval_evidence = jsonb_set(
             jsonb_set(
               COALESCE(ai_eval_evidence, '{}'::jsonb),
               '{adjudication}',
               COALESCE(ai_eval_evidence->'adjudication', '{}'::jsonb)
                 || jsonb_build_object(
                   'decision', 'DENY',
                   'reason_code', CASE WHEN $4::boolean THEN 'fraud_confirmed' ELSE $7 END,
                   'authority', 'server_deterministic'
                 ),
               true
             ),
             '{decision_application}',
             jsonb_build_object(
               'decision', 'DENY',
               'reason_code', CASE WHEN $4::boolean THEN 'fraud_confirmed' ELSE $7 END,
               'applied_at', NOW(),
               'confirmed_fraud', $4::boolean
             ),
             true
           ),
           fraud_denial_email_status = CASE WHEN $4::boolean THEN 'pending' ELSE fraud_denial_email_status END,
           fraud_denial_email_generation = CASE
             WHEN $4::boolean THEN COALESCE(fraud_denial_email_generation, 0) + 1
             ELSE fraud_denial_email_generation
           END,
           fraud_denial_email_attempts = CASE WHEN $4::boolean THEN 0 ELSE fraud_denial_email_attempts END,
           fraud_denial_email_claimed_at = CASE WHEN $4::boolean THEN NULL ELSE fraud_denial_email_claimed_at END,
           fraud_denial_email_sent_at = CASE WHEN $4::boolean THEN NULL ELSE fraud_denial_email_sent_at END,
           fraud_denial_email_last_error = CASE WHEN $4::boolean THEN NULL ELSE fraud_denial_email_last_error END,
           mercury_send_status = CASE
             WHEN mercury_send_status = 'proposing_v2' THEN NULL
             ELSE mercury_send_status
           END,
           mercury_execution_attempt_id = CASE
             WHEN mercury_send_status = 'proposing_v2' THEN NULL
             ELSE mercury_execution_attempt_id
           END,

           mercury_send_failure_reason = CASE
             WHEN mercury_send_status = 'proposing_v2' AND mercury_execution_attempt_id IS NOT NULL
             THEN 'Defused proposing_v2 claim (attempt ' || mercury_execution_attempt_id || ') by guarded denial at ' || NOW()::text
             ELSE mercury_send_failure_reason
           END,
           wise_send_status = CASE
             WHEN wise_send_status = 'proposing_v2' THEN NULL
             ELSE wise_send_status
           END,
           wise_execution_attempt_id = CASE
             WHEN wise_send_status = 'proposing_v2' THEN NULL
             ELSE wise_execution_attempt_id
           END,
           wise_send_failure_reason = CASE
             WHEN wise_send_status = 'proposing_v2' AND wise_execution_attempt_id IS NOT NULL
             THEN 'Defused proposing_v2 claim (attempt ' || wise_execution_attempt_id || ') by guarded denial at ' || NOW()::text
             ELSE wise_send_failure_reason
           END,
           updated_at = NOW()
       FROM eligible
      WHERE pr.id = eligible.id
        AND (
          $4::boolean
          OR EXISTS (
            SELECT 1
              FROM customer_notice
             WHERE customer_notice.payout_request_id = eligible.id
          )
        )
     RETURNING pr.id, pr.user_id
     ), revoked_certificates AS (
       UPDATE payout_certificates AS pc
          SET revoked_at = COALESCE(pc.revoked_at, NOW())
         FROM denied
        WHERE pc.payout_request_id = denied.id
       RETURNING pc.id
     )
     SELECT id, user_id FROM denied`,
    [
      payoutId,
      reason.slice(0, 2000),
      `\n[auto-rejected by AI eval at ${new Date().toISOString()}: ${reason.slice(0, 200)}]`,
      opts.confirmedFraud === true,
      opts.evalGeneration,
      opts.expectedDecisions.map(value => value.toUpperCase()),
      opts.reasonCode.slice(0, 64),
      customerMessage,
      JSON.stringify(opts.denialEvidence),
      noticeIdempotencyKey,
    ],
  )

  if (denyFlip.rowCount && denyFlip.rowCount > 0) {
    void recordPayoutTransition(payoutId, null, 'rejected', {
      actor: 'system',
      actorKind: 'system',
      message: 'Your payout was not approved. Please check your email for the details and next steps.',
    })
  }
  const transitioned = (denyFlip.rowCount ?? 0) > 0
  if (transitioned) {
    const userId = denyFlip.rows[0]?.user_id
    if (userId) await reconcilePayoutClubRole(String(userId), 'payout-denial')
    await logClaudeEvent({
      type: 'admin_rejected',
      surface: 'auto_reject',
      data: { payoutRequestId: payoutId, reason: reason.slice(0, 500) },
    }).catch(() => {})
  }
  return transitioned
}

function dispatchProposeEndpoint(paymentMethod: string | null | undefined): string | null {
  const m = String(paymentMethod ?? '').toLowerCase()
  if (m === 'ach' || m === 'wire' || m === 'international_wire') return 'mercury-propose'
  if (m === 'wise') return 'wise-propose'
  return null
}

export function payoutRailSendEnabledForPolicy(
  paymentMethod: string | null | undefined,
  policy: { mercury_send_enabled?: unknown; wise_send_enabled?: unknown },
): boolean {
  const endpoint = dispatchProposeEndpoint(paymentMethod)
  if (endpoint === 'wise-propose') return policy.wise_send_enabled === true
  if (endpoint === 'mercury-propose') return policy.mercury_send_enabled === true
  return false
}

export function isPayoutRailAutoSendEnabled(paymentMethod: string | null | undefined): boolean {
  try {
    return payoutRailSendEnabledForPolicy(paymentMethod, loadBotConfig().botPolicy)
  } catch (err: any) {
    console.error('[payout-ai-pipeline] rail-policy read failed — pausing auto-send:', err?.message)
    return false
  }
}

export type PayoutSpeed = 'instant' | 'standard'

export function payoutSpeedForMethod(paymentMethod: string | null | undefined): PayoutSpeed {
  const m = String(paymentMethod ?? '').toLowerCase()
  if (m === 'ach') return 'instant'
  return 'standard'
}

function normalizeVerdict(v: any): LiteVerdict {
  if (typeof v !== 'string') return 'REVIEW'
  switch (v.toUpperCase().trim()) {
    case 'APPROVE':
    case 'APPROVE_WITH_WARNING':
      return 'APPROVE'
    case 'REVIEW':
    case 'HOLD_VERIFICATION':
    case 'FLAG_FOR_REVIEW':
      return 'REVIEW'
    case 'DENY':
    case 'DENY_AND_TERMINATE':
      return 'DENY'
    default:
      return 'REVIEW'
  }
}

function configuredPayoutModelFlagPolicy(): PayoutModelFlagPolicy {
  try {
    const policy = loadBotConfig().botPolicy.payout_model_flag_policy
    return {
      botRuleKey: policy.bot_rule_key,
      requireServerRuleForHardFlags: policy.require_server_rule_for_hard_flags,
    }
  } catch (err: any) {

    console.error('[payout-ai-pipeline] model-flag policy read failed — bot flags require server rule:', err?.message)
    return {
      botRuleKey: 'bot_like_execution',
      requireServerRuleForHardFlags: true,
    }
  }
}

function guardEvalReportModelJudgment(report: EvalReportLite): PayoutModelFlagGuardResult {
  return guardPayoutModelJudgment({
    modelVerdict: normalizeVerdict(report.llm_verdict ?? report.decision),
    deterministicVerdict: normalizeVerdict(report.deterministic_verdict),
    gamblingFlags: Array.isArray(report.gambling_flags) ? report.gambling_flags : [],
    serverConductFlags: report.conduct_flags as Record<string, unknown> | undefined,
    policy: configuredPayoutModelFlagPolicy(),

    serverConfirmedExternalRuleKeys: [],
  })
}

export function resolveStrictPayoutEvalDecision(
  report: EvalReportLite,
  payoutBinding?: Pick<
    PayoutRequest,
    | 'id'
    | 'userId'
    | 'accountId'
    | 'createdAt'
    | 'aiEvalGeneration'
    | 'tradeDataSnapshot'
  >,
): LiteVerdict {
  const detVerdict = normalizeVerdict(report.deterministic_verdict)
  if (report.fraud_disposition?.disposition === 'deny') return 'DENY'
  if (detVerdict === 'DENY') return 'DENY'
  if (detVerdict === 'REVIEW') return 'REVIEW'
  if (
    report.fraud_disposition?.disposition === 'review'
    || report.fraud_disposition?.disposition === 'data_unverifiable'
  ) return 'REVIEW'

  if (
    String(report.deterministic_verdict ?? '').trim().toUpperCase()
      !== 'APPROVE'
  ) return 'REVIEW'

  return 'APPROVE'
}

async function fireAutoActionNotifications(input: {
  payout: PayoutRequest
  outcome: PayoutAutoActionOutcome
  recommendedMessage: string | null | undefined
  violationsSummary: string | null | undefined
  conductRationale: string[] | null | undefined
  denialReasonCode?: string | null
  denialEvidence?: unknown
}): Promise<void> {
  if (input.outcome === 'denied') {
    const currentBinding =
      await loadCurrentDenialBinding(input.payout.id).catch(() => null)
    const denialValidation = currentBinding
      ? validatePayoutDenialBinding({
          evidence: input.denialEvidence,
          expectedPayoutId: input.payout.id,
          expectedUserId: currentBinding.userId,
          expectedAccountId: currentBinding.accountId,
          expectedRequestCreatedAt: currentBinding.requestCreatedAt,
          expectedProvider: currentBinding.provider,
          expectedEvalGeneration: Number(input.payout.aiEvalGeneration ?? 0),
          expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
        })
      : { ok: false as const, reason: 'current provider/account binding is unresolved' }
    if (!denialValidation.ok) {
      console.error(
        `[payout-ai-pipeline] suppressed unproven denial notice for ${input.payout.id}:`,
        denialValidation.reason,
      )
      return
    }
  }

  let user: any = null
  let account: any = null
  try {
    [user, account] = await Promise.all([
      getUserById(input.payout.userId).catch(() => null),
      getAccountById(input.payout.accountId).catch(() => null),
    ])
  } catch (err: any) {
    console.error('[payout-ai-pipeline] notification lookup failed:', err?.message)
  }

  const amount = Number(input.payout.amount)
  const recommendedMsg = input.recommendedMessage ?? null
  const traderEmail = user?.email ?? null
  const providerContext = resolvePayoutProviderContext(input.payout, account)

  try {
    const result = await sendAdminPayoutAutoActionEmail({
      outcome: input.outcome,
      payoutId: input.payout.id,
      amount,
      traderName: user?.name ?? null,
      traderEmail,

      accountId: providerContext.accountReference,
      provider: providerContext.provider,
      recommendedMessageToTrader: recommendedMsg,
      violationsSummary: input.violationsSummary ?? null,
      conductRationale: input.conductRationale ?? null,
    })
    if (!result.success) {
      throw new Error(
        result.error
          || 'Admin payout-action email was not accepted by the email provider',
      )
    }
  } catch (err: any) {
    console.error("[payout-ai-pipeline] admin email failed [lib/payout-ai-pipeline.ts:2798]")
  }

  if (input.outcome === 'approved' || input.outcome === 'approved_with_warning') {
    void (async () => {
      try {
        await postPayoutAutoApproveAlert({
          payoutId: input.payout.id,
          amount,
          traderName: user?.name || 'trader',
          traderEmail: traderEmail || 'unknown',
          kycStatus: (user as any)?.kycStatus ?? null,
          accountId: providerContext.accountReference,
          withWarning: input.outcome === 'approved_with_warning',
          warningDetail: input.violationsSummary ?? null,
          paymentMethod: input.payout.paymentMethod ?? null,
        })
      } catch (err: any) {
        console.error('[payout-ai-pipeline] auto-approve Discord post failed:', err?.message)
      }
    })()
  }
}

const CONFIRMED_FRAUD_OUTBOX_STATES = new Set(['pending', 'sending', 'failed', 'sent'])
const CONFIRMED_FRAUD_RAIL_CONFLICT_MARKER = '[URGENT-CONFIRMED-FRAUD-RAIL-CONFLICT]'
const CONFIRMED_FRAUD_RAIL_CONFLICT_LIKE = `%${CONFIRMED_FRAUD_RAIL_CONFLICT_MARKER}%`

const CONFIRMED_FRAUD_RAIL_CONFLICT_SQL = `(
  COALESCE(status, '') NOT IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')
  OR NOT ${CONFIRMED_FRAUD_SAFE_RAIL_SQL}
)`

function isConfirmedFraudOutboxState(value: unknown): boolean {
  return CONFIRMED_FRAUD_OUTBOX_STATES.has(String(value ?? ''))
}

async function reconcilePayoutClubRole(userId: string, context: string): Promise<void> {
  try {
    const { isDiscordConfigured, syncDiscordRoleForUser } = await import('@/lib/discord')
    if (isDiscordConfigured()) {
      const result = await syncDiscordRoleForUser(userId)
      if (!result.success) throw new Error(result.error || 'Discord role sync was not accepted')
    }
  } catch (err: any) {

    console.error(`[payout-ai-pipeline] ${context} role reconciliation failed:`, err?.message)
  }
}

function railConflictSummary(row: any): string {
  const state = (value: unknown) => String(value ?? '').trim() || 'none'
  return [
    `payout_status=${state(row?.status)}`,
    `mercury_request=${row?.mercury_request_id ? 'present' : 'none'}`,
    `mercury_transaction=${row?.mercury_transaction_id ? 'present' : 'none'}`,
    `mercury_status=${state(row?.mercury_send_status)}`,
    `wise_transfer=${row?.wise_transfer_id ? 'present' : 'none'}`,
    `wise_status=${state(row?.wise_send_status)}`,
  ].join(', ')
}

export interface ConfirmedFraudRailConflictEscalation {
  outcome: 'escalated' | 'already_escalated' | 'not_applicable'
  adminNotified: boolean
  discordNotified: boolean
}

export async function escalateConfirmedFraudRailConflict(input: {
  payout: PayoutRequest
  internalReason: string
}): Promise<ConfirmedFraudRailConflictEscalation> {
  const durableNote =
    `\n${CONFIRMED_FRAUD_RAIL_CONFLICT_MARKER} ${new Date().toISOString()} ` +
    'Confirmed fraud was detected after a payout rail had been claimed or entered flight. ' +
    'Automatic rejection was blocked. Stop or recover the payment and resolve this payout manually immediately.'
  const marked = await sql.query(
    `WITH typed AS (
       UPDATE payout_requests
          SET admin_notes = CASE
                WHEN COALESCE(admin_notes, '') LIKE $3 THEN COALESCE(admin_notes, '')
                ELSE COALESCE(admin_notes, '') || $2
              END,
              ai_eval_status = 'complete',
              ai_eval_decision = 'DENY',
              ai_eval_reason_code = 'fraud_confirmed',
              ai_eval_reasoning = $4,
              ai_eval_message = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND status <> 'rejected'
          AND ai_eval_generation = $5
          AND ${CONFIRMED_FRAUD_RAIL_CONFLICT_SQL}
        RETURNING id, status, mercury_request_id, mercury_transaction_id,
                  mercury_send_status, wise_transfer_id, wise_send_status,
                  fraud_rail_admin_notified_at, fraud_rail_discord_notified_at
     ), revoked_certificates AS (
       UPDATE payout_certificates AS pc
          SET revoked_at = COALESCE(pc.revoked_at, NOW())
         FROM typed
        WHERE pc.payout_request_id = typed.id
       RETURNING pc.id
     )
     SELECT * FROM typed`,
    [
      input.payout.id,
      durableNote,
      CONFIRMED_FRAUD_RAIL_CONFLICT_LIKE,
      input.internalReason.slice(0, 2000),
      Number(input.payout.aiEvalGeneration ?? 0),
    ],
  )

  if (marked.rows.length === 0) {
    return {
      outcome: 'not_applicable',
      adminNotified: false,
      discordNotified: false,
    }
  }

  const railRow = marked.rows[0]
  const [adminClaim, discordClaim] = await Promise.all([
    sql.query(
      `UPDATE payout_requests
          SET fraud_rail_admin_claimed_at = NOW(),
              fraud_rail_admin_attempts = COALESCE(fraud_rail_admin_attempts, 0) + 1,
              fraud_rail_admin_last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND status <> 'rejected'
          AND ${CONFIRMED_FRAUD_RAIL_CONFLICT_SQL}
          AND fraud_rail_admin_notified_at IS NULL
          AND (
            fraud_rail_admin_claimed_at IS NULL
            OR fraud_rail_admin_claimed_at < NOW() - INTERVAL '10 minutes'
          )
        RETURNING id`,
      [input.payout.id],
    ),
    sql.query(
      `UPDATE payout_requests
          SET fraud_rail_discord_claimed_at = NOW(),
              fraud_rail_discord_attempts = COALESCE(fraud_rail_discord_attempts, 0) + 1,
              fraud_rail_discord_last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND status <> 'rejected'
          AND ${CONFIRMED_FRAUD_RAIL_CONFLICT_SQL}
          AND fraud_rail_discord_notified_at IS NULL
          AND (
            fraud_rail_discord_claimed_at IS NULL
            OR fraud_rail_discord_claimed_at < NOW() - INTERVAL '10 minutes'
          )
        RETURNING id`,
      [input.payout.id],
    ),
  ])
  const adminClaimed = adminClaim.rows.length > 0
  const discordClaimed = discordClaim.rows.length > 0
  if (!adminClaimed && !discordClaimed) {
    return {
      outcome: 'already_escalated',
      adminNotified: railRow.fraud_rail_admin_notified_at != null,
      discordNotified: railRow.fraud_rail_discord_notified_at != null,
    }
  }

  const railSummary = railConflictSummary(railRow)
  const urgentSummary =
    'URGENT: a confirmed-fraud payout denial could not be applied because the payment rail is already claimed or in flight. ' +
    `Stop or recover the payment immediately. ${railSummary}. Internal evidence: ${input.internalReason.slice(0, 800)}`
  const [user, account] = await Promise.all([
    getUserById(input.payout.userId).catch(() => null),
    getAccountById(input.payout.accountId).catch(() => null),
  ])
  const providerContext = resolvePayoutProviderContext(input.payout, account)

  const [adminResult, discordResult] = await Promise.all([
    adminClaimed ? sendAdminPayoutAutoActionEmail({
      outcome: 'review',
      payoutId: input.payout.id,
      amount: Number(input.payout.amount),
      traderName: user?.name ?? null,
      traderEmail: user?.email ?? null,
      accountId: providerContext.accountReference,
      provider: providerContext.provider,
      recommendedMessageToTrader: null,
      violationsSummary: urgentSummary,
      conductRationale: ['URGENT payment-rail conflict: manual stop/recovery required immediately.'],
      idempotencyKey: `payout-fraud-rail-conflict-admin/${input.payout.id}`,
    }).catch(err => {
      console.error("[payout-ai-pipeline] confirmed-fraud rail-conflict admin email failed [lib/payout-ai-pipeline.ts:2990]")
      return { success: false, error: err?.message }
    }) : Promise.resolve(null),
    discordClaimed ? postEscalationAlert({
      category: 'confirmed_fraud_payment_rail_conflict',
      surface: 'payout_compliance',
      summary: urgentSummary,
      sender: `${user?.name || 'Unknown trader'} <${user?.email || 'unknown'}> · Account ${providerContext.accountReference}`,
      threadUrl: `${process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'}/admin/payouts`,
      confidence: 1,
    }).catch(err => {
      console.error('[payout-ai-pipeline] confirmed-fraud rail-conflict Discord alert failed:', err?.message)
      return { ok: false, error: err?.message }
    }) : Promise.resolve(null),
  ])

  const adminNotified = !adminClaimed || (adminResult as any)?.success === true
  const discordNotified = !discordClaimed || discordResult?.ok === true
  if (adminClaimed && adminNotified) {
    await sql.query(
      `UPDATE payout_requests
          SET fraud_rail_admin_notified_at = NOW(),
              fraud_rail_admin_claimed_at = NULL,
              fraud_rail_admin_last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND fraud_rail_admin_notified_at IS NULL`,
      [input.payout.id],
    )
  } else if (adminClaimed) {
    const error = String((adminResult as any)?.error ?? 'Admin email was not accepted').slice(0, 2000)
    await sql.query(
      `UPDATE payout_requests
          SET fraud_rail_admin_claimed_at = NULL,
              fraud_rail_admin_last_error = $2,
              updated_at = NOW()
        WHERE id = $1
          AND fraud_rail_admin_notified_at IS NULL`,
      [input.payout.id, error],
    )
    console.error('[payout-ai-pipeline] confirmed-fraud rail-conflict admin email was not accepted')
  }
  if (discordClaimed && discordNotified) {
    await sql.query(
      `UPDATE payout_requests
          SET fraud_rail_discord_notified_at = NOW(),
              fraud_rail_discord_claimed_at = NULL,
              fraud_rail_discord_last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND fraud_rail_discord_notified_at IS NULL`,
      [input.payout.id],
    )
  } else if (discordClaimed) {
    const error = String(discordResult?.error ?? 'Discord alert was not accepted').slice(0, 2000)
    await sql.query(
      `UPDATE payout_requests
          SET fraud_rail_discord_claimed_at = NULL,
              fraud_rail_discord_last_error = $2,
              updated_at = NOW()
        WHERE id = $1
          AND fraud_rail_discord_notified_at IS NULL`,
      [input.payout.id, error],
    )
    console.error('[payout-ai-pipeline] confirmed-fraud rail-conflict Discord alert was not accepted:', discordResult?.error)
  }
  await logClaudeEvent({
    type: 'escalation_alert_dispatched',
    surface: 'payout_compliance',
    userId: input.payout.userId,
    data: {
      payoutRequestId: input.payout.id,
      category: 'confirmed_fraud_payment_rail_conflict',
      severity: 'urgent',
      railState: railSummary,
      adminClaimed,
      discordClaimed,
      adminNotified: adminClaimed ? adminNotified : null,
      discordNotified: discordClaimed ? discordNotified : null,
    },
  }).catch(() => {})

  await reconcilePayoutClubRole(input.payout.userId, 'fraud-conflict')

  return {
    outcome: 'escalated',
    adminNotified: adminClaimed ? adminNotified : true,
    discordNotified: discordClaimed ? discordNotified : true,
  }
}

export async function finalizeConfirmedFraudDenial(input: {
  payout: PayoutRequest
  internalReason: string
  customerMessage: string
  violationsSummary?: string | null
  conductRationale?: string[] | null
  denialEvidence?: unknown
}): Promise<boolean> {

  if (!isConfirmedFraudAutoFinalizeEnabled()) {
    console.warn(
      `[payout-ai-pipeline] confirmed-fraud auto-finalize disabled — keeping ${input.payout.id} queued for automatic execution`,
    )
    return false
  }
  const transitioned = await applyDeny(input.payout.id, input.internalReason, {
    confirmedFraud: true,
    evalGeneration: Number(input.payout.aiEvalGeneration ?? 0),
    expectedDecisions: [
      'APPROVE', 'APPROVE_WITH_WARNING',
      'DENY', 'DENY_AND_TERMINATE', 'FLAG_FOR_REVIEW',
    ],
    reasonCode: 'fraud_confirmed',
    customerMessage: input.customerMessage,
    denialEvidence: input.denialEvidence ?? input.payout.aiEvalEvidence,
  })

  if (!transitioned) {

    let current = await sql.query(
      `SELECT status, ai_eval_reason_code, fraud_denial_email_status,
              fraud_denial_email_generation
         FROM payout_requests
        WHERE id = $1
        LIMIT 1`,
      [input.payout.id],
    )
    let row = current.rows[0]
    if (row?.status === 'rejected') {
      if (!isConfirmedFraudOutboxState(row.fraud_denial_email_status)
        && isConfirmedFraudReasonCode(row.ai_eval_reason_code)) {
        await sql.query(
          `UPDATE payout_requests
              SET fraud_denial_email_status = 'pending',
                  fraud_denial_email_generation = COALESCE(fraud_denial_email_generation, 0) + 1,
                  fraud_denial_email_attempts = 0,
                  fraud_denial_email_claimed_at = NULL,
                  fraud_denial_email_sent_at = NULL,
                  fraud_denial_email_last_error = NULL,
                  updated_at = NOW()
            WHERE id = $1
              AND status = 'rejected'
              AND ai_eval_reason_code = $2
              AND COALESCE(fraud_denial_email_status, '') NOT IN ('pending', 'sending', 'failed', 'sent')`,
          [input.payout.id, 'fraud_confirmed'],
        )
        current = await sql.query(
          `SELECT status, ai_eval_reason_code, fraud_denial_email_status,
                  fraud_denial_email_generation
             FROM payout_requests
            WHERE id = $1
            LIMIT 1`,
          [input.payout.id],
        )
        row = current.rows[0]
      }
      if (!isConfirmedFraudOutboxState(row?.fraud_denial_email_status)) {
        console.error(
          `[payout-ai-pipeline] refused to relabel untyped rejected payout ${input.payout.id} as confirmed fraud`,
        )
        return false
      }
      await reconcilePayoutClubRole(input.payout.userId, 'rejected-fraud')
      await deliverConfirmedFraudDenialEmail(input.payout)
      await markPendingFraudCommandAppliedForPayout(input.payout.id)
      return true
    }

    await escalateConfirmedFraudRailConflict({
      payout: input.payout,
      internalReason: input.internalReason,
    })
    return false
  }

  const [user, account] = await Promise.all([
    getUserById(input.payout.userId).catch(() => null),
    getAccountById(input.payout.accountId).catch(() => null),
  ])
  const providerContext = resolvePayoutProviderContext(input.payout, account)
  if (user) {
    try {
      const result = await postPayoutAutoDenyAlert({
        payoutId: input.payout.id,
        amount: Number(input.payout.amount),
        traderName: user.name || 'trader',
        traderEmail: user.email || 'unknown',
        kycStatus: (user as any).kycStatus ?? null,
        accountId: providerContext.accountReference,
        violationsSummary: input.violationsSummary ?? input.internalReason,
        conductRationale: input.conductRationale ?? null,
      })
      if (!result.ok) {
        console.error(
          '[payout-ai-pipeline] confirmed-fraud Discord post was not accepted:',
          result.error || 'unknown Discord delivery error',
        )
      }
    } catch (err: any) {
      console.error('[payout-ai-pipeline] confirmed-fraud Discord post failed:', err?.message)
    }
  }

  await fireAutoActionNotifications({
    payout: input.payout,
    outcome: 'denied',
    recommendedMessage: input.customerMessage,
    violationsSummary: input.violationsSummary ?? input.internalReason,
    conductRationale: input.conductRationale ?? null,
    denialReasonCode: 'fraud_confirmed',
    denialEvidence: input.denialEvidence ?? input.payout.aiEvalEvidence,
  })
  await deliverConfirmedFraudDenialEmail({
    ...input.payout,
    aiEvalEvidence:
      (input.denialEvidence as Record<string, any> | undefined)
      ?? input.payout.aiEvalEvidence,
  })
  await markPendingFraudCommandAppliedForPayout(input.payout.id)
  return true
}

export async function repairRejectedConfirmedFraudOutbox(payout: PayoutRequest): Promise<boolean> {
  try {
    await sql.query(
      `UPDATE payout_requests
          SET fraud_denial_email_status = 'pending',
              fraud_denial_email_generation = COALESCE(fraud_denial_email_generation, 0) + 1,
              fraud_denial_email_attempts = 0,
              fraud_denial_email_claimed_at = NULL,
              fraud_denial_email_sent_at = NULL,
              fraud_denial_email_last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND status = 'rejected'
          AND ai_eval_reason_code = 'fraud_confirmed'
          AND COALESCE(fraud_denial_email_status, '') NOT IN ('pending', 'sending', 'failed', 'sent')`,
      [payout.id],
    )
    await reconcilePayoutClubRole(payout.userId, 'rejected-fraud')
    const delivery = await deliverConfirmedFraudDenialEmail(payout)
    return delivery === 'sent' || delivery === 'skipped'
  } catch (err: any) {
    console.error(`[payout-ai-pipeline] fraud outbox repair failed for ${payout.id}:`, err?.message)
    return false
  }
}

export async function applyConfirmedFraudActionCommand(item: {
  command: PayoutActionCommand
  payout: PayoutRequest | null
}): Promise<'applied' | 'superseded' | 'retry'> {
  const { command, payout } = item
  const supersede = async (why: string): Promise<'superseded'> => {
    await markPayoutActionCommandSuperseded(command.id, why)
    return 'superseded'
  }
  if (!payout) return supersede('payout row missing')
  if (Number(payout.aiEvalGeneration ?? 0) !== command.evalGeneration) {
    return supersede(`eval generation advanced (${payout.aiEvalGeneration} > command ${command.evalGeneration}); newer evaluation owns the row`)
  }
  if ((payout as any).aiEvalStatus !== 'complete') {
    return supersede(`verdict cleared (ai_eval_status=${(payout as any).aiEvalStatus}); requeue owns the row`)
  }

  if (payout.status === 'paid') {
    return supersede('payout already paid — typed-fraud rail-conflict escalation owns this row')
  }
  const finalized = await finalizeConfirmedFraudDenial({
    payout,
    internalReason: command.internalReason
      || ((payout as any).aiEvalReasoning as string | null)
      || 'Confirmed fraud/integrity evidence.',
    customerMessage: command.customerMessage || CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
    violationsSummary: ((payout as any).aiEvalReasoning as string | null) ?? command.internalReason,
  }).catch(err => {
    console.error(`[payout-ai-pipeline] command finalize threw for ${payout.id}:`, err?.message)
    return false
  })
  if (finalized) {

    await markPayoutActionCommandApplied(command.id)
    return 'applied'
  }
  await recordPayoutActionCommandError(command.id, 'finalize did not land (rail conflict, lost CAS, or auto-finalize disabled); will retry')
  return 'retry'
}

export async function recoverConfirmedFraudRailConflictEscalations(
  limit = 20,
): Promise<{
  active: number
  attempted: number
  escalated: number
  adminNotificationFailures: number
  discordNotificationFailures: number
}> {
  const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)))
  const activeResult = await sql.query(
    `SELECT COUNT(*)::int AS n
       FROM payout_requests
      WHERE status <> 'rejected'
        AND (
          ai_eval_reason_code = 'fraud_confirmed'
          OR COALESCE(admin_notes, '') LIKE $1
        )
        AND ${CONFIRMED_FRAUD_RAIL_CONFLICT_SQL}`,
    [CONFIRMED_FRAUD_RAIL_CONFLICT_LIKE],
  )
  const active = Number(activeResult.rows[0]?.n) || 0
  const pending = await sql.query(
    `SELECT *
       FROM payout_requests
      WHERE status <> 'rejected'
        AND (
          ai_eval_reason_code = 'fraud_confirmed'
          OR COALESCE(admin_notes, '') LIKE $1
        )
        AND ${CONFIRMED_FRAUD_RAIL_CONFLICT_SQL}
        AND (
          fraud_rail_admin_notified_at IS NULL
          OR fraud_rail_discord_notified_at IS NULL
        )
      ORDER BY COALESCE(ai_eval_evaluated_at, updated_at, created_at) ASC
      LIMIT $2`,
    [CONFIRMED_FRAUD_RAIL_CONFLICT_LIKE, boundedLimit],
  )

  let escalated = 0
  let adminNotificationFailures = 0
  let discordNotificationFailures = 0
  for (const raw of pending.rows) {
    const payout = mapRow(raw)
    const result = await escalateConfirmedFraudRailConflict({
      payout,
      internalReason: String(raw.ai_eval_reasoning ?? 'Persisted confirmed-fraud evaluator result.'),
    })
    if (result.outcome !== 'escalated') continue
    escalated++
    if (!result.adminNotified) adminNotificationFailures++
    if (!result.discordNotified) discordNotificationFailures++
  }

  return {
    active,
    attempted: pending.rows.length,
    escalated,
    adminNotificationFailures,
    discordNotificationFailures,
  }
}

export type FraudDenialEmailDelivery = 'sent' | 'failed' | 'skipped'

export async function deliverConfirmedFraudDenialEmail(
  payout: PayoutRequest,
): Promise<FraudDenialEmailDelivery> {
  const currentBinding = await loadCurrentDenialBinding(payout.id).catch(() => null)
  const denialValidation = currentBinding
    ? validatePayoutDenialBinding({
        evidence: payout.aiEvalEvidence,
        expectedPayoutId: payout.id,
        expectedUserId: currentBinding.userId,
        expectedAccountId: currentBinding.accountId,
        expectedRequestCreatedAt: currentBinding.requestCreatedAt,
        expectedProvider: currentBinding.provider,
        expectedEvalGeneration: Number(payout.aiEvalGeneration ?? 0),
        expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
      })
    : { ok: false as const, reason: 'current provider/account binding is unresolved' }
  if (!denialValidation.ok) {
    console.error(
      `[payout-ai-pipeline] suppressed unproven confirmed-fraud notice for ${payout.id}:`,
      denialValidation.reason,
    )
    return 'failed'
  }
  const claim = await sql.query(
    `UPDATE payout_requests
        SET fraud_denial_email_status = 'sending',
            fraud_denial_email_generation = CASE
              WHEN COALESCE(fraud_denial_email_generation, 0) <= 0 THEN 1
              ELSE fraud_denial_email_generation
            END,
            fraud_denial_email_attempts = COALESCE(fraud_denial_email_attempts, 0) + 1,
            fraud_denial_email_claimed_at = NOW(),
            fraud_denial_email_last_error = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'rejected'
        AND ai_eval_reason_code = 'fraud_confirmed'
        AND (
          fraud_denial_email_status IN ('pending', 'failed')
          OR (
            fraud_denial_email_status = 'sending'
            AND fraud_denial_email_claimed_at < NOW() - INTERVAL '10 minutes'
          )
        )
      RETURNING id, fraud_denial_email_generation`,
    [payout.id],
  )
  if (claim.rows.length === 0) return 'skipped'

  const generation = Number(claim.rows[0].fraud_denial_email_generation)
  try {
    if (!Number.isSafeInteger(generation) || generation < 1) {
      throw new Error('Fraud-denial email generation is invalid')
    }
    const [user, account] = await Promise.all([
      getUserById(payout.userId),
      getAccountById(payout.accountId).catch(() => null),
    ])
    if (!user?.email) throw new Error('Trader email address is unavailable')
    const providerContext = resolvePayoutProviderContext(payout, account)
    const result = await sendPayoutFraudDeniedEmail({
      to: user.email,
      name: user.name || 'Trader',
      amount: Number(payout.amount),
      provider: providerContext.provider,
      accountReference: providerContext.accountReference,
      payoutId: payout.id,
      generation,
      customerMessage: CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
    })
    if (!result.success) {
      throw new Error(result.error || 'Email provider did not accept the message')
    }
    await sql.query(
      `UPDATE payout_requests
          SET fraud_denial_email_status = 'sent',
              fraud_denial_email_sent_at = NOW(),
              fraud_denial_email_last_error = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND status = 'rejected'
          AND ai_eval_reason_code = 'fraud_confirmed'
          AND fraud_denial_email_generation = $2
          AND fraud_denial_email_status = 'sending'`,
      [payout.id, generation],
    )
    return 'sent'
  } catch (err: any) {
    const message = String(err?.message ?? 'unknown email delivery failure').slice(0, 2000)
    await sql.query(
      `UPDATE payout_requests
          SET fraud_denial_email_status = 'failed',
              fraud_denial_email_last_error = $2,
              updated_at = NOW()
        WHERE id = $1
          AND status = 'rejected'
          AND ai_eval_reason_code = 'fraud_confirmed'
          AND fraud_denial_email_generation = $3
          AND fraud_denial_email_status = 'sending'`,
      [payout.id, message, generation],
    ).catch(dbErr => console.error("[payout-ai-pipeline] fraud email failure persist failed [lib/payout-ai-pipeline.ts:3445]"))
    console.error("[payout-ai-pipeline] confirmed-fraud trader email failed for [lib/payout-ai-pipeline.ts:3446]")
    return 'failed'
  }
}

export async function retryPendingConfirmedFraudDenialEmails(
  limit = 20,
): Promise<{ attempted: number; sent: number; failed: number; skipped: number }> {
  const { rows } = await sql.query(
    `SELECT *
       FROM payout_requests
      WHERE status = 'rejected'
        AND ai_eval_reason_code = 'fraud_confirmed'
        AND (
          fraud_denial_email_status IN ('pending', 'failed')
          OR (
            fraud_denial_email_status = 'sending'
            AND fraud_denial_email_claimed_at < NOW() - INTERVAL '10 minutes'
          )
        )
      ORDER BY COALESCE(fraud_denial_email_claimed_at, reviewed_at, created_at) ASC
      LIMIT $1`,
    [Math.max(1, Math.min(100, Math.trunc(limit)))],
  )
  let sent = 0
  let failed = 0
  let skipped = 0
  for (const row of rows) {
    const result = await deliverConfirmedFraudDenialEmail(mapRow(row))
    if (result === 'sent') sent++
    else if (result === 'failed') failed++
    else skipped++
  }
  return { attempted: rows.length, sent, failed, skipped }
}

function mapRow(row: any): PayoutRequest {
  const paymentDetails = (() => {
    const value = row.payment_details
    if (value == null) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'object') {
      if (typeof value.value === 'string') return value.value
      if (typeof value.raw === 'string') return value.raw
      try {
        return JSON.stringify(value)
      } catch {
        return ''
      }
    }
    return String(value)
  })()
  return {
    ...row,
    id: row.id,
    userId: row.user_id,
    accountId: row.account_id,
    provider: row.provider ?? null,
    amount: Number(row.amount),
    status: row.status,
    approvalMode: row.approval_mode ?? 'legacy',
    paymentMethod: row.payment_method,
    paymentDetails,
    tosAckVersion: row.tos_ack_version ?? null,
    tosAckSha256: row.tos_ack_sha256 ?? null,
    tosAckSnapshot: row.tos_ack_snapshot ?? null,
    tradeDataSnapshot: row.trade_data_snapshot ?? null,
    aiEvalDecision: row.ai_eval_decision ?? null,
    aiEvalReasonCode: row.ai_eval_reason_code ?? null,
    fraudDenialEmailStatus: row.fraud_denial_email_status ?? null,
    fraudDenialEmailGeneration: row.fraud_denial_email_generation != null
      ? Number(row.fraud_denial_email_generation)
      : null,
    fraudDenialEmailAttempts: row.fraud_denial_email_attempts != null
      ? Number(row.fraud_denial_email_attempts)
      : null,
    aiEvalReasoning: row.ai_eval_reasoning ?? null,
    aiEvalMessage: row.ai_eval_message ?? null,
    aiEvalGeneration: row.ai_eval_generation != null ? Number(row.ai_eval_generation) : null,

    aiEvalEvidence: row.ai_eval_evidence ?? null,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at ?? null,
    tradingDays: parseInt(row.trading_days) || 0,
    winningDays: parseInt(row.winning_days) || 0,
  } as PayoutRequest
}
