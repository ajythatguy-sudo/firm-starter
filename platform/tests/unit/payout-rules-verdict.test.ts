import { describe, it, expect } from 'vitest'
import {
  resolvePayoutRulesVerdict,
  conductSeverityFails,
  payoutRuleLabel,
  payoutRuleKind,
  POSITIVE_PAYOUT_RULES,
  type PayoutRuleOutcome,
} from '@/lib/payout-rules-verdict'
import { PAYOUT_RULE_IDS, type PayoutRuleId } from '@/lib/payout-verdict-binding'

const pass = (id: PayoutRuleId, detail?: string): PayoutRuleOutcome =>
  ({ id, passed: true, verifiable: true, detail })
const fail = (id: PayoutRuleId, detail?: string): PayoutRuleOutcome =>
  ({ id, passed: false, verifiable: true, detail })

const unknown = (id: PayoutRuleId): PayoutRuleOutcome =>
  ({ id, passed: true, verifiable: false })

describe('the rule set is the spec', () => {
  it('has no drawdown rule — the providers enforce it and auto-liquidate', () => {
    expect(PAYOUT_RULE_IDS).not.toContain('drawdown')
    expect(PAYOUT_RULE_IDS).not.toContain('drawdown_limit')
  })

  it('has no standalone min_profit_per_win rule — it filters winning days', () => {
    expect(PAYOUT_RULE_IDS).not.toContain('min_profit_per_win')
  })

  it('covers exactly the owner-specified rules', () => {
    expect([...PAYOUT_RULE_IDS].sort()).toEqual([
      'bot_like_execution',

      'conduct_combination',
      'consistency',
      'contracted_holds',
      'cross_account_hedge',
      'doubling_down',
      'fraud_confirmed',
      'funded_account_cap',
      'kyc_unverified',
      'mae_limit',

      'marketing_account',
      'min_trading_days',
      'min_winning_days',
      'open_positions',
      'over_trading',
      'payout_cap',
      'profit_concentration',
      'profit_share_limit',

      'repeat_conduct',
      'scheduled_event_pre_positioning',
    ])
  })

  it('gives every rule an admin label, so no verdict can name a raw id', () => {
    for (const id of PAYOUT_RULE_IDS) {
      const label = payoutRuleLabel(id)
      expect(label, id).toBeTruthy()

      expect(label, id).not.toMatch(/_/)
    }
  })
})

describe('APPROVE', () => {
  it('approves when every evaluable rule passed', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [pass('min_trading_days'), pass('min_winning_days'), pass('mae_limit')],
    })
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.verdict === 'APPROVE' && verdict.failedRules).toEqual([])
  })

  it('still approves when a rule could not be evaluated, and says which', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [pass('min_trading_days'), unknown('open_positions')],
    })
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.notEvaluated).toEqual(['open_positions'])
    expect(verdict.reason).toMatch(/Not evaluated/)
  })
})

describe('DENY', () => {
  it('denies on a single failed rule and names it', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [pass('min_trading_days'), fail('min_winning_days', '5 of 6 required')],
    })
    expect(verdict.verdict).toBe('DENY')
    expect(verdict.verdict === 'DENY' && verdict.failedRules).toEqual(['min_winning_days'])
    expect(verdict.reason).toContain('minimum winning days')
    expect(verdict.reason).toContain('5 of 6 required')
  })

  it('accumulates every failure into one denial rather than one per re-request', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        fail('min_winning_days', '5 of 6'),
        fail('doubling_down', '11 hard doublings'),
        pass('mae_limit'),
      ],
    })
    expect(verdict.verdict === 'DENY' && verdict.failedRules)
      .toEqual(['min_winning_days', 'doubling_down'])
  })

  it('carries the reason code the money-path binding expects', () => {
    const verdict = resolvePayoutRulesVerdict({ outcomes: [fail('payout_cap')] })
    expect(verdict.verdict === 'DENY' && verdict.reasonCode).toBe('payout_rule_violation')
  })
})

