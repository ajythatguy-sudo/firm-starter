import { describe, it, expect } from 'vitest'
import {
  PAYOUT_VERDICT_BINDING_VERSION,
  buildPayoutVerdictBinding,
  validatePayoutVerdictBinding,
  validatePayoutDenialBinding,
  validatePayoutApprovalRecord,
  resolveVerdictProvider,
  canonicalVerdictProvider,
} from '@/lib/payout-verdict-binding'

const RUN = {
  payoutId: 'payout-1',
  userId: 'user-1',
  accountId: 'acct-1',
  requestCreatedAt: '2026-07-20T15:00:00.000Z',
  provider: 'wealthcharts' as const,
  evaluatorRevision: 'rev-test',
  evalGeneration: 3,
}

const expected = {
  expectedPayoutId: RUN.payoutId,
  expectedUserId: RUN.userId,
  expectedAccountId: RUN.accountId,
  expectedRequestCreatedAt: RUN.requestCreatedAt,
  expectedProvider: RUN.provider,
  expectedEvaluatorRevision: RUN.evaluatorRevision,
  expectedEvalGeneration: RUN.evalGeneration,
}

describe('provider attribution', () => {
  it('accepts only wealthcharts and volumetrica', () => {
    expect(canonicalVerdictProvider('wealthcharts')).toBe('wealthcharts')
    expect(canonicalVerdictProvider('VOLUMETRICA')).toBe('volumetrica')

    expect(canonicalVerdictProvider('tradesea')).toBeNull()
    expect(canonicalVerdictProvider('')).toBeNull()
    expect(canonicalVerdictProvider(undefined)).toBeNull()
  })

  it('refuses a conflict between the row and the frozen snapshot', () => {
    const conflict = resolveVerdictProvider({
      provider: 'wealthcharts',
      tradeDataSnapshot: { provider: 'volumetrica' },
    })
    expect(conflict.ok).toBe(false)
  })

  it('refuses an unrecognised string instead of falling through to the other side', () => {

    const bad = resolveVerdictProvider({
      provider: 'wealthcharts',
      tradeDataSnapshot: { provider: 'tradesea' },
    })
    expect(bad.ok).toBe(false)
    const alsoBad = resolveVerdictProvider({
      provider: 'tradesea',
      tradeDataSnapshot: { provider: 'wealthcharts' },
    })
    expect(alsoBad.ok).toBe(false)
  })

  it('resolves when only one side names a provider', () => {
    expect(resolveVerdictProvider({ tradeDataSnapshot: { provider: 'volumetrica' } }))
      .toEqual({ ok: true, provider: 'volumetrica' })
    expect(resolveVerdictProvider({ provider: 'wealthcharts' }))
      .toEqual({ ok: true, provider: 'wealthcharts' })
    expect(resolveVerdictProvider({}).ok).toBe(false)
  })
})

describe('building a binding', () => {
  it('stamps the full run identity', () => {
    const binding = buildPayoutVerdictBinding({ ...RUN, decision: 'APPROVE' })!
    expect(binding.v).toBe(PAYOUT_VERDICT_BINDING_VERSION)
    expect(binding.run).toEqual({
      payout_id: 'payout-1',
      user_id: 'user-1',
      account_id: 'acct-1',
      request_created_at: '2026-07-20T15:00:00.000Z',
      provider: 'wealthcharts',
      evaluator_rev: 'rev-test',
      eval_generation: 3,
    })
    expect(binding.adjudication.authority).toBe('server_deterministic')
  })

  it('refuses a DENY that names no failed rule', () => {
    expect(buildPayoutVerdictBinding({ ...RUN, decision: 'DENY' })).toBeNull()
    expect(buildPayoutVerdictBinding({ ...RUN, decision: 'DENY', failedRules: [] })).toBeNull()
    expect(
      buildPayoutVerdictBinding({ ...RUN, decision: 'DENY', failedRules: ['doubling_down'] }),
    ).not.toBeNull()
  })

  it('refuses a malformed generation or request instant', () => {
    expect(buildPayoutVerdictBinding({ ...RUN, evalGeneration: 0, decision: 'APPROVE' })).toBeNull()
    expect(buildPayoutVerdictBinding({ ...RUN, evalGeneration: 1.5, decision: 'APPROVE' })).toBeNull()
    expect(buildPayoutVerdictBinding({ ...RUN, requestCreatedAt: 'nope', decision: 'APPROVE' })).toBeNull()
  })

  it('omits payment_terms entirely when none is supplied', () => {
    const binding = buildPayoutVerdictBinding({ ...RUN, decision: 'APPROVE' })!
    expect('payment_terms' in binding).toBe(false)
  })
})

