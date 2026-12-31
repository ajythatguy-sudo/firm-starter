import { type PayoutRuleId } from './payout-verdict-binding'

export type PayoutHoldReason =

  | 'provider_fetch_failed'

  | 'no_provider_data'

  | 'internal_error'

  | 'evaluator_unreachable'

  | 'qualification_unproven'

export type PayoutRuleKind = 'positive' | 'negative'

export type PayoutRulesVerdict =
  | {
      verdict: 'APPROVE'
      failedRules: []

      unprovenRules: []
      notEvaluated: PayoutRuleId[]
      reason: string
    }
  | {
      verdict: 'DENY'
      reasonCode: string
      failedRules: PayoutRuleId[]

      unprovenRules: PayoutRuleId[]
      notEvaluated: PayoutRuleId[]
      reason: string
    }
  | {
      verdict: 'HOLD'
      holdReason: PayoutHoldReason
      reason: string
    }

export interface PayoutRuleOutcome {
  id: PayoutRuleId
  passed: boolean
  verifiable: boolean

  kind?: PayoutRuleKind

  detail?: string | null
}

export const POSITIVE_PAYOUT_RULES: readonly PayoutRuleId[] = [
  'min_trading_days',
  'min_winning_days',
  'payout_cap',
  'profit_share_limit',
]

export function payoutRuleKind(id: PayoutRuleId): PayoutRuleKind {
  return POSITIVE_PAYOUT_RULES.includes(id) ? 'positive' : 'negative'
}

export interface PayoutRulesVerdictInput {

  hold?: { reason: PayoutHoldReason; detail: string } | null

  fraudConfirmed?: boolean
  fraudReason?: string | null
  outcomes: readonly PayoutRuleOutcome[]
}

const FRAUD_REASON_CODE = 'fraud_confirmed'
const RULE_REASON_CODE = 'payout_rule_violation'

const UNPROVEN_REASON_CODE = 'payout_qualification_unproven'

const ADMIN_RULE_LABELS: Record<PayoutRuleId, string> = {
  min_trading_days: 'minimum trading days',
  min_winning_days: 'minimum winning days',
  payout_cap: 'per-size payout cap',
  profit_share_limit: 'profit-share limit',
  open_positions: 'flat at request',
  contracted_holds: 'contracted overnight/weekend holds',
  mae_limit: 'single-trade risk (MAE)',
  consistency: 'consistency',
  profit_concentration: 'profit concentration',
  doubling_down: 'doubling down',
  over_trading: 'over-trading',
  bot_like_execution: 'bot-like execution',
  scheduled_event_pre_positioning: 'scheduled-event pre-positioning',
  cross_account_hedge: 'cross-account hedging',
  conduct_combination: 'two or more conduct warnings on one cycle',
  repeat_conduct: 'repeat conduct violation',
  fraud_confirmed: 'fraud / payment integrity',
  kyc_unverified: 'identity verification',
  funded_account_cap: 'maximum active funded accounts',
  marketing_account: 'internal house account',
}

export function payoutRuleLabel(id: PayoutRuleId): string {
  return ADMIN_RULE_LABELS[id] ?? id
}

export function resolvePayoutRulesVerdict(
  input: PayoutRulesVerdictInput,
): PayoutRulesVerdict {

  if (input.hold) {
    return {
      verdict: 'HOLD',
      holdReason: input.hold.reason,
      reason: input.hold.detail,
    }
  }

  const notEvaluated = input.outcomes
    .filter(outcome => outcome.verifiable === false)
    .map(outcome => outcome.id)

  const unprovenQualifications = input.outcomes
    .filter(outcome =>
      outcome.verifiable === false
      && (outcome.kind ?? payoutRuleKind(outcome.id)) === 'positive')
    .map(outcome => outcome.id)
  if (unprovenQualifications.length > 0) {
    return {
      verdict: 'DENY',
      reasonCode: UNPROVEN_REASON_CODE,

      failedRules: unprovenQualifications,
      unprovenRules: unprovenQualifications,
      notEvaluated,
      reason: `Could not establish that the trader qualifies: ${unprovenQualifications.map(payoutRuleLabel).join('; ')}.`,
    }
  }

  if (input.fraudConfirmed === true) {
    return {
      verdict: 'DENY',
      reasonCode: FRAUD_REASON_CODE,
      failedRules: ['fraud_confirmed'],
      unprovenRules: [],
      notEvaluated,
      reason: input.fraudReason?.trim()
        || 'Confirmed fraud or payment-integrity evidence on this account.',
    }
  }

  const failedRules = input.outcomes
    .filter(outcome => outcome.verifiable !== false && outcome.passed === false)
    .map(outcome => outcome.id)

  if (failedRules.length > 0) {
    const details = input.outcomes
      .filter(outcome => failedRules.includes(outcome.id) && outcome.detail)
      .map(outcome => `${payoutRuleLabel(outcome.id)} (${outcome.detail})`)
    const named = details.length > 0
      ? details.join('; ')
      : failedRules.map(payoutRuleLabel).join('; ')
    return {
      verdict: 'DENY',
      reasonCode: RULE_REASON_CODE,
      failedRules,
      unprovenRules: [],
      notEvaluated,
      reason: `Payout rule failure: ${named}.`,
    }
  }

  return {
    verdict: 'APPROVE',
    failedRules: [],
    unprovenRules: [],
    notEvaluated,
    reason: notEvaluated.length > 0
      ? `All evaluable payout rules passed. Not evaluated: ${notEvaluated.map(payoutRuleLabel).join('; ')}.`
      : 'All payout rules passed.',
  }
}

export function conductSeverityFails(severity: unknown): boolean {
  return severity === 'deny' || severity === 'terminate'
}
