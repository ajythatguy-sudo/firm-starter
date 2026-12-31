import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { resolveStrictPayoutEvalDecision } from '@/lib/payout-ai-pipeline'
import { PAYOUT_EVALUATOR_REVISION, PAYOUT_EVIDENCE_SCHEMA_VERSION } from '@/lib/payout-evaluator-revision'

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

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

describe('terminal payout verdict contract', () => {
  it('never converts incomplete evidence into a denial', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'DENY',
      llm_verdict: 'DENY',
      deterministic_verdict: 'REVIEW',
      review_reason: 'data_unverifiable',
      checks: { eligibility: { passed: true } },
      provider_data_coverage: {
        complete: false,
        conductComplete: false,
        missing: ['cycle_start_stream_cursor_missing'],
      },
      gambling_flags: [{ severity: 'severe', type: 'model_only', detail: 'unsupported' }],
    } as any)).toBe('REVIEW')
  })

  it('preserves a conclusive server-owned denial', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'APPROVE',
      llm_verdict: 'APPROVE',
      deterministic_verdict: 'DENY',
      checks: { payout_cap: { passed: false } },
      gambling_flags: [],
    } as any)).toBe('DENY')
  })

  it('allows a deterministic approval when the optional model is unavailable', () => {
    expect(resolveStrictPayoutEvalDecision({
      decision: 'REVIEW',
      deterministic_verdict: 'APPROVE',
      checks: passingChecks,
      provider_data_coverage: {
        complete: true,
        conductComplete: true,
        missing: [],
      },
      evidence_contract: {
        version: PAYOUT_EVIDENCE_SCHEMA_VERSION,
        generatedAt: new Date().toISOString(),
        evaluatorRevision: PAYOUT_EVALUATOR_REVISION,
        claims: [],
      },
      _llm_unavailable: true,
      gambling_flags: [],
    } as any)).toBe('APPROVE')
  })

})

describe('retired strict-deny wiring', () => {
  it('contains no unverifiable-to-deny mapper or policy copy', () => {
    const pipeline = source('src/lib/payout-ai-pipeline.ts')
    const route = source('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    expect(pipeline).not.toContain('applyStrictBinaryVerdictPolicy')
    expect(route).not.toContain('applyStrictBinaryVerdictPolicy')
    expect(pipeline).not.toContain('STRICT_UNVERIFIABLE_DENY_CUSTOMER_MESSAGE')
    expect(route).not.toContain('STRICT-BINARY DENY')
  })

  it('persists REVIEW as machine-owned pending with a null verdict', () => {
    const route = source('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    const db = source('src/lib/db.ts')
    expect(route).toContain("parsed.decision === 'REVIEW'")
    expect(route).toContain('setPayoutAiEvalPending')
    expect(db).toContain("ai_eval_decision = NULL")
    expect(db).toContain("ai_eval_status = 'pending'")
    expect(db).not.toContain("ai_eval_reason_code = 'strict_deny_data_unverifiable'")
  })

  it('keeps the model explanation-only', () => {
    const route = source('src/app/api/admin/payouts/evaluate/[payoutId]/route.ts')
    expect(route).toContain('parsed.decision = deterministicVerdictStr')
    expect(route).not.toContain('parsed.decision = mergeVerdicts')
    expect(route).toContain('The model is explanation-only')
  })
})