describe('missing data never manufactures a breach', () => {
  it('an unevaluable rule does NOT deny, even when it also reads failed', () => {

    const verdict = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'contracted_holds', passed: false, verifiable: false }],
    })
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.notEvaluated).toEqual(['contracted_holds'])
  })

  it('an unevaluable NEGATIVE rule does not hold either', () => {

    const verdict = resolvePayoutRulesVerdict({
      outcomes: PAYOUT_RULE_IDS
        .filter(id => !POSITIVE_PAYOUT_RULES.includes(id))
        .map(unknown),
    })
    expect(verdict.verdict).toBe('APPROVE')
  })
})

describe('HOLD — the only non-verdict outcome', () => {
  it('holds on each of the four data-availability failures and nothing else', () => {
    for (const reason of [
      'provider_fetch_failed',
      'no_provider_data',
      'internal_error',
      'evaluator_unreachable',
    ] as const) {
      const verdict = resolvePayoutRulesVerdict({
        hold: { reason, detail: 'could not read the cycle' },
        outcomes: [fail('min_trading_days')],
      })
      expect(verdict.verdict, reason).toBe('HOLD')
      expect(verdict.verdict === 'HOLD' && verdict.holdReason).toBe(reason)
    }
  })

  it('outranks a rule failure — an empty universe must not deny', () => {

    const verdict = resolvePayoutRulesVerdict({
      hold: { reason: 'no_provider_data', detail: 'zero fills for the cycle' },
      outcomes: [fail('min_trading_days', '0 of 8')],
    })
    expect(verdict.verdict).toBe('HOLD')
  })

  it('outranks confirmed fraud too — we did not read the cycle', () => {
    const verdict = resolvePayoutRulesVerdict({
      hold: { reason: 'internal_error', detail: 'db threw' },
      fraudConfirmed: true,
      outcomes: [],
    })
    expect(verdict.verdict).toBe('HOLD')
  })

  it('carries no failed rules and no trader-facing rule list', () => {
    const verdict = resolvePayoutRulesVerdict({
      hold: { reason: 'provider_fetch_failed', detail: 'WC timed out' },
      outcomes: [],
    })
    expect('failedRules' in verdict).toBe(false)
  })
})

describe('fraud', () => {
  it('denies ahead of the trading rules and keeps its own reason code', () => {
    const verdict = resolvePayoutRulesVerdict({
      fraudConfirmed: true,
      fraudReason: 'Chargeback on file.',
      outcomes: [fail('min_winning_days', '5 of 6')],
    })
    expect(verdict.verdict).toBe('DENY')
    expect(verdict.verdict === 'DENY' && verdict.reasonCode).toBe('fraud_confirmed')

    expect(verdict.verdict === 'DENY' && verdict.failedRules).toEqual(['fraud_confirmed'])
    expect(verdict.reason).toBe('Chargeback on file.')
  })

  it('falls back to a safe reason when none is supplied', () => {
    const verdict = resolvePayoutRulesVerdict({ fraudConfirmed: true, outcomes: [] })
    expect(verdict.reason).toMatch(/payment-integrity/)
  })
})

describe('conduct severity', () => {
  it('fails a rule only at deny or terminate — warn is coaching', () => {
    expect(conductSeverityFails('terminate')).toBe(true)
    expect(conductSeverityFails('deny')).toBe(true)
    expect(conductSeverityFails('warn')).toBe(false)
    expect(conductSeverityFails('none')).toBe(false)
    expect(conductSeverityFails(undefined)).toBe(false)
  })
})

