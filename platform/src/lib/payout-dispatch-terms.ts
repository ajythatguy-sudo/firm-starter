import crypto from 'crypto'
import { accountTraderSharePct } from './accountRules'
import {
  PAYOUT_CAP_BASIS_VERSION,
  resolveRequestBoundPayoutCapBasis,
  type ExactPayoutCapBasis,
} from './payout-cap-proof'
import {
  PAYOUT_TOS_VERSION,
  payoutTosSha256 as hashPayoutTosText,
  renderPayoutTosText,
  type PayoutTosFacts,
} from './payoutTos'
import { WISE_SUPPORTED_CURRENCIES } from './wise-supported-currencies'

export const PAYOUT_PAYMENT_TERMS_VERSION = 1 as const

export type PayoutPaymentMethod = 'ach' | 'wire' | 'wise'
export type PayoutPaymentRail = 'mercury' | 'wise'

export interface PayoutPaymentTerms {
  version: typeof PAYOUT_PAYMENT_TERMS_VERSION
  source: 'request_payment_terms_v1'
  payoutId: string
  accountId: string
  requestCreatedAt: string
  grossAmountCents: number
  paymentMethod: PayoutPaymentMethod
  paymentRail: PayoutPaymentRail
  destinationFingerprintSha256: string
  capBasis: {
    version: typeof PAYOUT_CAP_BASIS_VERSION
    source: ExactPayoutCapBasis['source']
    capturedAt: string
    accountSizeUsd: number
    accountStyle: ExactPayoutCapBasis['accountStyle']
    splitBasisAt: string
    legacyMigrationBonus: boolean
    generation: ExactPayoutCapBasis['generation']
    accountCapGrossCents: number
    globalCapGrossCents: number
    effectiveCapGrossCents: number
  }
  traderShareBps: number
  netAmountCents: number
  payoutTosVersion: string
  payoutTosSha256: string
  termsSha256: string
}

export type PayoutPaymentAmounts = Pick<
  PayoutPaymentTerms,
  'grossAmountCents' | 'netAmountCents' | 'traderShareBps'
>

export type PayoutPaymentTermsResolution =
  | { ok: true; terms: PayoutPaymentTerms }
  | { ok: false; reason: string }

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

function canonicalIso(value: unknown): string | null {
  const candidate = value instanceof Date
    ? Number.isFinite(value.getTime())
      ? value.toISOString()
      : ''
    : typeof value === 'string'
      ? value.trim()
      : ''
  if (!candidate) return null
  const milliseconds = Date.parse(candidate)
  return Number.isFinite(milliseconds)
    ? new Date(milliseconds).toISOString()
    : null
}

function exactInteger(value: unknown): number | null {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    ? value
    : null
}

const CENT_EPSILON = 1e-6

function centsFromUsdExact(value: number): number | null {
  const scaled = value * 100
  const cents = Math.round(scaled)
  if (!Number.isSafeInteger(cents)) return null
  return Math.abs(scaled - cents) <= CENT_EPSILON ? cents : null
}

function exactPositiveCentsFromUsd(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return centsFromUsdExact(value)
}

function centsFromUsd(value: number): number | null {
  return Number.isFinite(value) ? centsFromUsdExact(value) : null
}

function signedNetEstimateMatches(
  signed: unknown,
  grossAmountCents: number,
  traderShareBps: number,
  netAmountCents: number,
): boolean {
  if (typeof signed !== 'number' || !Number.isFinite(signed)) return false
  if (signed === netAmountCents / 100) return true
  const legacyWholeDollars = Math.round(
    (grossAmountCents / 100) * (traderShareBps / 10_000),
  )
  return signed === legacyWholeDollars
}

export function payoutTraderNetUsd(
  grossAmountUsd: unknown,
  traderSharePct: unknown,
): number | null {
  const grossCents = exactPositiveCentsFromUsd(grossAmountUsd)
  if (grossCents == null) return null
  if (typeof traderSharePct !== 'number' || !Number.isFinite(traderSharePct)) {
    return null
  }
  const bps = Math.round(traderSharePct * 10_000)
  if (!Number.isSafeInteger(bps) || bps <= 0 || bps > 10_000) return null
  const numerator = grossCents * bps
  if (!Number.isSafeInteger(numerator)) return null
  const netCents = Math.floor(numerator / 10_000)
  return netCents > 0 ? netCents / 100 : null
}

