import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PAYOUT_CAP_BASIS_COVERAGE_TOKEN,
  buildRequestPayoutCapBasis,
  evaluateSignedAgreementInvariantPayoutCap,
  evaluateRequestBoundPayoutCap,
  resolveRequestBoundPayoutCapBasis,
  toPayoutCapBasisProof,
} from '@/lib/payout-cap-proof'

const ACCOUNT_ID = 'account-cap-proof-1'
const REQUEST_AMOUNT = 1_500
const CAPTURED_AT = '2026-08-01T12:00:00.000Z'
const REQUEST_CREATED_AT = '2026-08-01T12:00:01.000Z'
const CURRENT_SPLIT_BASIS = '2026-07-01T12:00:00.000Z'

function v1Proof(overrides: Record<string, unknown> = {}) {
  const resolution = buildRequestPayoutCapBasis({
    capturedAt: CAPTURED_AT,
    accountId: ACCOUNT_ID,
    requestAmountUsd: REQUEST_AMOUNT,
    accountSize: 50_000,
    accountStyle: 'track',
    splitBasisAt: CURRENT_SPLIT_BASIS,
    legacyMigrationBonus: false,
  })
  const proof = toPayoutCapBasisProof(resolution)
  if (!proof) throw new Error('fixture cap proof did not build')
  return { ...proof, ...overrides }
}

function check(snapshot: unknown, amount = REQUEST_AMOUNT) {
  return evaluateRequestBoundPayoutCap({
    snapshot,
    expectedAccountId: ACCOUNT_ID,
    expectedRequestAmountUsd: amount,
    expectedRequestCreatedAt: REQUEST_CREATED_AT,
  })
}