describe('positive vs negative rules — the asymmetry', () => {
  it('classifies only the qualify-to-be-paid rules as positive', () => {
    expect([...POSITIVE_PAYOUT_RULES].sort()).toEqual([
      'min_trading_days',
      'min_winning_days',
      'payout_cap',
      'profit_share_limit',
    ])
    for (const id of PAYOUT_RULE_IDS) {
      expect(payoutRuleKind(id), id).toBe(
        POSITIVE_PAYOUT_RULES.includes(id) ? 'positive' : 'negative',
      )
    }
  })

  it('DENIES when a positive rule could not be evaluated — never pays unproven', () => {

    const verdict = resolvePayoutRulesVerdict({
      outcomes: [unknown('min_trading_days'), pass('doubling_down')],
    })
    expect(verdict.verdict).toBe('DENY')
    expect(verdict.verdict).not.toBe('APPROVE')
    expect(verdict.verdict === 'DENY' && verdict.failedRules).toEqual(['min_trading_days'])
    expect(verdict.reason).toContain('minimum trading days')
  })

  it('PASSES when a negative rule could not be evaluated — never accuses', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [pass('min_trading_days'), unknown('doubling_down'), unknown('contracted_holds')],
    })
    expect(verdict.verdict).toBe('APPROVE')
    expect(verdict.notEvaluated).toEqual(['doubling_down', 'contracted_holds'])
  })

  it('still DENIES a positive rule that was evaluated and failed', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [fail('min_trading_days', '5 of 8 required')],
    })
    expect(verdict.verdict).toBe('DENY')
  })

  it('an unproven qualification denies on ITSELF, not on the conduct finding', () => {

    const verdict = resolvePayoutRulesVerdict({
      outcomes: [unknown('payout_cap'), fail('doubling_down')],
    })
    expect(verdict.verdict).toBe('DENY')
    expect(verdict.verdict === 'DENY' && verdict.failedRules).toEqual(['payout_cap'])
    expect(verdict.verdict === 'DENY' && verdict.failedRules).not.toContain('doubling_down')
  })

  it('open_positions and contracted_holds are negative — undetectable never withholds', () => {

    expect(payoutRuleKind('open_positions')).toBe('negative')
    expect(payoutRuleKind('contracted_holds')).toBe('negative')
  })
})

describe('the evaluator always reaches a verdict', () => {
  const RULES = [...PAYOUT_RULE_IDS]

  it('never returns HOLD when every rule carries a value', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: RULES.map(id => ({ id, passed: true, verifiable: true })),
    })
    expect(verdict.verdict).toBe('APPROVE')
  })

  it('a missing POSITIVE value denies with a reason instead of holding', () => {
    for (const id of POSITIVE_PAYOUT_RULES) {
      const verdict = resolvePayoutRulesVerdict({
        outcomes: RULES.map(rule => ({
          id: rule, passed: true, verifiable: rule !== id,
        })),
      })
      expect(verdict.verdict, id).toBe('DENY')
      expect(String(verdict.reason ?? '').trim().length, id).toBeGreaterThan(0)
    }
  })

  it('HOLD survives ONLY for a genuine infrastructure failure', () => {
    const verdict = resolvePayoutRulesVerdict({
      hold: { reason: 'provider_fetch_failed', detail: 'provider timed out' },
      outcomes: RULES.map(id => ({ id, passed: true, verifiable: true })),
    })
    expect(verdict.verdict).toBe('HOLD')
  })

  it('every verdict carries a non-empty reason', () => {
    const verdicts = [
      resolvePayoutRulesVerdict({ outcomes: RULES.map(id => ({ id, passed: true, verifiable: true })) }),
      resolvePayoutRulesVerdict({ outcomes: RULES.map(id => ({ id, passed: id !== 'doubling_down', verifiable: true })) }),
      resolvePayoutRulesVerdict({ outcomes: RULES.map(id => ({ id, passed: true, verifiable: id !== 'payout_cap' })) }),
      resolvePayoutRulesVerdict({ fraudConfirmed: true, outcomes: [] }),
    ]
    for (const verdict of verdicts) {
      expect(String(verdict.reason ?? '').trim().length).toBeGreaterThan(0)
    }
  })
})

describe('an unevaluable positive rule is a real risk, not a theoretical one', () => {
  it('denies rather than approving — the invariant', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'payout_cap', passed: true, verifiable: false }],
    })
    expect(verdict.verdict).toBe('DENY')
  })

  it('so a cap the evaluator CAN compute must be marked evaluable', () => {

    const underCap = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'payout_cap', passed: true, verifiable: true,
                   detail: '$966 requested, $1,500 cap for this account size' }],
    })
    expect(underCap.verdict).toBe('APPROVE')

    const atCap = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'payout_cap', passed: true, verifiable: true,
                   detail: '$1,500 requested, $1,500 cap for this account size' }],
    })
    expect(atCap.verdict).toBe('APPROVE')

    const overCap = resolvePayoutRulesVerdict({
      outcomes: [{ id: 'payout_cap', passed: false, verifiable: true,
                   detail: '$1,600 requested, $1,500 cap for this account size' }],
    })
    expect(overCap.verdict).toBe('DENY')
    expect(overCap.verdict === 'DENY' && overCap.failedRules).toEqual(['payout_cap'])
  })
})
