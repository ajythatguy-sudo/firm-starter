export type PayoutApprovalMode =
  | 'external_manual'
  | 'automatic_release'
  | 'legacy'

export type ExternalPayoutPaymentRail = 'mercury' | 'wise'

export type ExternalPayoutPaymentProviderStatus =
  | 'completed'
  | 'paid'
  | 'sent'
  | 'outgoing_payment_sent'

export type ExternalPayoutPaymentEvidenceSource =
  | 'mercury_dashboard'
  | 'wise_dashboard'

export interface ExternalPayoutPaymentReceiptInput {
  paymentRail: ExternalPayoutPaymentRail
  providerReference: string
  providerStatus: ExternalPayoutPaymentProviderStatus
  amountCents: number
  currency: 'USD'
  sentAt: string
  operatorAttestation: true
  evidenceSource: ExternalPayoutPaymentEvidenceSource
}

export type ValidatedExternalPayoutPaymentReceipt =
  ExternalPayoutPaymentReceiptInput

export type ExternalPayoutPaymentReceiptValidation =
  | { ok: true; receipt: ValidatedExternalPayoutPaymentReceipt }
  | { ok: false; reason: string }

const MERCURY_TERMINAL_PAID_STATUSES = new Set([
  'completed',
  'paid',
  'sent',
])

const WISE_TERMINAL_PAID_STATUSES = new Set([
  'outgoing_payment_sent',
])

const PROVIDER_REFERENCE_PATTERN = /^[\x21-\x7e]{6,200}$/

export function normalizePayoutApprovalMode(value: unknown): PayoutApprovalMode {
  if (value === 'external_manual' || value === 'automatic_release') return value
  return 'legacy'
}

export function validateExternalPayoutPaymentReceipt(input: {
  value: unknown
  expectedRail: ExternalPayoutPaymentRail
  expectedAmountCents: number
  payoutRequestedAt: string

  paymentAuthorityAt?: string | null
  nowMs?: number
}): ExternalPayoutPaymentReceiptValidation {
  if (!input.value || typeof input.value !== 'object' || Array.isArray(input.value)) {
    return { ok: false, reason: 'payment receipt is required' }
  }

  const value = input.value as Record<string, unknown>
  const paymentRail = String(value.paymentRail ?? '').trim().toLowerCase()
  if (paymentRail !== input.expectedRail) {
    return {
      ok: false,
      reason: `payment rail must be ${input.expectedRail}`,
    }
  }

  if (value.operatorAttestation !== true) {
    return {
      ok: false,
      reason: 'operator must affirm that the terminal transfer was verified in the provider dashboard',
    }
  }
  const evidenceSource = String(value.evidenceSource ?? '').trim().toLowerCase()
  const expectedEvidenceSource = paymentRail === 'wise'
    ? 'wise_dashboard'
    : 'mercury_dashboard'
  if (evidenceSource !== expectedEvidenceSource) {
    return {
      ok: false,
      reason: `evidence source must be ${expectedEvidenceSource}`,
    }
  }

  const providerReference = String(value.providerReference ?? '').trim()
  if (
    !PROVIDER_REFERENCE_PATTERN.test(providerReference)
    || /[\s]/.test(providerReference)
  ) {
    return {
      ok: false,
      reason: 'provider reference must be 6-200 visible non-whitespace characters',
    }
  }

  const providerStatus = String(value.providerStatus ?? '').trim().toLowerCase()
  const terminalStatuses = paymentRail === 'wise'
    ? WISE_TERMINAL_PAID_STATUSES
    : MERCURY_TERMINAL_PAID_STATUSES
  if (!terminalStatuses.has(providerStatus)) {
    return {
      ok: false,
      reason: `${providerStatus || 'missing status'} is not a terminal ${paymentRail} paid status`,
    }
  }

  const amountCents = value.amountCents
  if (
    !Number.isSafeInteger(amountCents)
    || amountCents !== input.expectedAmountCents
    || amountCents <= 0
  ) {
    return {
      ok: false,
      reason: `receipt amount must exactly equal ${input.expectedAmountCents} cents`,
    }
  }

  if (value.currency !== 'USD') {
    return { ok: false, reason: 'receipt currency must be USD' }
  }

  const sentAtMs = Date.parse(String(value.sentAt ?? ''))
  const requestedAtMs = Date.parse(input.payoutRequestedAt)
  const authorityAtMs = input.paymentAuthorityAt == null
    ? requestedAtMs
    : Date.parse(input.paymentAuthorityAt)
  const nowMs = input.nowMs ?? Date.now()
  if (
    !Number.isFinite(sentAtMs)
    || !Number.isFinite(requestedAtMs)
    || !Number.isFinite(authorityAtMs)
  ) {
    return { ok: false, reason: 'receipt sentAt is malformed' }
  }
  if (sentAtMs < Math.max(requestedAtMs, authorityAtMs)) {
    return { ok: false, reason: 'receipt predates the applicable payment authority' }
  }
  if (sentAtMs > nowMs + 5 * 60_000) {
    return { ok: false, reason: 'receipt sentAt is in the future' }
  }

  return {
    ok: true,
    receipt: {
      paymentRail,
      providerReference,
      providerStatus: providerStatus as ExternalPayoutPaymentProviderStatus,
      amountCents,
      currency: 'USD',
      sentAt: new Date(sentAtMs).toISOString(),
      operatorAttestation: true,
      evidenceSource: expectedEvidenceSource,
    },
  }
}
