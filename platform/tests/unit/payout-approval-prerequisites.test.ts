import { describe, expect, it } from 'vitest'

import {
  approvalPrerequisiteHoldForVerdict,
  evaluatePayoutApprovalPrerequisites,
} from '@/lib/payout-approval-prerequisites'
import type { PayoutFraudDisposition } from '@/lib/payout-fraud-disposition'

const cleanFraud: PayoutFraudDisposition = {
  disposition: 'none',
  reasonCode: null,
  confirmedSignals: [],
  reviewSignals: [],
  adminSummary: null,
  customerMessage: null,
}

const base = () => ({
  identityLookupComplete: true,
  idenfyVerified: true,
  kycStatus: 'approved',
  kycProvider: 'idenfy',
  chargebackLookupComplete: true,
  fraudDisposition: cleanFraud,
  maeVerifiable: true,
  maeWaived: false,
})

describe('payout approval prerequisites', () => {
  it('passes only when iDenfy, chargebacks, and MAE are all proven', () => {
    expect(evaluatePayoutApprovalPrerequisites(base())).toMatchObject({
      hold: null,
      checks: {
        idenfy_verification: { passed: true, verifiable: true },
        no_confirmed_chargebacks: { passed: true, verifiable: true },
        mae_complete: { passed: true, verifiable: true, waived: false },
      },
    })
  })

  it('holds a non-iDenfy or pending identity instead of approving it', () => {
    const result = evaluatePayoutApprovalPrerequisites({
      ...base(),
      idenfyVerified: false,
      kycStatus: 'pending',
    })
    expect(result.hold).toMatchObject({ reason: 'qualification_unproven' })
    expect(result.checks.idenfy_verification.passed).toBe(false)
  })

  it('holds when the chargeback lookup did not complete', () => {
    const result = evaluatePayoutApprovalPrerequisites({
      ...base(),
      chargebackLookupComplete: false,
      fraudDisposition: {
        ...cleanFraud,
        disposition: 'data_unverifiable',
        reasonCode: 'fraud_data_unverifiable',
      },
    })
    expect(result.hold).toMatchObject({ reason: 'internal_error' })
    expect(result.checks.no_confirmed_chargebacks.verifiable).toBe(false)
  })

  it('holds incomplete MAE, including budget exhaustion represented as unverifiable', () => {
    const result = evaluatePayoutApprovalPrerequisites({
      ...base(),
      maeVerifiable: false,
    })
    expect(result.hold).toMatchObject({ reason: 'qualification_unproven' })
    expect(result.checks.mae_complete).toMatchObject({ passed: false, verifiable: false })
  })

  it('honors the explicit purchased MAE waiver', () => {
    const result = evaluatePayoutApprovalPrerequisites({
      ...base(),
      maeVerifiable: false,
      maeWaived: true,
    })
    expect(result.hold).toBeNull()
    expect(result.checks.mae_complete).toMatchObject({ passed: true, waived: true })
  })

  it('does not mask a confirmed processor chargeback behind a hold', () => {
    const result = evaluatePayoutApprovalPrerequisites({
      ...base(),
      fraudDisposition: {
        ...cleanFraud,
        disposition: 'deny',
        reasonCode: 'fraud_confirmed',
        confirmedSignals: ['processor_chargeback'],
      },
      maeVerifiable: false,
    })
    expect(result.hold).toBeNull()
    expect(result.checks.no_confirmed_chargebacks).toMatchObject({
      passed: false,
      signals: ['processor_chargeback'],
    })
  })
})

describe('prerequisite hold precedence', () => {
  const maeHold = evaluatePayoutApprovalPrerequisites({
    ...base(),
    maeVerifiable: false,
  }).hold

  it('keeps the hold on an otherwise approvable payout', () => {
    expect(approvalPrerequisiteHoldForVerdict({
      hold: maeHold,
      fraudConfirmed: false,
      outcomes: [{ id: 'mae_limit', passed: true, verifiable: false }],
    })).toEqual(maeHold)
  })

  it('does not soften an independent proven rule failure', () => {
    expect(approvalPrerequisiteHoldForVerdict({
      hold: maeHold,
      fraudConfirmed: false,
      outcomes: [
        { id: 'mae_limit', passed: true, verifiable: false },
        { id: 'doubling_down', passed: false, verifiable: true },
      ],
    })).toBeNull()
  })

  it('does not mask confirmed fraud or an unproven positive qualification', () => {
    expect(approvalPrerequisiteHoldForVerdict({
      hold: maeHold,
      fraudConfirmed: true,
      outcomes: [],
    })).toBeNull()
    expect(approvalPrerequisiteHoldForVerdict({
      hold: maeHold,
      fraudConfirmed: false,
      outcomes: [{
        id: 'min_trading_days',
        passed: true,
        verifiable: false,
        kind: 'positive',
      }],
    })).toBeNull()
  })
})
