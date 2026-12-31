import { describe, expect, it } from 'vitest'

import { guardPayoutModelJudgment } from '@/lib/payout-model-flag-policy'

const policy = {
  botRuleKey: 'bot_like_execution' as const,
  requireServerRuleForHardFlags: true as const,
}

const speedOnlyBotFlag = {
  severity: 'moderate' as const,
  type: 'rapid_execution_pattern',
  detail: '23 same-second round trips suggest automation.',
  rule_key: 'bot_like_execution',
}

describe('payout model flag enforcement policy', () => {
  it('keeps Brian-style 23 rapid / 0 qualifying trades in human review, never bot DENY', () => {
    const result = guardPayoutModelJudgment({
      modelVerdict: 'DENY',
      deterministicVerdict: 'APPROVE',
      gamblingFlags: [speedOnlyBotFlag],
      serverConductFlags: {
        bot_like_execution: { rapidRoundTrips: 23, instantBigWins: 0, severity: 'none' },
      },
      policy,
    })

    expect(result).toEqual({
      effectiveModelVerdict: 'REVIEW',
      enforceableFlags: [],
      reviewOnlyFlags: [speedOnlyBotFlag],
      modelDenyDowngraded: true,
    })
  })

  it('keeps a server-qualifying bot termination enforceable', () => {
    const result = guardPayoutModelJudgment({
      modelVerdict: 'DENY',
      deterministicVerdict: 'DENY',
      gamblingFlags: [speedOnlyBotFlag],
      serverConductFlags: {
        bot_like_execution: { rapidRoundTrips: 7, instantBigWins: 5, severity: 'terminate' },
      },
      policy,
    })

    expect(result.effectiveModelVerdict).toBe('DENY')
    expect(result.enforceableFlags).toEqual([speedOnlyBotFlag])
    expect(result.reviewOnlyFlags).toEqual([])
    expect(result.modelDenyDowngraded).toBe(false)
  })

  it('does not weaken a separate structured non-bot gambling finding', () => {
    const otherFlag = {
      severity: 'severe' as const,
      type: 'profit_concentration',
      detail: 'Server-backed profit concentration denial.',
      rule_key: 'profit_concentration',
    }
    const result = guardPayoutModelJudgment({
      modelVerdict: 'DENY',
      deterministicVerdict: 'DENY',
      gamblingFlags: [speedOnlyBotFlag, otherFlag],
      serverConductFlags: {
        bot_like_execution: { rapidRoundTrips: 23, instantBigWins: 0, severity: 'none' },
        profit_concentration: { severity: 'deny' },
      },
      policy,
    })

    expect(result.effectiveModelVerdict).toBe('DENY')
    expect(result.enforceableFlags).toEqual([otherFlag])
    expect(result.reviewOnlyFlags).toEqual([speedOnlyBotFlag])
  })

  it('treats an unstructured model flag as reviewer context, not a denial', () => {
    const unstructured = {
      severity: 'moderate' as const,
      type: 'model_pattern',
      detail: 'No canonical rule key supplied.',
    }
    const result = guardPayoutModelJudgment({
      modelVerdict: 'DENY',
      deterministicVerdict: 'APPROVE',
      gamblingFlags: [unstructured],
      serverConductFlags: {
        bot_like_execution: { rapidRoundTrips: 23, instantBigWins: 0, severity: 'none' },
      },
      policy,
    })

    expect(result.effectiveModelVerdict).toBe('REVIEW')
    expect(result.enforceableFlags).toEqual([])
    expect(result.reviewOnlyFlags).toEqual([unstructured])
  })

  it('does not let a speed-only finding evade the guard under an arbitrary rule key', () => {
    const mislabeled = {
      ...speedOnlyBotFlag,
      rule_key: 'rapid_execution_pattern',
    }
    const result = guardPayoutModelJudgment({
      modelVerdict: 'DENY',
      deterministicVerdict: 'APPROVE',
      gamblingFlags: [mislabeled],
      serverConductFlags: {
        bot_like_execution: { rapidRoundTrips: 23, instantBigWins: 0, severity: 'none' },
      },
      policy,
    })

    expect(result.effectiveModelVerdict).toBe('REVIEW')
    expect(result.enforceableFlags).toEqual([])
    expect(result.reviewOnlyFlags).toEqual([mislabeled])
  })

  it('allows future server-confirmed external automation evidence to enforce the ban', () => {
    const result = guardPayoutModelJudgment({
      modelVerdict: 'DENY',
      deterministicVerdict: 'APPROVE',
      gamblingFlags: [speedOnlyBotFlag],
      serverConductFlags: {
        bot_like_execution: { rapidRoundTrips: 23, instantBigWins: 0, severity: 'none' },
      },
      policy,
      serverConfirmedExternalRuleKeys: ['bot_like_execution'],
    })

    expect(result.effectiveModelVerdict).toBe('DENY')
    expect(result.enforceableFlags).toEqual([speedOnlyBotFlag])
  })

  it('never weakens an independent deterministic denial while suppressing false bot evidence', () => {
    const result = guardPayoutModelJudgment({
      modelVerdict: 'DENY',
      deterministicVerdict: 'DENY',
      gamblingFlags: [speedOnlyBotFlag],
      serverConductFlags: {
        bot_like_execution: { rapidRoundTrips: 23, instantBigWins: 0, severity: 'none' },
      },
      policy,
    })

    expect(result.effectiveModelVerdict).toBe('DENY')
    expect(result.enforceableFlags).toEqual([])
    expect(result.reviewOnlyFlags).toEqual([speedOnlyBotFlag])
    expect(result.modelDenyDowngraded).toBe(false)
  })
})
