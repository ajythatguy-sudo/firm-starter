export type PayoutFraudDispositionKind = 'none' | 'review' | 'deny' | 'data_unverifiable'

export type ConfirmedFraudSignal =
  | 'fraud_blocklist'
  | 'shared_payout_destination'
  | 'purchase_blocked'
  | 'chargeback_order'
  | 'processor_chargeback'

export type ReviewFraudSignal =
  | 'payment_name_mismatch'
  | 'multi_account_address'
  | 'copy_trade_similarity'
  | 'awareness_flag'
  | 'refunded_order'

export interface PayoutFraudDisposition {
  disposition: PayoutFraudDispositionKind

  reasonCode:
    | 'fraud_confirmed'
    | 'fraud_review_required'
    | 'fraud_data_unverifiable'
    | null
  confirmedSignals: ConfirmedFraudSignal[]
  reviewSignals: ReviewFraudSignal[]

  adminSummary: string | null

  customerMessage: string | null
}

export interface PayoutFraudDispositionInput {
  integritySignals?: Array<{ type?: string | null; hold?: boolean | null }>
  accountSignals?: string[]
  sharedPayoutDestination?: boolean
  copyTradeSimilarity?: boolean
  dataUnverifiable?: boolean

  unverifiableChecks?: string[]
}

const ACCOUNT_CONFIRMED = new Set<ConfirmedFraudSignal>([
  'purchase_blocked',
  'chargeback_order',
  'processor_chargeback',
])

const CONFIRMED_INTEGRITY = new Set([
  'fraud_blocklist',
  'multi_account_payment_method',
])

const REVIEW_INTEGRITY = new Set<ReviewFraudSignal>([
  'payment_name_mismatch',
  'multi_account_address',
])

export const CONFIRMED_FRAUD_CUSTOMER_MESSAGE =
  'Your payout request was denied after our compliance review identified activity that did not meet our account and payout integrity requirements. For security and privacy, we cannot provide detection details by email. If you believe this decision was made in error, contact Support to request a manual appeal.'

function unique<T extends string>(values: T[]): T[] {
  return Array.from(new Set(values))
}

export function classifyPayoutFraud(
  input: PayoutFraudDispositionInput,
): PayoutFraudDisposition {
  const confirmed: ConfirmedFraudSignal[] = []
  const review: ReviewFraudSignal[] = []

  for (const signal of input.integritySignals ?? []) {
    if (signal?.hold !== true) continue
    const type = String(signal.type ?? '')
    if (CONFIRMED_INTEGRITY.has(type)) {
      confirmed.push(type === 'multi_account_payment_method'
        ? 'shared_payout_destination'
        : 'fraud_blocklist')
    } else if (REVIEW_INTEGRITY.has(type as ReviewFraudSignal)) {
      review.push(type as ReviewFraudSignal)
    }
  }

  for (const raw of input.accountSignals ?? []) {
    const signal = String(raw)
    if (ACCOUNT_CONFIRMED.has(signal as ConfirmedFraudSignal)) {
      confirmed.push(signal as ConfirmedFraudSignal)
    } else if (signal === 'awareness_flag' || signal === 'refunded_order') {

      review.push(signal)
    }
  }
  if (input.sharedPayoutDestination) confirmed.push('shared_payout_destination')
  if (input.copyTradeSimilarity) review.push('copy_trade_similarity')

  const confirmedSignals = unique(confirmed)
  const reviewSignals = unique(review)

  if (confirmedSignals.length > 0) {
    return {
      disposition: 'deny',
      reasonCode: 'fraud_confirmed',
      confirmedSignals,
      reviewSignals,
      adminSummary: `Confirmed fraud/integrity signal(s): ${confirmedSignals.join(', ')}.`,
      customerMessage: CONFIRMED_FRAUD_CUSTOMER_MESSAGE,
    }
  }

  if (input.dataUnverifiable) {
    const named = unique((input.unverifiableChecks ?? []).map(v => String(v ?? '').trim()).filter(Boolean))
    return {
      disposition: 'data_unverifiable',
      reasonCode: 'fraud_data_unverifiable',
      confirmedSignals,
      reviewSignals,
      adminSummary: named.length > 0
        ? `Fraud/integrity check(s) could not be verified: ${named.join(', ')}.`
        : 'One or more fraud/integrity checks could not be verified.',
      customerMessage: null,
    }
  }

  if (reviewSignals.length > 0) {
    return {

      disposition: 'none',
      reasonCode: null,
      confirmedSignals,
      reviewSignals,
      adminSummary:
        `Non-conclusive fraud/integrity heuristic(s) recorded as audit context only: ${reviewSignals.join(', ')}.`,
      customerMessage: null,
    }
  }

  return {
    disposition: 'none',
    reasonCode: null,
    confirmedSignals,
    reviewSignals,
    adminSummary: null,
    customerMessage: null,
  }
}

export function isConfirmedFraudReasonCode(value: unknown): boolean {
  return String(value ?? '').trim().toLowerCase() === 'fraud_confirmed'
}
