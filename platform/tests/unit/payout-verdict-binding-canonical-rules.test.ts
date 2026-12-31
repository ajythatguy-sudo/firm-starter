import { describe, expect, it } from 'vitest'
import { validatePayoutVerdictBinding } from '@/lib/payout-verdict-binding'
import { PAYOUT_EVALUATOR_REVISION } from '@/lib/payout-evaluator-revision'

const REQUEST_CREATED_AT = '2026-08-20T18:00:00.000Z'

const expected = {
  expectedDecision: 'DENY' as const,
  expectedPayoutId: 'payout_test_binding',
  expectedUserId: 'user_test_binding',
  expectedAccountId: 'acc_test_binding',
  expectedRequestCreatedAt: REQUEST_CREATED_AT,
  expectedProvider: 'volumetrica' as const,
  expectedEvalGeneration: 12,
  expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
}

const evidence = (failedRules: unknown) => ({
  v: 6,
  run: {
    payout_id: expected.expectedPayoutId,
    user_id: expected.expectedUserId,
    account_id: expected.expectedAccountId,
    request_created_at: REQUEST_CREATED_AT,
    provider: 'volumetrica',
    evaluator_rev: PAYOUT_EVALUATOR_REVISION,
    eval_generation: 12,
  },
  adjudication: {
    decision: 'DENY',
    reason_code: 'payout_rule_violation',
    authority: 'server_deterministic',
    ...(failedRules === undefined ? {} : { failed_rules: failedRules }),
  },
})

describe('verdict binding — canonical failed rules on the read path', () => {
  it('accepts a canonical rule id', () => {
    const r = validatePayoutVerdictBinding({ evidence: evidence(['mae_limit']), ...expected })
    expect(r.ok).toBe(true)
  })

  it('REFUSES a non-canonical rule id instead of authorizing an unlabelable denial', () => {
    const r = validatePayoutVerdictBinding({ evidence: evidence(['made_up_rule']), ...expected })
    expect(r.ok).toBe(false)
    expect((r as any).reason).toBe('verdict binding names no failed rule')
  })

  it('drops non-canonical entries but keeps the canonical ones', () => {
    const r = validatePayoutVerdictBinding({
      evidence: evidence(['made_up_rule', 'doubling_down']),
      ...expected,
    })
    expect(r.ok).toBe(true)
    expect((r as any).binding.adjudication.failed_rules).toEqual(['doubling_down'])
  })

  it('reproduces the 2026-08-21 production failure: adjudication with no failed_rules key', () => {
    const r = validatePayoutVerdictBinding({ evidence: evidence(undefined), ...expected })
    expect(r.ok).toBe(false)
    expect((r as any).reason).toBe('verdict binding names no failed rule')
  })
})
