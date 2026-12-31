export const WISE_PAID_RECONCILIATION_CLASSIFICATIONS = [
  'provider_confirmed_sent',
  'provider_terminal_not_sent',
  'provider_state_unresolved',
  'pre_transfer_failed',
  'no_provider_evidence',
  'inconsistent_local_evidence',
] as const

export type WisePaidReconciliationClassification =
  typeof WISE_PAID_RECONCILIATION_CLASSIFICATIONS[number]

export interface WisePaidRailEvidence {
  wiseTransferId?: string | null
  wiseExecutionAttemptId?: string | null
  wiseSendStatus?: string | null
}

export interface WisePaidReconciliationResult {
  classification: WisePaidReconciliationClassification
  providerConfirmed: boolean
  requiresReconciliation: boolean
  normalizedStatus: string | null
  reason: string
}

const WISE_TERMINAL_NOT_SENT = new Set([
  'cancelled',
  'funds_refunded',
  'charged_back',
])

const WISE_LOCAL_PRE_TRANSFER_STATES = new Set([
  'proposing',
  'proposing_v2',
  'executing',
])

function present(value: unknown): boolean {
  return typeof value === 'string'
    ? value.trim().length > 0
    : value != null
}

function normalizedStatus(value: unknown): string | null {
  const status = String(value ?? '').trim().toLowerCase()
  return status || null
}

function result(
  classification: WisePaidReconciliationClassification,
  status: string | null,
  reason: string,
): WisePaidReconciliationResult {
  const providerConfirmed = classification === 'provider_confirmed_sent'
  return {
    classification,
    providerConfirmed,
    requiresReconciliation: !providerConfirmed,
    normalizedStatus: status,
    reason,
  }
}

export function classifyWisePaidRailEvidence(
  evidence: WisePaidRailEvidence,
): WisePaidReconciliationResult {
  const transferIdPresent = present(evidence.wiseTransferId)
  const attemptIdPresent = present(evidence.wiseExecutionAttemptId)
  const status = normalizedStatus(evidence.wiseSendStatus)

  if (transferIdPresent) {
    if (status === 'outgoing_payment_sent') {
      return result(
        'provider_confirmed_sent',
        status,
        'Wise reports outgoing_payment_sent for the recorded transfer id.',
      )
    }
    if (status && WISE_TERMINAL_NOT_SENT.has(status)) {
      return result(
        'provider_terminal_not_sent',
        status,
        `Wise reports terminal non-payment status ${status} for the recorded transfer id.`,
      )
    }
    return result(
      'provider_state_unresolved',
      status,
      status === 'failed'
        ? 'A transfer id exists with a local failed marker; provider outcome must be re-verified.'
        : `A transfer id exists but Wise success is not confirmed (status ${status ?? 'missing'}).`,
    )
  }

  if (status === 'failed' && attemptIdPresent) {
    return result(
      'pre_transfer_failed',
      status,
      'The recorded execution attempt failed before any Wise transfer id was stored.',
    )
  }

  if (!status && !attemptIdPresent) {
    return result(
      'no_provider_evidence',
      status,
      'No Wise transfer id, execution attempt, or provider status is recorded.',
    )
  }

  if (
    (!status && attemptIdPresent)
    || (status != null && WISE_LOCAL_PRE_TRANSFER_STATES.has(status))
  ) {
    return result(
      'provider_state_unresolved',
      status,
      `A Wise execution was started but no provider transfer id is recorded (status ${status ?? 'missing'}).`,
    )
  }

  return result(
    'inconsistent_local_evidence',
    status,
    `Wise status ${status ?? 'missing'} cannot be tied to a recorded transfer id.`,
  )
}

export function normalizePayoutEmail(value: unknown): string | null {
  const email = String(value ?? '').trim().toLowerCase()
  return email || null
}

export function parseWiseRecipientEmail(value: unknown): string | null {
  let details: unknown = value

  for (let depth = 0; depth < 3; depth++) {
    if (typeof details === 'string') {
      try {
        details = JSON.parse(details)
      } catch {
        return null
      }
      if (typeof details === 'string') continue
    }

    if (!details || typeof details !== 'object' || Array.isArray(details)) {
      return null
    }

    const record = details as Record<string, unknown>
    const email = normalizePayoutEmail(
      record.email ?? record.wiseEmail ?? record.wise_email,
    )
    if (email) return email

    if (record.value != null) {
      details = record.value
      continue
    }
    if (record.raw != null) {
      details = record.raw
      continue
    }
    return null
  }

  return null
}