function normalizeJson(value: unknown): JsonValue {
  if (
    value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
  ) return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite JSON number')
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) return value.map(normalizeJson)
  if (isRecord(value)) {
    const result: Record<string, JsonValue> = {}
    for (const key of Object.keys(value).sort()) {
      const item = value[key]
      if (item === undefined) continue
      result[key] = normalizeJson(item)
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

function parsePaymentDetails(value: unknown): Record<string, unknown> | null {
  let parsed: unknown = value
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return null
    }
  }
  return isRecord(parsed) ? parsed : null
}

function nonEmptyString(
  value: unknown,
  maxLength = 500,
): value is string {
  return typeof value === 'string'
    && value.trim().length > 0
    && value.length <= maxLength
}

function validateAddress(value: unknown): boolean {
  if (!isRecord(value)) return false
  return nonEmptyString(value.address1)
    && nonEmptyString(value.city)
    && nonEmptyString(value.state)
    && nonEmptyString(value.postalCode)
}

export function payoutDestinationFingerprint(input: {
  paymentMethod: unknown
  paymentDetails: unknown
}): { ok: true; paymentMethod: PayoutPaymentMethod; paymentRail: PayoutPaymentRail; sha256: string }
  | { ok: false; reason: string } {
  const paymentMethod = String(input.paymentMethod ?? '')
    .trim()
    .toLowerCase()
  if (
    paymentMethod !== 'ach'
    && paymentMethod !== 'wire'
    && paymentMethod !== 'wise'
  ) {
    return { ok: false, reason: 'payment method is unsupported' }
  }

  const details = parsePaymentDetails(input.paymentDetails)
  if (!details) {
    return { ok: false, reason: 'payment details are missing or malformed' }
  }
  if (String(details.type ?? '').trim().toLowerCase() !== paymentMethod) {
    return { ok: false, reason: 'payment details type does not match the payment method' }
  }

  if (paymentMethod === 'ach' || paymentMethod === 'wire') {
    if (
      !nonEmptyString(details.accountHolderName, 140)
      || typeof details.routingNumber !== 'string'
      || !/^\d{9}$/.test(details.routingNumber)
      || !nonEmptyString(details.accountNumber, 100)
      || !validateAddress(details.address)
    ) {
      return { ok: false, reason: `${paymentMethod} destination is incomplete or malformed` }
    }
    if (
      paymentMethod === 'ach'
      && !new Set([
        'personalChecking',
        'personalSavings',
        'businessChecking',
        'businessSavings',
      ]).has(String(details.accountType ?? ''))
    ) {
      return { ok: false, reason: 'ACH account type is unsupported' }
    }
  } else if (
    !nonEmptyString(details.accountHolderName, 140)
    || !nonEmptyString(details.email, 254)
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(details.email))
    || !nonEmptyString(details.country, 80)
    || typeof details.currency !== 'string'
    || !WISE_SUPPORTED_CURRENCIES.has(details.currency)
    || details.emailConfirmed !== true
  ) {
    return { ok: false, reason: 'Wise destination is incomplete or malformed' }
  }

  return {
    ok: true,
    paymentMethod,
    paymentRail: paymentMethod === 'wise' ? 'wise' : 'mercury',
    sha256: payoutJsonSha256(details),
  }
}

function termsPayload(
  terms: Omit<PayoutPaymentTerms, 'termsSha256'>,
): Omit<PayoutPaymentTerms, 'termsSha256'> {
  return terms
}

