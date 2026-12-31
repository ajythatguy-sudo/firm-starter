import type { PayoutFraudDisposition } from './payout-fraud-disposition'
import {
  payoutRuleKind,
  type PayoutHoldReason,
  type PayoutRuleOutcome,
} from './payout-rules-verdict'

export interface PayoutApprovalPrerequisiteInput {
  identityLookupComplete: boolean
  idenfyVerified: boolean
  kycStatus?: string | null
  kycProvider?: string | null
  chargebackLookupComplete: boolean
  fraudDisposition: PayoutFraudDisposition
  maeVerifiable: boolean
  maeWaived: boolean
}

export interface PayoutApprovalPrerequisiteResult {
  checks: {
    idenfy_verification: {
      passed: boolean
      verifiable: boolean
      status: string | null
      provider: string | null
    }
    no_confirmed_chargebacks: {
      passed: boolean
      verifiable: boolean
      signals: string[]
    }
    mae_complete: {
      passed: boolean
      verifiable: boolean
      waived: boolean
    }
  }
  hold: { reason: PayoutHoldReason; detail: string } | null
}

const CHARGEBACK_SIGNALS = new Set([
  'chargeback_order',
  'processor_chargeback',
])

export function evaluatePayoutApprovalPrerequisites(
  input: PayoutApprovalPrerequisiteInput,
): PayoutApprovalPrerequisiteResult {
  const confirmedChargebackSignals = input.fraudDisposition.confirmedSignals
    .filter(signal => CHARGEBACK_SIGNALS.has(signal))
  const checks = {
    idenfy_verification: {
      passed: input.idenfyVerified,
      verifiable: input.identityLookupComplete,
      status: input.kycStatus ?? null,
      provider: input.kycProvider ?? null,
    },
    no_confirmed_chargebacks: {
      passed: confirmedChargebackSignals.length === 0,
      verifiable: input.chargebackLookupComplete,
      signals: confirmedChargebackSignals,
    },
    mae_complete: {
      passed: input.maeWaived || input.maeVerifiable,
      verifiable: input.maeWaived || input.maeVerifiable,
      waived: input.maeWaived,
    },
  }

  if (input.fraudDisposition.disposition === 'deny') {
    return { checks, hold: null }
  }

  if (!input.identityLookupComplete) {
    return {
      checks,
      hold: {
        reason: 'internal_error',
        detail: 'Could not load the payout owner to verify current iDenfy approval.',
      },
    }
  }

  if (!input.idenfyVerified) {
    return {
      checks,
      hold: {
        reason: 'qualification_unproven',
        detail:
          `Current iDenfy approval is required before payout `
          + `(kyc_status='${input.kycStatus ?? 'none'}', kyc_provider='${input.kycProvider ?? 'none'}').`,
      },
    }
  }

  if (!input.chargebackLookupComplete
      || input.fraudDisposition.disposition === 'data_unverifiable') {
    return {
      checks,
      hold: {
        reason: 'internal_error',
        detail: input.chargebackLookupComplete
          ? 'One or more required fraud/integrity checks could not be verified.'
          : 'Could not verify that the payout owner has no confirmed chargebacks.',
      },
    }
  }

  if (!input.maeWaived && !input.maeVerifiable) {
    return {
      checks,
      hold: {
        reason: 'qualification_unproven',
        detail: 'MAE could not be verified for every applicable logical position in this payout cycle.',
      },
    }
  }

  return { checks, hold: null }
}

export function approvalPrerequisiteHoldForVerdict(input: {
  hold: PayoutApprovalPrerequisiteResult['hold']
  fraudConfirmed: boolean
  outcomes: readonly PayoutRuleOutcome[]
}): PayoutApprovalPrerequisiteResult['hold'] {
  if (!input.hold || input.fraudConfirmed) return null
  const terminalRuleEvidence = input.outcomes.some(outcome => (
    outcome.verifiable !== false && outcome.passed === false
  ) || (
    outcome.verifiable === false
    && (outcome.kind ?? payoutRuleKind(outcome.id)) === 'positive'
  ))
  return terminalRuleEvidence ? null : input.hold
}
