import { describe, expect, it } from 'vitest'
import {
  payoutDestinationFingerprintSha256,
  payoutJsonSha256,
  validateImmutableDispatchCommand,
} from '../../services/discord-bot/src/payout-payment-terms'

function fixture() {
  const paymentDetails = {
    type: 'ach',
    accountHolderName: 'Trader',
    routingNumber: '021000021',
    accountNumber: '123456789',
  }
  const payload = {
    version: 1,
    payoutId: 'payout-1',
    grossAmountCents: 100_000,
    netAmountCents: 90_000,
    traderShareBps: 9_000,
    paymentMethod: 'ach',
    paymentRail: 'mercury',
    destinationFingerprintSha256:
      payoutDestinationFingerprintSha256(paymentDetails) as string,
    capBasis: { effectiveCapGrossCents: 150_000 },
  }
  const paymentTerms = {
    ...payload,
    termsSha256: payoutJsonSha256(payload),
  }
  const approvalEvidence = {
    verdict: 'APPROVE',
    payment_terms: paymentTerms,
  }
  return {
    rail: 'mercury' as const,
    terms: {
      payoutRequestId: 'payout-1',
      grossAmountCents: 100_000,
      netAmountCents: 90_000,
      traderShareBps: 9_000,
      paymentMethod: 'ach',
      destinationFingerprintSha256:
        payload.destinationFingerprintSha256,
      approvalEvidenceSha256: payoutJsonSha256(approvalEvidence),
      paymentTermsSha256: paymentTerms.termsSha256,
      snapshotPaymentTerms: paymentTerms,
      evidencePaymentTerms: paymentTerms,
      approvalEvidence,
      paymentDetails,
    },
    maxGrossCents: 250_000,
    maxNetCents: 225_000,
  }
}

describe('bot immutable payout payment terms', () => {
  it('accepts one canonically bound command and approval artifact', () => {
    expect(validateImmutableDispatchCommand(fixture())).toEqual({ ok: true })
  })

  it('refuses destination, evidence, amount, and payout-binding tampering', () => {
    const destination = fixture()
    destination.terms.paymentDetails = {
      ...destination.terms.paymentDetails,
      accountNumber: '999999999',
    }
    expect(validateImmutableDispatchCommand(destination)).toMatchObject({
      ok: false,
      reason: 'raw payment destination fingerprint mismatch',
    })

    const evidence = fixture()
    evidence.terms.approvalEvidence = { verdict: 'DENY' }
    expect(validateImmutableDispatchCommand(evidence)).toMatchObject({
      ok: false,
      reason: 'approval evidence hash mismatch',
    })

    const amount = fixture()
    amount.terms.netAmountCents = 89_999
    expect(validateImmutableDispatchCommand(amount)).toMatchObject({
      ok: false,
      reason: 'immutable command amount/share terms are invalid',
    })

    const payout = fixture()
    payout.terms.payoutRequestId = 'payout-2'
    expect(validateImmutableDispatchCommand(payout)).toMatchObject({
      ok: false,
      reason: 'immutable payment terms payout binding mismatch',
    })
  })
})
