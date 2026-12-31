import { describe, expect, it } from 'vitest'

import {
  buildPayoutPaymentTerms,
  canonicalPayoutJson,
  payoutDestinationFingerprint,
  validatePayoutPaymentTermsBinding,
  validatePayoutPaymentTermsShape,
} from '@/lib/payout-dispatch-terms'
import {
  buildRequestPayoutCapBasis,
  toPayoutCapBasisProof,
} from '@/lib/payout-cap-proof'
import {
  PAYOUT_TOS_VERSION,
  payoutTosSha256,
  renderPayoutTosText,
  type PayoutTosFacts,
} from '@/lib/payoutTos'

const REQUEST_CREATED_AT = '2026-08-01T12:00:00.000Z'
const PAYOUT_ID = 'payout_terms_test'
const ACCOUNT_ID = 'account_terms_test'
const TOS_FACTS: PayoutTosFacts = {
  grossAmount: 1_500,
  sizeLabel: '$50,000',
  accountRef: 'track 50K',
  methodLabel: 'Bank transfer (ACH)',
  traderSharePct: 0.9,
  netEstimate: 1_350,
  processingMaxDays: 5,
}
const TOS_SNAPSHOT = {
  version: PAYOUT_TOS_VERSION,
  facts: TOS_FACTS,
  holder: 'Immutable Trader',
}
const TOS_SHA = payoutTosSha256(renderPayoutTosText(TOS_FACTS))

function fixture() {
  const paymentDetails = {
    type: 'ach',
    accountHolderName: 'Immutable Trader',
    routingNumber: '123456789',
    accountNumber: '9988776655',
    accountType: 'personalChecking',
    address: {
      address1: '100 Main Street',
      city: 'Austin',
      state: 'TX',
      postalCode: '78701',
    },
  }
  const cap = toPayoutCapBasisProof(buildRequestPayoutCapBasis({
    capturedAt: '2026-08-01T11:59:59.000Z',
    accountId: ACCOUNT_ID,
    requestAmountUsd: 1_500,
    accountSize: 50_000,
    accountStyle: 'track',
    splitBasisAt: '2026-07-15T00:00:00.000Z',
    legacyMigrationBonus: false,
  }))
  if (!cap) throw new Error('fixture cap must be exact')
  const snapshot: Record<string, unknown> = {
    provider: 'wealthcharts',
    databaseAccountId: ACCOUNT_ID,
    capturedAt: '2026-08-01T11:59:59.000Z',
    payoutCapBasis: cap,
  }
  const built = buildPayoutPaymentTerms({
    payoutId: PAYOUT_ID,
    accountId: ACCOUNT_ID,
    requestCreatedAt: REQUEST_CREATED_AT,
    grossAmountUsd: 1_500,
    paymentMethod: 'ach',
    paymentDetails,
    tradeDataSnapshot: snapshot,
    payoutTosVersion: PAYOUT_TOS_VERSION,
    payoutTosSha256: TOS_SHA,
    payoutTosSnapshot: TOS_SNAPSHOT,
  })
  if (!built.ok) throw new Error(built.reason)
  snapshot.payoutPaymentTerms = built.terms
  return {
    paymentDetails,
    snapshot,
    terms: built.terms,
  }
}

function binding(overrides: Record<string, unknown> = {}) {
  const value = fixture()
  return {
    value: value.terms,
    payoutId: PAYOUT_ID,
    accountId: ACCOUNT_ID,
    requestCreatedAt: REQUEST_CREATED_AT,
    grossAmountUsd: 1_500,
    paymentMethod: 'ach',
    paymentDetails: value.paymentDetails,
    tradeDataSnapshot: value.snapshot,
    payoutTosVersion: PAYOUT_TOS_VERSION,
    payoutTosSha256: TOS_SHA,
    payoutTosSnapshot: TOS_SNAPSHOT,
    ...overrides,
  }
}

