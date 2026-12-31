export const WISE_EMAIL_MISMATCH_GATE = 'wise_email_mismatch'
export const WISE_OWNER_EMAIL_UNVERIFIED_GATE =
  'wise_owner_email_unverified'
export const WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE =
  'wise_email_ownership_unverifiable'
const WISE_PAYOUT_OWNER_EMAIL_LOCK_PREFIX =
  'wise-payout-owner-email:v1:'

export function wisePayoutOwnerEmailLockKey(userId: unknown): string {
  const normalizedUserId = String(userId ?? '').trim()
  if (!normalizedUserId) throw new Error('Wise payout owner lock requires a user id')
  return `${WISE_PAYOUT_OWNER_EMAIL_LOCK_PREFIX}${normalizedUserId}`
}

export function normalizePayoutEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return normalized || null
}

export function parsePayoutPaymentDetailsRecord(
  value: unknown,
): Record<string, unknown> | null {
  let parsed = value

  for (let depth = 0; depth < 3; depth++) {
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed)
      } catch {
        return null
      }

      if (typeof parsed === 'string') continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const record = parsed as Record<string, unknown>
    if (record.email != null) return record
    if (record.value != null) {
      parsed = record.value
      continue
    }
    if (record.raw != null) {
      parsed = record.raw
      continue
    }
    return record
  }
  return null
}

export type WisePayoutEmailOwnershipResult =
  | { applicable: false; ok: true }
  | {
      applicable: true
      ok: true
      destinationEmail: string
      ownerEmail: string
    }
  | {
      applicable: true
      ok: false
      reason:
        | 'wise_destination_email_unavailable'
        | 'wise_owner_email_unavailable'
        | 'wise_owner_email_unverified'
        | 'wise_email_mismatch'
      destinationEmail: string | null
      ownerEmail: string | null
    }

export function checkWisePayoutEmailOwnership(input: {
  paymentMethod: unknown
  paymentDetails: unknown
  ownerEmail: unknown
  ownerEmailVerified: unknown
}): WisePayoutEmailOwnershipResult {
  if (String(input.paymentMethod ?? '').trim().toLowerCase() !== 'wise') {
    return { applicable: false, ok: true }
  }

  const details = parsePayoutPaymentDetailsRecord(input.paymentDetails)
  const destinationEmail = normalizePayoutEmail(details?.email)
  const ownerEmail = normalizePayoutEmail(input.ownerEmail)

  if (!destinationEmail) {
    return {
      applicable: true,
      ok: false,
      reason: 'wise_destination_email_unavailable',
      destinationEmail: null,
      ownerEmail,
    }
  }
  if (!ownerEmail) {
    return {
      applicable: true,
      ok: false,
      reason: 'wise_owner_email_unavailable',
      destinationEmail,
      ownerEmail: null,
    }
  }
  if (destinationEmail !== ownerEmail) {
    return {
      applicable: true,
      ok: false,
      reason: 'wise_email_mismatch',
      destinationEmail,
      ownerEmail,
    }
  }

  if (input.ownerEmailVerified !== true) {
    return {
      applicable: true,
      ok: false,
      reason: 'wise_owner_email_unverified',
      destinationEmail,
      ownerEmail,
    }
  }

  return { applicable: true, ok: true, destinationEmail, ownerEmail }
}
