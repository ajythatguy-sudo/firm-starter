import type { PayoutRuleId } from './payout-verdict-binding'
import {
  OVER_TRADING_CONSECUTIVE_LOSS_FLOOR,
  OVER_TRADING_MULTIPLIER,
} from './payout-conduct-checks'

const RULE_LABELS: Record<PayoutRuleId, string> = {
  min_trading_days: 'minimum trading-day requirement',
  min_winning_days: 'minimum winning-day requirement',
  payout_cap: 'account-size payout cap',
  profit_share_limit: 'accumulated-profit payout limit',
  open_positions: 'flat-at-payout-request requirement',
  contracted_holds: 'contracted overnight/weekend hold prohibition',
  mae_limit: 'single-trade risk (MAE) limit',
  consistency: 'single-winning-day consistency rule',
  profit_concentration: 'profit-concentration rule',
  doubling_down: 'doubling-down rule',
  over_trading: 'over-trading rule',
  bot_like_execution: 'bot-like execution rule',
  scheduled_event_pre_positioning: 'scheduled-event pre-positioning rule',
  cross_account_hedge: 'cross-account hedging rule',
  conduct_combination: 'combined conduct rule (two or more warnings on one cycle)',
  repeat_conduct: 'repeat conduct rule',
  fraud_confirmed: 'fraud and payment-integrity rule',
  kyc_unverified: 'identity-verification requirement',
  funded_account_cap: 'maximum active funded-account payout limit',
  marketing_account: 'funded-trader payout eligibility requirement',
}

const RULE_STANDARDS: Record<PayoutRuleId, string> = {
  min_trading_days:
    'A payout cycle must contain at least 8 separate trading days.',
  min_winning_days:
    'A payout cycle must contain at least 6 winning days, and a day counts as winning only if it nets $130 or more.',
  payout_cap:
    'Each payout request is capped by account size ($1,000 on 25K, $1,500 on 50K, $2,000 on 100K, $2,500 on 150K).',
  profit_share_limit:
    'A single request may draw no more than 50% of the profit accumulated in the cycle.',
  open_positions:
    'Every position must be closed at the moment the payout is requested.',
  contracted_holds:
    'Your signed account agreement prohibits carrying positions overnight or across the weekend.',

  mae_limit:
    'No single trade may risk more than the published share of your drawdown allowance, measured at the trade\'s worst point against you (its maximum adverse excursion) rather than where it closed.',
  consistency:
    'On a funded Electric/Diesel account, no single winning day may account for more than 30% of the cycle\'s total net profit.',
  profit_concentration:
    'A cycle\'s profit may not be concentrated in one or two trades — the largest may not exceed 75% of gross winnings, and the top two combined may not exceed 90%.',
  doubling_down:
    'Increasing position size immediately after a losing trade in the same instrument is prohibited — the published rule treats it as chasing a loss rather than trading a plan.',
  over_trading:
    `A single session's position count may not exceed ${OVER_TRADING_MULTIPLIER}x the median of your OTHER trading days in the cycle when that same session also either netted $100 or less or contained ${OVER_TRADING_CONSECUTIVE_LOSS_FLOOR} or more consecutive losing trades.`,
  bot_like_execution:
    'Automated or bot-driven execution is prohibited. The published signature is a position held one second or less that nets $200 or more.',
  scheduled_event_pre_positioning:
    'Entering immediately before a scheduled economic release, in size, and exiting within seconds is prohibited.',
  cross_account_hedge:
    'Holding opposite positions in the same contract across your Pilot accounts is prohibited. (Trading the same direction across your own accounts is allowed.)',
  conduct_combination:
    'Two or more conduct warnings on a single payout cycle deny that cycle together, even where each on its own would only have been recorded as a warning.',
  repeat_conduct:
    'A conduct warning already recorded on your account denies the payout if the same or another warnable pattern occurs again.',
  fraud_confirmed:
    'Confirmed payment fraud or a chargeback on the account.',
  kyc_unverified:
    'Identity verification must be complete before a payout is released.',
  funded_account_cap:
    'Payouts are limited to a maximum number of active funded accounts.',
  marketing_account:
    'This account is an internal house account and is not payout-eligible.',
}

export function payoutRuleTraderLabel(id: PayoutRuleId): string {
  return RULE_LABELS[id] ?? 'published payout rule'
}

export interface PayoutRuleStandardContext {

  maeDenyPct?: number | null
}

export function payoutRuleTraderStandard(
  id: PayoutRuleId,
  ctx?: PayoutRuleStandardContext,
): string | null {
  if (id === 'mae_limit') {
    const pct = ctx?.maeDenyPct
    if (typeof pct === 'number' && Number.isFinite(pct) && pct > 0) {
      return `No single trade may risk more than ${pct}% of your drawdown allowance, measured at the trade's worst point against you (its maximum adverse excursion) rather than where it closed. ${pct}% is the line carried by this account.`
    }
  }
  return RULE_STANDARDS[id] ?? null
}

function unique(values: readonly string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export interface FailedPayoutRule {
  id: PayoutRuleId

  detail?: string | null

  evidence?: readonly string[] | null
}

const MAX_EVIDENCE_LINES = 5

export function buildServerOwnedPayoutDenialMessage(input: {
  failedRules: readonly FailedPayoutRule[]

  maeDenyPct?: number | null
}): string {
  const rules = (input.failedRules ?? []).filter(rule => rule && rule.id)

  if (rules.length === 0) {

    return [
      'Your payout request has been denied under the published payout rules.',
      'Contact support@example.com with your payout request ID and we will provide the full rule finding.',
    ].join('\n\n')
  }

  const namedRules = unique(rules.map(rule => payoutRuleTraderLabel(rule.id)))
  const opener = namedRules.length === 1
    ? `Your payout request has been denied. The automated evaluator confirmed a violation of the ${namedRules[0]}.`
    : `Your payout request has been denied. The automated evaluator confirmed violations of ${namedRules.length} payout rules: ${namedRules.join('; ')}.`

  const blocks = rules.map(rule => {
    const lines: string[] = [payoutRuleTraderLabel(rule.id).toUpperCase()]
    const standard = payoutRuleTraderStandard(rule.id, { maeDenyPct: input.maeDenyPct })
    if (standard) lines.push(`The rule: ${standard}`)
    const detail = clean(rule.detail)
    if (detail) lines.push(`What we measured on this cycle: ${detail}`)
    const evidence = unique((rule.evidence ?? []).map(item => clean(item) ?? ''))
      .slice(0, MAX_EVIDENCE_LINES)
    if (evidence.length > 0) {
      lines.push('The specific trades:')
      lines.push(...evidence.map(item => `  • ${item}`))
    }
    return lines.join('\n')
  })

  return [
    opener,
    ...blocks,
    'These figures come from your account\'s own execution history for this payout cycle — you can check them against your platform trade history.',
    'If you believe the finding is factually incorrect, contact support@example.com with your payout request ID and the trades you dispute, and a member of the team will review it.',
  ].join('\n\n')
}
