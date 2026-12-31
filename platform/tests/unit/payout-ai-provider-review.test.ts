import { describe, expect, it } from 'vitest'

import { resolveStrictPayoutEvalDecision } from '@/lib/payout-ai-pipeline'
import { PAYOUT_EVALUATOR_REVISION, PAYOUT_EVIDENCE_SCHEMA_VERSION } from '@/lib/payout-evaluator-revision'

const passingChecks = {
  min_trading_days: { passed: true, verifiable: true, value: 8, required: 8 },
  min_winning_days: { passed: true, verifiable: true, value: 8, required: 6 },
  min_profit_per_win: { passed: true, qualifying_threshold: 130 },
  payout_cap: {
    passed: true,
    value: 1_500,
    size_cap_usd: 2_500,
    effective_cap_usd: 2_500,
  },
  profit_share_limit: {
    passed: true,
    verifiable: true,
    accumulated_profit_usd: 8_725,
    allowed_gross_usd: 4_362.5,
    requested_gross_usd: 1_500,
    required_fraction: 0.5,
  },
  drawdown: {
    passed: true,
    verifiable: true,
    lowest_balance: 50_000,
    floor: 48_000,
    peak: 51_000,
    max_drawdown_observed: 1_000,
  },
  open_positions: { passed: true, verifiable: true, count: 0 },
  contracted_holds: {
    passed: true,
    applies: false,
    applicability_verifiable: true,
    verifiable: false,
    overnight_count: 0,
    weekend_count: 0,
  },
}
const cleanApprovalProof = {
  provider_data_coverage: {
    complete: true,
    conductComplete: true,
    missing: [],
  },
  evidence_contract: {
    version: PAYOUT_EVIDENCE_SCHEMA_VERSION,
    generatedAt: '2026-08-01T00:00:00.000Z',
    evaluatorRevision: PAYOUT_EVALUATOR_REVISION,
    claims: [],
  },
}

describe('resolveStrictPayoutEvalDecision provider-data pin', () => {
  it('ignores a model denial when server-owned evidence approves', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'DENY',
      llm_verdict: 'DENY',
      deterministic_verdict: 'APPROVE',
      checks: passingChecks,
      ...cleanApprovalProof,
      conduct_flags: {
        bot_like_execution: {
          rapidRoundTrips: 23,
          instantBigWins: 0,
          severity: 'none',
        },
      },
      gambling_flags: [{
        severity: 'moderate',
        type: 'rapid_execution_pattern',
        detail: '23 same-second round trips.',
        rule_key: 'bot_like_execution',
      }],
    } as any)).toBe('APPROVE')
  })

  it('does not grant an arbitrary model rule key verdict authority', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'DENY',
      llm_verdict: 'DENY',
      deterministic_verdict: 'APPROVE',
      checks: passingChecks,
      ...cleanApprovalProof,
      conduct_flags: {
        bot_like_execution: {
          rapidRoundTrips: 23,
          instantBigWins: 0,
          severity: 'none',
        },
      },
      gambling_flags: [{
        severity: 'moderate',
        type: 'rapid_execution_pattern',
        detail: '23 same-second round trips.',
        rule_key: 'rapid_execution_pattern',
      }],
    } as any)).toBe('APPROVE')
  })

  it('still DENYs a separate structured hard flag beside speed-only context', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'DENY',
      llm_verdict: 'DENY',
      deterministic_verdict: 'DENY',
      checks: passingChecks,
      gambling_flags: [
        {
          severity: 'moderate',
          type: 'rapid_execution_pattern',
          detail: '23 same-second round trips.',
          rule_key: 'bot_like_execution',
        },
        {
          severity: 'severe',
          type: 'profit_concentration',
          detail: 'Server-backed profit concentration denial.',
          rule_key: 'profit_concentration',
        },
      ],
      conduct_flags: {
        bot_like_execution: {
          rapidRoundTrips: 23,
          instantBigWins: 0,
          severity: 'none',
        },
        profit_concentration: { severity: 'deny' },
      },
    } as any)).toBe('DENY')
  })

  it('does not let an LLM hard flag convert incomplete evidence into a denial', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'DENY',
      llm_verdict: 'DENY',
      deterministic_verdict: 'REVIEW',
      review_reason: 'data_unverifiable',
      provider_data_coverage: { complete: false, conductComplete: false, missing: ['fill_pairing'] },
      checks: passingChecks,
      gambling_flags: [{ severity: 'severe', type: 'model_pattern', detail: 'unverified' }],
    } as any)).toBe('REVIEW')
  })

  it('preserves a conclusive deterministic DENY despite incomplete provider coverage', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'DENY',
      llm_verdict: 'APPROVE',
      deterministic_verdict: 'DENY',
      review_reason: 'data_unverifiable',
      provider_data_coverage: { complete: false, conductComplete: false, missing: ['mae'] },
      checks: { drawdown: { passed: false } },
      gambling_flags: [],
    } as any)).toBe('DENY')
  })

  it('keeps an otherwise clean deterministic approval when its optional LLM run is unavailable', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'APPROVE',
      deterministic_verdict: 'APPROVE',
      checks: passingChecks,
      ...cleanApprovalProof,
      _llm_unavailable: true,
      gambling_flags: [],
    } as any)).toBe('APPROVE')
  })

  it('preserves a conclusive deterministic denial when its LLM run is unavailable', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'DENY',
      deterministic_verdict: 'DENY',
      checks: { drawdown: { passed: false } },
      _llm_unavailable: true,
      gambling_flags: [],
    } as any)).toBe('DENY')
  })

  it.each(['review', 'data_unverifiable'] as const)(
    'keeps a typed non-conclusive fraud %s in REVIEW despite model failure/escalation',
    (disposition) => {
      expect(resolveStrictPayoutEvalDecision({
        decision: 'DENY',
        llm_verdict: 'DENY',
        deterministic_verdict: 'REVIEW',
        review_reason: disposition === 'review' ? 'fraud' : 'data_unverifiable',
        fraud_disposition: { disposition },
        checks: passingChecks,
        _llm_unavailable: true,
        gambling_flags: [{ severity: 'moderate', type: 'model_pattern', detail: 'non-conclusive' }],
      } as any)).toBe('REVIEW')
    },
  )
})