export function buildPayoutPaymentTerms(input: {
  payoutId: unknown
  accountId: unknown
  requestCreatedAt: unknown
  grossAmountUsd: unknown
  paymentMethod: unknown
  paymentDetails: unknown
  tradeDataSnapshot: unknown
  payoutTosVersion: unknown
  payoutTosSha256: unknown
  payoutTosSnapshot: unknown
}): PayoutPaymentTermsResolution {
  const payoutId = String(input.payoutId ?? '').trim()
  const accountId = String(input.accountId ?? '').trim()
  const requestCreatedAt = canonicalIso(input.requestCreatedAt)
  const grossAmountCents = exactPositiveCentsFromUsd(input.grossAmountUsd)
  if (!payoutId || !accountId || !requestCreatedAt || grossAmountCents == null) {
    return { ok: false, reason: 'payout/request/amount binding is malformed' }
  }

  const destination = payoutDestinationFingerprint({
    paymentMethod: input.paymentMethod,
    paymentDetails: input.paymentDetails,
  })
  if (!destination.ok) return destination

  const snapshot = isRecord(input.tradeDataSnapshot)
    ? input.tradeDataSnapshot
    : null
  const cap = resolveRequestBoundPayoutCapBasis({
    snapshot,
    expectedAccountId: accountId,
    expectedRequestAmountUsd: grossAmountCents / 100,
    expectedRequestCreatedAt: requestCreatedAt,
  })
  if (!cap.exact) {
    return { ok: false, reason: `payout cap basis is not exact: ${cap.reason}` }
  }
  if (grossAmountCents > cap.basis.effectiveCapGrossUsd * 100) {
    return { ok: false, reason: 'gross amount exceeds the immutable payout cap' }
  }

  const traderShareBps = Math.round(
    accountTraderSharePct(cap.basis.splitBasisAt) * 10_000,
  )
  if (
    !Number.isSafeInteger(traderShareBps)
    || traderShareBps <= 0
    || traderShareBps > 10_000
  ) {
    return { ok: false, reason: 'trader split basis is invalid' }
  }

  const netNumerator = grossAmountCents * traderShareBps
  if (!Number.isSafeInteger(netNumerator)) {
    return { ok: false, reason: 'trader net amount is not exactly representable in cents' }
  }
  const netAmountCents = Math.floor(netNumerator / 10_000)
  if (netAmountCents <= 0) {
    return { ok: false, reason: 'trader net amount rounds to zero' }
  }

  const payoutTosVersion = String(input.payoutTosVersion ?? '').trim()
  const payoutTosSha256 = String(input.payoutTosSha256 ?? '')
    .trim()
    .toLowerCase()
  if (!payoutTosVersion || !/^[a-f0-9]{64}$/.test(payoutTosSha256)) {
    return { ok: false, reason: 'signed payout terms version/hash is missing or malformed' }
  }
  const tosSnapshot = isRecord(input.payoutTosSnapshot)
    ? input.payoutTosSnapshot
    : null
  const tosFacts = tosSnapshot && isRecord(tosSnapshot.facts)
    ? tosSnapshot.facts
    : null
  const expectedMethodLabel: Record<PayoutPaymentMethod, string> = {
    ach: 'Bank transfer (ACH)',
    wire: 'Domestic wire',
    wise: 'Wise (international)',
  }
  if (
    payoutTosVersion !== PAYOUT_TOS_VERSION
    || tosSnapshot?.version !== payoutTosVersion
    || !tosFacts
    || tosFacts.grossAmount !== grossAmountCents / 100
    || tosFacts.traderSharePct !== traderShareBps / 10_000
    || !signedNetEstimateMatches(tosFacts.netEstimate, grossAmountCents, traderShareBps, netAmountCents)
    || tosFacts.methodLabel !== expectedMethodLabel[destination.paymentMethod]
    || tosFacts.sizeLabel
      !== `$${cap.basis.accountSize.toLocaleString('en-US')}`
    || tosFacts.accountRef
      !== `${cap.basis.accountStyle} ${Math.round(cap.basis.accountSize / 1000)}K`
    || typeof tosFacts.processingMaxDays !== 'number'
    || !Number.isFinite(tosFacts.processingMaxDays)
    || tosFacts.processingMaxDays <= 0
  ) {
    return {
      ok: false,
      reason: 'signed payout terms facts do not match the immutable payment contract',
    }
  }
  let renderedTosHash: string
  try {
    renderedTosHash = hashPayoutTosText(
      renderPayoutTosText(tosFacts as unknown as PayoutTosFacts),
    )
  } catch {
    return { ok: false, reason: 'signed payout terms facts are malformed' }
  }
  if (renderedTosHash !== payoutTosSha256) {
    return {
      ok: false,
      reason: 'signed payout terms hash does not match its frozen facts',
    }
  }

  const accountCapGrossCents = centsFromUsd(cap.basis.accountCapGrossUsd)
  const globalCapGrossCents = centsFromUsd(cap.basis.globalCapGrossUsd)
  const effectiveCapGrossCents = centsFromUsd(cap.basis.effectiveCapGrossUsd)
  if (
    accountCapGrossCents == null
    || globalCapGrossCents == null
    || effectiveCapGrossCents == null
  ) {
    return { ok: false, reason: 'payout cap is not exactly representable in cents' }
  }

  const payload: Omit<PayoutPaymentTerms, 'termsSha256'> = {
    version: PAYOUT_PAYMENT_TERMS_VERSION,
    source: 'request_payment_terms_v1',
    payoutId,
    accountId,
    requestCreatedAt,
    grossAmountCents,
    paymentMethod: destination.paymentMethod,
    paymentRail: destination.paymentRail,
    destinationFingerprintSha256: destination.sha256,
    capBasis: {
      version: PAYOUT_CAP_BASIS_VERSION,
      source: cap.basis.source,
      capturedAt: cap.basis.capturedAt,
      accountSizeUsd: cap.basis.accountSize,
      accountStyle: cap.basis.accountStyle,
      splitBasisAt: cap.basis.splitBasisAt,
      legacyMigrationBonus: cap.basis.legacyMigrationBonus,
      generation: cap.basis.generation,
      accountCapGrossCents,
      globalCapGrossCents,
      effectiveCapGrossCents,
    },
    traderShareBps,
    netAmountCents,
    payoutTosVersion,
    payoutTosSha256,
  }
  return {
    ok: true,
    terms: {
      ...payload,
      termsSha256: payoutJsonSha256(termsPayload(payload)),
    },
  }
}

