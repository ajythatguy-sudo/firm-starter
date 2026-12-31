import { describe, it, expect } from 'vitest'
import {
  resolvePayoutRulesVerdict,
  conductSeverityFails,
  payoutRuleKind,
} from '@/lib/payout-rules-verdict'
import {
  PAYOUT_RULE_IDS,
  buildPayoutVerdictBinding,
} from '@/lib/payout-verdict-binding'
import { describeConductCombination } from '@/lib/payout-conduct-evidence'

const warn = (id: any) => ({
  id,
  passed: !conductSeverityFails('warn'),
  verifiable: true,
  kind: 'negative' as const,
})

describe('section 6 combination: two warns deny together', () => {
  it('a lone warn still approves — a warning is coaching, not a denial', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [warn('doubling_down'), { id: 'conduct_combination', passed: true, verifiable: true }],
    })
    expect(verdict.verdict).toBe('APPROVE')
  })

  it('TWO warns deny — the regression this rule id exists to close', () => {
    const verdict = resolvePayoutRulesVerdict({
      outcomes: [
        warn('doubling_down'),
        warn('over_trading'),

        { id: 'conduct_combination', passed: false, verifiable: true, detail: '2 warnings' },
      ],
    })
    expect(verdict).toMatchObject({
      verdict: 'DENY',
      failedRules: ['conduct_combination'],
    })
  })

  it('per-category severities ALONE cannot express it (the actual bug)', () => {

    const verdict = resolvePayoutRulesVerdict({
      outcomes: [warn('doubling_down'), warn('over_trading')],
    })
    expect(verdict.verdict).toBe('APPROVE')
  })

  it('names both contributing flags so the trader knows which two', () => {
    const described = describeConductCombination(
      ['doubling_down', 'over_trading'],
      name => name.replace(/_/g, ' '),
    )
    expect(described.detail).toContain('doubling down')
    expect(described.detail).toContain('over trading')
  })

  it('needs two — one warn name yields no finding', () => {
    expect(describeConductCombination(['doubling_down'], n => n).detail).toBeNull()
  })
})

describe('repeat conduct: the escalation must be able to name itself', () => {
  it('is a canonical rule id', () => {
    expect(PAYOUT_RULE_IDS).toContain('repeat_conduct')
    expect(PAYOUT_RULE_IDS).toContain('conduct_combination')
  })

  it('both are NEGATIVE — unevaluable must never withhold a payout', () => {
    expect(payoutRuleKind('repeat_conduct')).toBe('negative')
    expect(payoutRuleKind('conduct_combination')).toBe('negative')
  })

  const binding = (failedRules: string[]) => buildPayoutVerdictBinding({
    decision: 'DENY',
    reasonCode: 'repeat_conduct_violation',
    failedRules,
    payoutId: 'payout_1',
    userId: 'user_1',
    accountId: 'acc_1',
    requestCreatedAt: '2026-08-03T00:00:00.000Z',
    provider: 'wealthcharts',
    evaluatorRevision: 'rev-1',
    evalGeneration: 1,
  })

  it('a ledger DENY naming no rule CANNOT be built — the persist gate', () => {
    expect(binding([])).toBeNull()
  })

  it('naming repeat_conduct builds a persistable denial', () => {
    const built = binding(['repeat_conduct'])
    expect(built).not.toBeNull()
    expect(built!.adjudication.failed_rules).toEqual(['repeat_conduct'])
  })
})
