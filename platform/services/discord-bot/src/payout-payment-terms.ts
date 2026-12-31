import crypto from 'crypto'

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeJson(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite JSON number')
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) return value.map(normalizeJson)
  if (isRecord(value)) {
    const result: Record<string, JsonValue> = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue
      result[key] = normalizeJson(value[key])
    }
    return result
  }
  throw new Error('unsupported JSON value')
}

export function canonicalPayoutJson(value: unknown): string {
  return JSON.stringify(normalizeJson(value))
}

export function payoutJsonSha256(value: unknown): string {
  return crypto
    .createHash('sha256')
    .update(canonicalPayoutJson(value), 'utf8')
    .digest('hex')
}

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  let parsed = value
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return null
    }
  }
  return isRecord(parsed) ? parsed : null
}

export function payoutDestinationFingerprintSha256(
  paymentDetails: unknown,
): string | null {
  const details = parseJsonObject(paymentDetails)
  return details ? payoutJsonSha256(details) : null
}

const SHA256 = /^[a-f0-9]{64}$/

export interface ImmutableDispatchCommandTerms {
  payoutRequestId: string
  grossAmountCents: number
  netAmountCents: number
  traderShareBps: number
  paymentMethod: string
  destinationFingerprintSha256: string
  approvalEvidenceSha256: string
  paymentTermsSha256: string
  snapshotPaymentTerms: unknown
  evidencePaymentTerms: unknown
  approvalEvidence: unknown
  paymentDetails: unknown
}

function validatedPaymentTerms(
  value: unknown,
  expectedSha256: string,
): Record<string, unknown> | null {
  if (!isRecord(value) || value.termsSha256 !== expectedSha256) return null
  const { termsSha256: _termsSha256, ...payload } = value
  return payoutJsonSha256(payload) === expectedSha256 ? value : null
}

export function validateImmutableDispatchCommand(input: {
  rail: 'mercury' | 'wise'
  terms: ImmutableDispatchCommandTerms
  maxGrossCents: number
  maxNetCents: number
}): { ok: true } | { ok: false; reason: string } {
  const { terms } = input
  if (
    !Number.isSafeInteger(terms.grossAmountCents)
    || !Number.isSafeInteger(terms.netAmountCents)
    || !Number.isSafeInteger(terms.traderShareBps)
    || terms.grossAmountCents <= 0
    || terms.netAmountCents <= 0
    || terms.traderShareBps <= 0
    || terms.traderShareBps > 10_000
    || terms.grossAmountCents > input.maxGrossCents
    || terms.netAmountCents > input.maxNetCents
    || terms.grossAmountCents * terms.traderShareBps
      !== terms.netAmountCents * 10_000
  ) {
    return { ok: false, reason: 'immutable command amount/share terms are invalid' }
  }

  const expectedRail =
    terms.paymentMethod === 'wise'
      ? 'wise'
      : (terms.paymentMethod === 'ach' || terms.paymentMethod === 'wire')
        ? 'mercury'
        : null
  if (expectedRail !== input.rail) {
    return { ok: false, reason: 'immutable command payment method/rail mismatch' }
  }
  if (
    !SHA256.test(terms.destinationFingerprintSha256)
    || !SHA256.test(terms.approvalEvidenceSha256)
    || !SHA256.test(terms.paymentTermsSha256)
  ) {
    return { ok: false, reason: 'immutable command hashes are malformed' }
  }

  const destinationSha256 =
    payoutDestinationFingerprintSha256(terms.paymentDetails)
  if (destinationSha256 !== terms.destinationFingerprintSha256) {
    return { ok: false, reason: 'raw payment destination fingerprint mismatch' }
  }
  if (payoutJsonSha256(terms.approvalEvidence) !== terms.approvalEvidenceSha256) {
    return { ok: false, reason: 'approval evidence hash mismatch' }
  }

  const snapshot = validatedPaymentTerms(
    terms.snapshotPaymentTerms,
    terms.paymentTermsSha256,
  )
  const evidence = validatedPaymentTerms(
    terms.evidencePaymentTerms,
    terms.paymentTermsSha256,
  )
  if (!snapshot || !evidence) {
    return { ok: false, reason: 'approval payment terms hash mismatch' }
  }
  if (canonicalPayoutJson(snapshot) !== canonicalPayoutJson(evidence)) {
    return { ok: false, reason: 'request and approval payment terms differ' }
  }
  if (snapshot.payoutId !== terms.payoutRequestId) {
    return { ok: false, reason: 'immutable payment terms payout binding mismatch' }
  }

  const boundFields = [
    ['grossAmountCents', terms.grossAmountCents],
    ['netAmountCents', terms.netAmountCents],
    ['traderShareBps', terms.traderShareBps],
    ['paymentMethod', terms.paymentMethod],
    ['destinationFingerprintSha256', terms.destinationFingerprintSha256],
  ] as const
  for (const [field, expected] of boundFields) {
    if (snapshot[field] !== expected) {
      return { ok: false, reason: `immutable command ${field} binding mismatch` }
    }
  }
  const snapshotRail = snapshot.paymentRail
  if (snapshotRail !== input.rail) {
    return { ok: false, reason: 'immutable payment terms rail mismatch' }
  }
  const capBasis = isRecord(snapshot.capBasis) ? snapshot.capBasis : null
  if (
    !capBasis
    || typeof capBasis.effectiveCapGrossCents !== 'number'
    || !Number.isSafeInteger(capBasis.effectiveCapGrossCents)
    || Number(capBasis.effectiveCapGrossCents) <= 0
    || terms.grossAmountCents > Number(capBasis.effectiveCapGrossCents)
  ) {
    return { ok: false, reason: 'immutable payment terms cap binding mismatch' }
  }
  return { ok: true }
}