export function validatePayoutPaymentTermsShape(
  value: unknown,
): PayoutPaymentTermsResolution {
  if (!isRecord(value)) {
    return { ok: false, reason: 'immutable payment terms are missing' }
  }
  const capBasis = isRecord(value.capBasis) ? value.capBasis : null
  if (
    value.version !== PAYOUT_PAYMENT_TERMS_VERSION
    || value.source !== 'request_payment_terms_v1'
    || !nonEmptyString(value.payoutId, 255)
    || !nonEmptyString(value.accountId, 255)
    || !canonicalIso(value.requestCreatedAt)
    || exactInteger(value.grossAmountCents) == null
    || Number(value.grossAmountCents) <= 0
    || !['ach', 'wire', 'wise'].includes(String(value.paymentMethod))
    || !['mercury', 'wise'].includes(String(value.paymentRail))
    || (
      (value.paymentMethod === 'wise' ? 'wise' : 'mercury')
      !== value.paymentRail
    )
    || typeof value.destinationFingerprintSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.destinationFingerprintSha256)
    || !capBasis
    || capBasis.version !== PAYOUT_CAP_BASIS_VERSION
    || !['request_cap_basis_v1', 'legacy_frozen_rule_context'].includes(
      String(capBasis.source),
    )
    || !canonicalIso(capBasis.capturedAt)
    || exactInteger(capBasis.accountSizeUsd) == null
    || !['track', 'street'].includes(String(capBasis.accountStyle))
    || !canonicalIso(capBasis.splitBasisAt)
    || typeof capBasis.legacyMigrationBonus !== 'boolean'
    || ![1, 2, 3].includes(Number(capBasis.generation))
    || exactInteger(capBasis.accountCapGrossCents) == null
    || exactInteger(capBasis.globalCapGrossCents) == null
    || exactInteger(capBasis.effectiveCapGrossCents) == null
    || Number(capBasis.effectiveCapGrossCents) <= 0
    || Number(value.grossAmountCents) > Number(capBasis.effectiveCapGrossCents)
    || exactInteger(value.traderShareBps) == null
    || Number(value.traderShareBps) <= 0
    || Number(value.traderShareBps) > 10_000
    || exactInteger(value.netAmountCents) == null
    || Number(value.netAmountCents) <= 0
    || Number(value.grossAmountCents) * Number(value.traderShareBps)
      !== Number(value.netAmountCents) * 10_000
    || !nonEmptyString(value.payoutTosVersion, 64)
    || typeof value.payoutTosSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.payoutTosSha256)
    || typeof value.termsSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.termsSha256)
  ) {
    return { ok: false, reason: 'immutable payment terms are malformed' }
  }

  const { termsSha256, ...payload } = value
  if (payoutJsonSha256(payload) !== termsSha256) {
    return { ok: false, reason: 'immutable payment terms hash does not match' }
  }
  return {
    ok: true,
    terms: value as unknown as PayoutPaymentTerms,
  }
}

export function validatePayoutPaymentTermsBinding(input: {
  value: unknown
  payoutId: unknown
  accountId: unknown
  requestCreatedAt: unknown
  grossAmountUsd: unknown
  paymentMethod: unknown
  paymentDetails: unknown
  tradeDataSnapshot: unknown
  payoutTosVersion: unknown
  payoutTosSha256: unknown
  payoutTosSnapshot: unknown
}): PayoutPaymentTermsResolution {
  const shaped = validatePayoutPaymentTermsShape(input.value)
  if (!shaped.ok) return shaped
  const rebuilt = buildPayoutPaymentTerms(input)
  if (!rebuilt.ok) return rebuilt
  if (
    canonicalPayoutJson(shaped.terms)
    !== canonicalPayoutJson(rebuilt.terms)
  ) {
    return { ok: false, reason: 'immutable payment terms do not match the payout row' }
  }
  return shaped
}