describe('request-bound payout cap proof', () => {
  it('recovers a legacy 150k cap from an account-bound signed agreement', () => {
    const result = evaluateSignedAgreementInvariantPayoutCap({
      expectedAccountId: ACCOUNT_ID,
      expectedRequestAmountUsd: 2_500,
      expectedRequestCreatedAt: REQUEST_CREATED_AT,
      agreement: {
        accountId: ACCOUNT_ID,
        agreementId: 'agr-legacy-150k',
        acceptedAt: CAPTURED_AT,
        accountSize: 150_000,
        signatureMatchedHolder: true,
      },
    })

    expect(result).toMatchObject({
      passed: true,
      verifiable: true,
      basis_exact: true,
      basis_source: 'signed_agreement_invariant_cap',
      account_size_usd: 150_000,
      effective_cap_usd: 2_500,
    })
  })

  it('does not guess a legacy cap when size can differ for locked Gen-2', () => {
    const result = evaluateSignedAgreementInvariantPayoutCap({
      expectedAccountId: ACCOUNT_ID,
      expectedRequestAmountUsd: 1_500,
      expectedRequestCreatedAt: REQUEST_CREATED_AT,
      agreement: {
        accountId: ACCOUNT_ID,
        agreementId: 'agr-legacy-50k',
        acceptedAt: CAPTURED_AT,
        accountSize: 50_000,
        signatureMatchedHolder: true,
      },
    })

    expect(result).toMatchObject({
      passed: true,
      verifiable: false,
      basis_exact: false,
      basis_failure_reason: 'cap_not_invariant_without_generation',
    })
  })

  it('refuses an unsigned or cross-account agreement', () => {
    const base = {
      expectedAccountId: ACCOUNT_ID,
      expectedRequestAmountUsd: 2_500,
      expectedRequestCreatedAt: REQUEST_CREATED_AT,
      agreement: {
        accountId: ACCOUNT_ID,
        agreementId: 'agr-legacy-150k',
        acceptedAt: CAPTURED_AT,
        accountSize: 150_000,
        signatureMatchedHolder: false,
      },
    }
    expect(evaluateSignedAgreementInvariantPayoutCap(base))
      .toMatchObject({ verifiable: false, basis_failure_reason: 'signed_agreement_signature_unverified' })
    expect(evaluateSignedAgreementInvariantPayoutCap({
      ...base,
      agreement: { ...base.agreement, accountId: 'another-account', signatureMatchedHolder: true },
    })).toMatchObject({ verifiable: false, basis_failure_reason: 'account_binding_mismatch' })
  })

  it('builds the exact supported size/generation/split tuple', () => {
    const proof = v1Proof()

    expect(proof).toMatchObject({
      version: 1,
      source: 'request_cap_basis_v1',
      accountId: ACCOUNT_ID,
      requestAmountUsd: REQUEST_AMOUNT,
      accountSize: 50_000,
      accountStyle: 'track',
      splitBasisAt: CURRENT_SPLIT_BASIS,
      legacyMigrationBonus: false,
      generation: 3,
      accountCapGrossUsd: 1_500,
      globalCapGrossUsd: 2_500,
      effectiveCapGrossUsd: 1_500,
    })
  })

  it('recomputes the locked Gen-2 exception from its exact raw inputs', () => {
    const resolution = buildRequestPayoutCapBasis({
      capturedAt: CAPTURED_AT,
      accountId: ACCOUNT_ID,
      requestAmountUsd: 1_900,
      accountSize: 25_000,
      accountStyle: 'track',
      splitBasisAt: '2026-06-20T12:00:00.000Z',
      legacyMigrationBonus: false,
    })

    expect(resolution).toMatchObject({
      exact: true,
      basis: {
        generation: 2,
        accountCapGrossUsd: 2_000,
        effectiveCapGrossUsd: 2_000,
      },
    })
  })

  it('refuses unknown size/style/split inputs instead of applying a small-cap default', () => {
    const base = {
      capturedAt: CAPTURED_AT,
      accountId: ACCOUNT_ID,
      requestAmountUsd: REQUEST_AMOUNT,
      accountSize: 50_000,
      accountStyle: 'track',
      splitBasisAt: CURRENT_SPLIT_BASIS,
      legacyMigrationBonus: false,
    }

    expect(buildRequestPayoutCapBasis({
      ...base,
      accountSize: 75_000,
    })).toEqual({ exact: false, reason: 'account_size_unsupported' })
    expect(buildRequestPayoutCapBasis({
      ...base,
      accountStyle: undefined,
    })).toEqual({ exact: false, reason: 'account_style_unsupported' })
    expect(buildRequestPayoutCapBasis({
      ...base,
      splitBasisAt: null,
    })).toEqual({ exact: false, reason: 'split_basis_missing' })
  })

  it('returns an exact clean or breach result only from the validated proof', () => {
    const clean = check({ payoutCapBasis: v1Proof() })
    const breach = check(
      { payoutCapBasis: v1Proof({ requestAmountUsd: 1_501 }) },
      1_501,
    )

    expect(clean).toMatchObject({
      passed: true,
      verifiable: true,
      basis_exact: true,
      request_amount_exact: true,
      account_size_usd: 50_000,
      account_size_supported: true,
      account_style: 'track',
      split_basis_at: CURRENT_SPLIT_BASIS,
      split_basis_exact: true,
      generation: 3,
      generation_inputs_exact: true,
      effective_cap_usd: 1_500,
    })
    expect(breach).toMatchObject({
      passed: false,
      verifiable: true,
      basis_exact: true,
      value: 1_501,
      effective_cap_usd: 1_500,
    })
  })

  it('treats a tampered derived cap as unknown, never as a denial', () => {
    const result = check({
      payoutCapBasis: v1Proof({ effectiveCapGrossUsd: 1_000 }),
    })

    expect(result).toMatchObject({
      passed: true,
      verifiable: false,
      basis_exact: false,
      basis_failure_reason: 'effective_cap_mismatch',
      effective_cap_usd: null,
    })
  })

  it('does not accept a mutable live-account-shaped fallback', () => {
    const result = check({
      account: { startBalance: 50_000 },
      capturedAt: CAPTURED_AT,
      clientReported: { amount: REQUEST_AMOUNT },
    })

    expect(result).toMatchObject({
      passed: true,
      verifiable: false,
      basis_exact: false,
      basis_failure_reason: 'basis_missing',
    })
  })

  it('accepts only a complete immutable legacy rule-context tuple', () => {
    const snapshot = {
      capturedAt: CAPTURED_AT,
      databaseAccountId: ACCOUNT_ID,
      clientReported: { amount: REQUEST_AMOUNT },
      ruleContext: {
        accountSize: 50_000,
        accountStyle: 'street',
        splitBasisAt: CURRENT_SPLIT_BASIS,
        powerups: {},
      },
    }

    expect(resolveRequestBoundPayoutCapBasis({
      snapshot,
      expectedAccountId: ACCOUNT_ID,
      expectedRequestAmountUsd: REQUEST_AMOUNT,
      expectedRequestCreatedAt: REQUEST_CREATED_AT,
    })).toMatchObject({
      exact: true,
      basis: {
        source: 'legacy_frozen_rule_context',
        accountSize: 50_000,
        accountStyle: 'street',
        generation: 3,
        effectiveCapGrossUsd: 1_500,
      },
    })

    expect(check({
      ...snapshot,
      ruleContext: {
        ...snapshot.ruleContext,
        splitBasisAt: null,
      },
    })).toMatchObject({
      passed: true,
      verifiable: false,
      basis_failure_reason: 'split_basis_missing',
    })
  })

  it('rejects stale/mismatched request bindings and future-stamped bases', () => {
    expect(check({
      payoutCapBasis: v1Proof({ accountId: 'another-account' }),
    })).toMatchObject({
      passed: true,
      verifiable: false,
      basis_failure_reason: 'account_binding_mismatch',
    })
    expect(check({
      payoutCapBasis: v1Proof({ requestAmountUsd: 1_499 }),
    })).toMatchObject({
      passed: true,
      verifiable: false,
      basis_failure_reason: 'request_amount_mismatch',
    })
    expect(check({
      payoutCapBasis: v1Proof({ capturedAt: '2026-08-02T00:00:00.000Z' }),
    })).toMatchObject({
      passed: true,
      verifiable: false,
      basis_failure_reason: 'basis_timestamp_after_request',
    })
  })

  it('wires unknown cap basis to machine-pending and exact receipt fields', () => {
    const root = process.cwd()
    const evaluator = fs.readFileSync(
      path.join(
        root,
        'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts',
      ),
      'utf8',
    )
    const pipeline = fs.readFileSync(
      path.join(root, 'src/lib/payout-ai-pipeline.ts'),
      'utf8',
    )
    const submit = fs.readFileSync(
      path.join(root, 'src/app/api/payouts/route.ts'),
      'utf8',
    )

    expect(PAYOUT_CAP_BASIS_COVERAGE_TOKEN)
      .toBe('payout_cap_basis_unverifiable')
    expect(evaluator).toContain('payout_cap: payoutCapCheck')
    expect(evaluator).toContain('checks.payout_cap.verifiable === true')
    expect(evaluator).toContain('checks.payout_cap.basis_exact === true')
    expect(evaluator).toContain('PAYOUT_CAP_BASIS_COVERAGE_TOKEN')
    expect(evaluator).toContain("'checks.payout_cap.split_basis_at'")
    expect(evaluator).not.toContain(
      'payout.tradeDataSnapshot.account?.startBalance ?? account?.accountSize ?? 50000',
    )

    expect(pipeline).toContain(
      'payoutCapCheck.verifiable !== true',
    )
    expect(pipeline).toContain(
      'missing: [PAYOUT_CAP_BASIS_COVERAGE_TOKEN]',
    )
    expect(submit).toContain('const payoutCapBasisResolution =')
    expect(submit).toContain('payoutCapBasis,')
  })
})