describe('validating a binding', () => {
  const approve = buildPayoutVerdictBinding({ ...RUN, decision: 'APPROVE' })!
  const deny = buildPayoutVerdictBinding({
    ...RUN, decision: 'DENY', reasonCode: 'conduct_deny', failedRules: ['doubling_down'],
  })!

  it('accepts a matching binding', () => {
    const ok = validatePayoutVerdictBinding({
      evidence: approve, expectedDecision: 'APPROVE', ...expected,
    })
    expect(ok.ok).toBe(true)
  })

  it('refuses every drift in the run identity', () => {
    const drifts: Array<[string, Record<string, unknown>]> = [
      ['payout', { expectedPayoutId: 'other' }],
      ['user', { expectedUserId: 'other' }],
      ['account', { expectedAccountId: 'other' }],
      ['request instant', { expectedRequestCreatedAt: '2026-07-20T15:00:01.000Z' }],
      ['provider', { expectedProvider: 'volumetrica' }],
      ['evaluator revision', { expectedEvaluatorRevision: 'rev-other' }],
      ['generation', { expectedEvalGeneration: 4 }],
    ]
    for (const [label, drift] of drifts) {
      const result = validatePayoutVerdictBinding({
        evidence: approve, expectedDecision: 'APPROVE', ...expected, ...drift,
      })
      expect(result.ok, `${label} drift must refuse`).toBe(false)
    }
  })

  it('treats the same instant in a different string form as equal', () => {
    const ok = validatePayoutVerdictBinding({
      evidence: approve,
      expectedDecision: 'APPROVE',
      ...expected,
      expectedRequestCreatedAt: '2026-07-20T15:00:00Z',
    })
    expect(ok.ok).toBe(true)
  })

  it('refuses a version bump, a missing run stamp, and a missing adjudication', () => {
    for (const broken of [
      { ...approve, v: 2 },
      { ...approve, run: undefined },
      { ...approve, adjudication: undefined },
      { ...approve, adjudication: { ...approve.adjudication, authority: 'model' } },
      null,
      'string',
      [],
    ]) {
      const result = validatePayoutVerdictBinding({
        evidence: broken, expectedDecision: 'APPROVE', ...expected,
      })
      expect(result.ok).toBe(false)
    }
  })

  it('will not let a DENY binding authorize an APPROVE, or the reverse', () => {
    expect(validatePayoutVerdictBinding({
      evidence: deny, expectedDecision: 'APPROVE', ...expected,
    }).ok).toBe(false)
    expect(validatePayoutVerdictBinding({
      evidence: approve, expectedDecision: 'DENY', ...expected,
    }).ok).toBe(false)
  })

  it('refuses a DENY whose failed-rule list was emptied after the fact', () => {
    const gutted = { ...deny, adjudication: { ...deny.adjudication, failed_rules: [] } }
    const result = validatePayoutDenialBinding({ evidence: gutted, ...expected })
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toMatch(/names no failed rule/)
  })

  it('carries the failed rules through so the trader message can name them', () => {
    const result = validatePayoutDenialBinding({ evidence: deny, ...expected })
    expect(result.ok).toBe(true)
    expect(result.ok === true && result.binding.adjudication.failed_rules)
      .toEqual(['doubling_down'])
  })
})