describe('immutable payout payment terms', () => {
  it('accepts the Date object returned by PostgreSQL for request_created_at', () => {
    const validated = validatePayoutPaymentTermsBinding(binding({
      requestCreatedAt: new Date(REQUEST_CREATED_AT),
    }))

    expect(validated.ok).toBe(true)
  })

  it('rejects an invalid Date object without throwing', () => {
    const validated = validatePayoutPaymentTermsBinding(binding({
      requestCreatedAt: new Date(Number.NaN),
    }))

    expect(validated).toMatchObject({
      ok: false,
      reason: 'payout/request/amount binding is malformed',
    })
  })

  it('freezes exact cents, split, cap basis, rail, destination hash, and signed ToS', () => {
    const { terms } = fixture()
    expect(terms).toMatchObject({
      payoutId: PAYOUT_ID,
      accountId: ACCOUNT_ID,
      requestCreatedAt: REQUEST_CREATED_AT,
      grossAmountCents: 150_000,
      paymentMethod: 'ach',
      paymentRail: 'mercury',
      traderShareBps: 9_000,
      netAmountCents: 135_000,
      payoutTosVersion: PAYOUT_TOS_VERSION,
      payoutTosSha256: TOS_SHA,
      capBasis: {
        accountSizeUsd: 50_000,
        effectiveCapGrossCents: 150_000,
      },
    })
    expect(terms.destinationFingerprintSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(terms.termsSha256).toMatch(/^[a-f0-9]{64}$/)

    const serialized = canonicalPayoutJson(terms)
    expect(serialized).not.toContain('9988776655')
    expect(serialized).not.toContain('123456789')
    expect(serialized).not.toContain('Immutable Trader')
  })

  it('canonicalizes object key order before hashing a destination', () => {
    const { paymentDetails } = fixture()
    const reversed = Object.fromEntries(
      Object.entries(paymentDetails).reverse(),
    )
    const first = payoutDestinationFingerprint({
      paymentMethod: 'ach',
      paymentDetails,
    })
    const second = payoutDestinationFingerprint({
      paymentMethod: 'ach',
      paymentDetails: reversed,
    })
    expect(first).toMatchObject({ ok: true })
    expect(second).toEqual(first)
  })

  it('rejects any raw destination, amount, identity, method, or ToS mutation', () => {
    const changedDestination = binding()
    changedDestination.paymentDetails = {
      ...(changedDestination.paymentDetails as Record<string, unknown>),
      accountNumber: '111122223333',
    }
    expect(validatePayoutPaymentTermsBinding(changedDestination)).toMatchObject({
      ok: false,
    })

    for (const overrides of [
      { payoutId: 'payout_transplanted' },
      { accountId: 'account_transplanted' },
      { requestCreatedAt: '2026-08-01T12:00:01.000Z' },
      { grossAmountUsd: 1_499 },
      { paymentMethod: 'wire' },
      { payoutTosVersion: 'different-tos' },
      { payoutTosSha256: 'b'.repeat(64) },
      {
        payoutTosSnapshot: {
          ...TOS_SNAPSHOT,
          facts: { ...TOS_FACTS, grossAmount: 1_400 },
        },
      },
    ]) {
      expect(
        validatePayoutPaymentTermsBinding(binding(overrides)),
        JSON.stringify(overrides),
      ).toMatchObject({ ok: false })
    }
  })

  it('rejects cap/split tampering even when an attacker changes the embedded fields', () => {
    const { terms, snapshot, paymentDetails } = fixture()
    const tamperedTerms = structuredClone(terms)
    tamperedTerms.capBasis.accountSizeUsd = 150_000
    tamperedTerms.capBasis.effectiveCapGrossCents = 250_000
    expect(validatePayoutPaymentTermsShape(tamperedTerms)).toMatchObject({
      ok: false,
      reason: 'immutable payment terms hash does not match',
    })

    const tamperedSnapshot = structuredClone(snapshot)
    ;(tamperedSnapshot.payoutCapBasis as Record<string, unknown>)
      .splitBasisAt = '2026-01-01T00:00:00.000Z'
    expect(validatePayoutPaymentTermsBinding({
      ...binding(),
      value: terms,
      paymentDetails,
      tradeDataSnapshot: tamperedSnapshot,
    })).toMatchObject({ ok: false })
  })

  it('refuses unsupported methods and legacy rows with no request-time contract', () => {
    const { paymentDetails, snapshot } = fixture()
    expect(buildPayoutPaymentTerms({
      payoutId: PAYOUT_ID,
      accountId: ACCOUNT_ID,
      requestCreatedAt: REQUEST_CREATED_AT,
      grossAmountUsd: 1_500,
      paymentMethod: 'bank',
      paymentDetails,
      tradeDataSnapshot: snapshot,
      payoutTosVersion: PAYOUT_TOS_VERSION,
      payoutTosSha256: TOS_SHA,
      payoutTosSnapshot: TOS_SNAPSHOT,
    })).toMatchObject({
      ok: false,
      reason: 'payment method is unsupported',
    })
    expect(validatePayoutPaymentTermsShape(undefined)).toEqual({
      ok: false,
      reason: 'immutable payment terms are missing',
    })
  })
})