describe('validatePayoutApprovalRecord — the row-level money gate', () => {
  const row = {
    id: RUN.payoutId,
    userId: RUN.userId,
    accountId: RUN.accountId,
    createdAt: RUN.requestCreatedAt,
    provider: 'wealthcharts',
    tradeDataSnapshot: { provider: 'wealthcharts', databaseAccountId: RUN.accountId },
    status: 'approved',
    aiEvalStatus: 'complete',
    aiEvalDecision: 'APPROVE',
    aiEvalReasonCode: null,
    aiEvalGeneration: RUN.evalGeneration,
    aiEvalEvidence: buildPayoutVerdictBinding({ ...RUN, decision: 'APPROVE' }),
  }
  const args = {
    expectedEvaluatorRevision: RUN.evaluatorRevision,
    allowedStatuses: ['approved', 'processing', 'paid'] as const,
  }

  it('refuses a status outside the allowed set', () => {
    const r = validatePayoutApprovalRecord({
      payout: { ...row, status: 'pending' }, ...args,
    })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/not eligible/)
  })

  it('refuses an incomplete eval, a non-APPROVE decision, and a fraud reason code', () => {
    for (const patch of [
      { aiEvalStatus: 'pending' },
      { aiEvalDecision: 'DENY' },
      { aiEvalDecision: null },
      { aiEvalReasonCode: 'fraud_confirmed' },
      { aiEvalGeneration: 0 },
      { aiEvalGeneration: null },
    ]) {
      expect(
        validatePayoutApprovalRecord({ payout: { ...row, ...patch }, ...args }).ok,
        JSON.stringify(patch),
      ).toBe(false)
    }
  })

  it('refuses a snapshot bound to a different account', () => {
    const r = validatePayoutApprovalRecord({
      payout: { ...row, tradeDataSnapshot: { provider: 'wealthcharts', databaseAccountId: 'other' } },
      ...args,
    })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/account identity conflicts/)
  })

  it('refuses a superseded generation — the whole point of the binding', () => {
    const r = validatePayoutApprovalRecord({
      payout: { ...row, aiEvalGeneration: 4 }, ...args,
    })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/generation is stale/)
  })

  it('refuses a stale evaluator revision', () => {
    const r = validatePayoutApprovalRecord({
      payout: row, ...args, expectedEvaluatorRevision: 'rev-newer',
    })
    expect(r.ok).toBe(false)
  })

  it('refuses when the frozen payment terms are absent', () => {

    const r = validatePayoutApprovalRecord({ payout: row, ...args })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.reason).toMatch(/payment terms/)
  })
})

describe('request-boundary comparison keeps milliseconds', () => {
  const iso = '2026-07-22T21:19:41.127Z'
  const base = {
    expectedPayoutId: 'p1', expectedUserId: 'u1', expectedAccountId: 'a1',
    expectedProvider: 'wealthcharts' as const,
    expectedEvaluatorRevision: 'rev-1', expectedEvalGeneration: 3,
  }
  const evidence = buildPayoutVerdictBinding({
    decision: 'APPROVE', reasonCode: 'eligible', failedRules: [],
    payoutId: 'p1', userId: 'u1', accountId: 'a1',
    requestCreatedAt: iso, provider: 'wealthcharts',
    evaluatorRevision: 'rev-1', evalGeneration: 3,
  })

  it('a Date carrying milliseconds matches its own ISO string', () => {
    const res = validatePayoutVerdictBinding({
      evidence, expectedDecision: 'APPROVE',
      expectedRequestCreatedAt: new Date(iso), ...base,
    })
    expect(res.ok, (res as any).reason).toBe(true)
  })

  it('the ISO string form matches too', () => {
    const res = validatePayoutVerdictBinding({
      evidence, expectedDecision: 'APPROVE',
      expectedRequestCreatedAt: iso, ...base,
    })
    expect(res.ok).toBe(true)
  })

  it('a genuinely different instant is still rejected', () => {
    const res = validatePayoutVerdictBinding({
      evidence, expectedDecision: 'APPROVE',
      expectedRequestCreatedAt: '2026-07-22T21:19:42.127Z', ...base,
    })
    expect(res.ok).toBe(false)
    expect((res as any).reason).toMatch(/request boundary changed/)
  })

  it('and a one-millisecond difference is still a different instant', () => {
    const res = validatePayoutVerdictBinding({
      evidence, expectedDecision: 'APPROVE',
      expectedRequestCreatedAt: '2026-07-22T21:19:41.128Z', ...base,
    })
    expect(res.ok).toBe(false)
  })
})
