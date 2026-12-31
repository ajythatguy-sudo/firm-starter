import {
  ACCOUNT_SIZES,
  GEN2_FLAT_CAP_USD,
  LEGACY_MIGRATION_BONUS_ORDER_REF,
  PAYOUT_RULES,
  accountMaxPayoutGross,
  classifyGeneration,
  type AccountSize,
  type AccountStyle,
  type Generation,
} from './accountRules'

export const PAYOUT_CAP_BASIS_VERSION = 1 as const
export const PAYOUT_CAP_BASIS_COVERAGE_TOKEN =
  'payout_cap_basis_unverifiable' as const

export type PayoutCapBasisSource =
  | 'request_cap_basis_v1'
  | 'legacy_frozen_rule_context'
  | 'signed_agreement_invariant_cap'

export type PayoutCapBasisFailureReason =
  | 'basis_missing'
  | 'basis_malformed'
  | 'basis_version_unsupported'
  | 'basis_source_unsupported'
  | 'account_binding_mismatch'
  | 'request_amount_mismatch'
  | 'request_timestamp_invalid'
  | 'basis_timestamp_invalid'
  | 'basis_timestamp_after_request'
  | 'account_size_unsupported'
  | 'account_style_unsupported'
  | 'split_basis_missing'
  | 'split_basis_invalid'
  | 'legacy_generation_marker_unverifiable'
  | 'generation_mismatch'
  | 'account_cap_mismatch'
  | 'global_cap_mismatch'
  | 'effective_cap_mismatch'
  | 'signed_agreement_missing'
  | 'signed_agreement_after_request'
  | 'signed_agreement_signature_unverified'
  | 'cap_not_invariant_without_generation'

export interface PayoutCapBasisProof {
  version: typeof PAYOUT_CAP_BASIS_VERSION
  source: 'request_cap_basis_v1'
  capturedAt: string
  accountId: string
  requestAmountUsd: number
  accountSize: AccountSize
  accountStyle: AccountStyle
  splitBasisAt: string
  legacyMigrationBonus: boolean
  generation: Generation
  accountCapGrossUsd: number
  globalCapGrossUsd: number
  effectiveCapGrossUsd: number
}

export interface ExactPayoutCapBasis {
  source: PayoutCapBasisSource
  capturedAt: string
  accountId: string
  requestAmountUsd: number
  accountSize: AccountSize
  accountStyle: AccountStyle
  splitBasisAt: string
  legacyMigrationBonus: boolean
  generation: Generation
  accountCapGrossUsd: number
  globalCapGrossUsd: number
  effectiveCapGrossUsd: number
}

export type PayoutCapBasisResolution =
  | { exact: true; basis: ExactPayoutCapBasis }
  | { exact: false; reason: PayoutCapBasisFailureReason }

export interface PayoutCapCheck {

  passed: boolean
  verifiable: boolean
  basis_exact: boolean
  value: number | null
  request_amount_exact: boolean
  basis_version: number | null
  basis_source: PayoutCapBasisSource | null
  basis_failure_reason: PayoutCapBasisFailureReason | null
  account_size_usd: AccountSize | null
  account_size_supported: boolean
  account_style: AccountStyle | null
  split_basis_at: string | null
  split_basis_exact: boolean
  legacy_migration_bonus: boolean | null
  generation: Generation | null
  generation_inputs_exact: boolean
  account_cap_gross_usd: number | null
  global_cap_gross_usd: number
  effective_cap_usd: number | null
}

const ACCOUNT_SIZE_SET = new Set<number>(ACCOUNT_SIZES)
const ACCOUNT_STYLE_SET = new Set<AccountStyle>(['track', 'street'])
const GENERATION_SET = new Set<Generation>([1, 2, 3])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

function canonicalIso(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds)
    ? new Date(milliseconds).toISOString()
    : null
}

function exactFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value
}

function exactAccountSize(value: unknown): AccountSize | null {
  const size = exactFiniteNumber(value)
  return size != null && ACCOUNT_SIZE_SET.has(size)
    ? size as AccountSize
    : null
}

function exactAccountStyle(value: unknown): AccountStyle | null {
  return typeof value === 'string' && ACCOUNT_STYLE_SET.has(value as AccountStyle)
    ? value as AccountStyle
    : null
}

function exactGeneration(value: unknown): Generation | null {
  const generation = exactFiniteNumber(value)
  return generation != null && GENERATION_SET.has(generation as Generation)
    ? generation as Generation
    : null
}

function derivedCapTuple(input: {
  accountSize: AccountSize
  accountStyle: AccountStyle
  splitBasisAt: string
  legacyMigrationBonus: boolean
}): {
  generation: Generation
  accountCapGrossUsd: number
  globalCapGrossUsd: number
  effectiveCapGrossUsd: number
} {
  const generation = classifyGeneration({
    accountStyle: input.accountStyle,
    splitBasisAt: input.splitBasisAt,
    legacyMigrationBonus: input.legacyMigrationBonus,
  })
  const accountCapGrossUsd = accountMaxPayoutGross(
    input.accountSize,
    input.splitBasisAt,
    generation,
  )
  const globalCapGrossUsd = PAYOUT_RULES.MAX_PAYOUT
  return {
    generation,
    accountCapGrossUsd,
    globalCapGrossUsd,
    effectiveCapGrossUsd: Math.min(accountCapGrossUsd, globalCapGrossUsd),
  }
}

export function buildRequestPayoutCapBasis(input: {
  capturedAt: string
  accountId: string
  requestAmountUsd: number
  accountSize: unknown
  accountStyle: unknown
  splitBasisAt: unknown
  legacyMigrationBonus: unknown
}): PayoutCapBasisResolution {
  const capturedAt = canonicalIso(input.capturedAt)
  if (!capturedAt) return { exact: false, reason: 'basis_timestamp_invalid' }

  const accountId = String(input.accountId ?? '').trim()
  if (!accountId) return { exact: false, reason: 'account_binding_mismatch' }

  const requestAmountUsd = exactFiniteNumber(input.requestAmountUsd)
  if (requestAmountUsd == null) {
    return { exact: false, reason: 'request_amount_mismatch' }
  }

  const accountSize = exactAccountSize(input.accountSize)
  if (accountSize == null) {
    return { exact: false, reason: 'account_size_unsupported' }
  }

  const accountStyle = exactAccountStyle(input.accountStyle)
  if (accountStyle == null) {
    return { exact: false, reason: 'account_style_unsupported' }
  }

  if (input.splitBasisAt == null || input.splitBasisAt === '') {
    return { exact: false, reason: 'split_basis_missing' }
  }
  const splitBasisAt = canonicalIso(input.splitBasisAt)
  if (!splitBasisAt) return { exact: false, reason: 'split_basis_invalid' }

  if (typeof input.legacyMigrationBonus !== 'boolean') {
    return {
      exact: false,
      reason: 'legacy_generation_marker_unverifiable',
    }
  }

  const tuple = derivedCapTuple({
    accountSize,
    accountStyle,
    splitBasisAt,
    legacyMigrationBonus: input.legacyMigrationBonus,
  })
  return {
    exact: true,
    basis: {
      source: 'request_cap_basis_v1',
      capturedAt,
      accountId,
      requestAmountUsd,
      accountSize,
      accountStyle,
      splitBasisAt,
      legacyMigrationBonus: input.legacyMigrationBonus,
      ...tuple,
    },
  }
}

export function toPayoutCapBasisProof(
  resolution: PayoutCapBasisResolution,
): PayoutCapBasisProof | null {
  if (!resolution.exact || resolution.basis.source !== 'request_cap_basis_v1') {
    return null
  }
  return {
    version: PAYOUT_CAP_BASIS_VERSION,
    ...resolution.basis,
    source: 'request_cap_basis_v1',
  }
}

function validateBinding(input: {
  basis: ExactPayoutCapBasis
  expectedAccountId: string
  expectedRequestAmountUsd: number
  expectedRequestCreatedAt: string
}): PayoutCapBasisFailureReason | null {
  if (input.basis.accountId !== input.expectedAccountId.trim()) {
    return 'account_binding_mismatch'
  }
  if (
    !Number.isFinite(input.expectedRequestAmountUsd)
    || Math.round(input.basis.requestAmountUsd * 100)
      !== Math.round(input.expectedRequestAmountUsd * 100)
  ) {
    return 'request_amount_mismatch'
  }
  const requestCreatedAt = canonicalIso(input.expectedRequestCreatedAt)
  if (!requestCreatedAt) return 'request_timestamp_invalid'
  const capturedAt = canonicalIso(input.basis.capturedAt)
  if (!capturedAt) return 'basis_timestamp_invalid'
  if (Date.parse(capturedAt) > Date.parse(requestCreatedAt)) {
    return 'basis_timestamp_after_request'
  }
  return null
}

function validateDerivedTuple(
  basis: ExactPayoutCapBasis,
): PayoutCapBasisFailureReason | null {
  const expected = derivedCapTuple(basis)
  if (basis.generation !== expected.generation) return 'generation_mismatch'
  if (basis.accountCapGrossUsd !== expected.accountCapGrossUsd) {
    return 'account_cap_mismatch'
  }
  if (basis.globalCapGrossUsd !== expected.globalCapGrossUsd) {
    return 'global_cap_mismatch'
  }
  if (basis.effectiveCapGrossUsd !== expected.effectiveCapGrossUsd) {
    return 'effective_cap_mismatch'
  }
  return null
}

function resolveVersionedBasis(
  value: unknown,
): PayoutCapBasisResolution {
  if (!isRecord(value)) return { exact: false, reason: 'basis_malformed' }
  if (value.version !== PAYOUT_CAP_BASIS_VERSION) {
    return { exact: false, reason: 'basis_version_unsupported' }
  }
  if (value.source !== 'request_cap_basis_v1') {
    return { exact: false, reason: 'basis_source_unsupported' }
  }
  const capturedAt = canonicalIso(value.capturedAt)
  const accountId =
    typeof value.accountId === 'string' ? value.accountId.trim() : ''
  const requestAmountUsd = exactFiniteNumber(value.requestAmountUsd)
  const accountSize = exactAccountSize(value.accountSize)
  const accountStyle = exactAccountStyle(value.accountStyle)
  const splitBasisAt = canonicalIso(value.splitBasisAt)
  const generation = exactGeneration(value.generation)
  const accountCapGrossUsd = exactFiniteNumber(value.accountCapGrossUsd)
  const globalCapGrossUsd = exactFiniteNumber(value.globalCapGrossUsd)
  const effectiveCapGrossUsd = exactFiniteNumber(value.effectiveCapGrossUsd)
  if (
    !capturedAt
    || !accountId
    || requestAmountUsd == null
    || accountSize == null
    || accountStyle == null
    || !splitBasisAt
    || typeof value.legacyMigrationBonus !== 'boolean'
    || generation == null
    || accountCapGrossUsd == null
    || globalCapGrossUsd == null
    || effectiveCapGrossUsd == null
  ) {
    return { exact: false, reason: 'basis_malformed' }
  }
  return {
    exact: true,
    basis: {
      source: 'request_cap_basis_v1',
      capturedAt,
      accountId,
      requestAmountUsd,
      accountSize,
      accountStyle,
      splitBasisAt,
      legacyMigrationBonus: value.legacyMigrationBonus,
      generation,
      accountCapGrossUsd,
      globalCapGrossUsd,
      effectiveCapGrossUsd,
    },
  }
}

function resolveLegacyFrozenRuleContext(input: {
  snapshot: Record<string, unknown>
  expectedAccountId: string
  expectedRequestAmountUsd: number
}): PayoutCapBasisResolution {
  if (!isRecord(input.snapshot.ruleContext)) {
    return { exact: false, reason: 'basis_missing' }
  }
  const context = input.snapshot.ruleContext
  if (
    !hasOwn(context, 'accountSize')
    || !hasOwn(context, 'accountStyle')
    || !hasOwn(context, 'splitBasisAt')
    || !hasOwn(context, 'powerups')
  ) {
    return { exact: false, reason: 'basis_missing' }
  }
  const databaseAccountId =
    typeof input.snapshot.databaseAccountId === 'string'
      ? input.snapshot.databaseAccountId.trim()
      : ''
  if (!databaseAccountId || databaseAccountId !== input.expectedAccountId.trim()) {
    return { exact: false, reason: 'account_binding_mismatch' }
  }
  if (!isRecord(input.snapshot.clientReported)) {
    return { exact: false, reason: 'request_amount_mismatch' }
  }
  const clientAmount = exactFiniteNumber(input.snapshot.clientReported.amount)
  if (
    clientAmount == null
    || Math.round(clientAmount * 100)
      !== Math.round(input.expectedRequestAmountUsd * 100)
  ) {
    return { exact: false, reason: 'request_amount_mismatch' }
  }
  const capturedAt = canonicalIso(input.snapshot.capturedAt)
  if (!capturedAt) return { exact: false, reason: 'basis_timestamp_invalid' }
  const accountSize = exactAccountSize(context.accountSize)
  if (accountSize == null) {
    return { exact: false, reason: 'account_size_unsupported' }
  }
  const accountStyle = exactAccountStyle(context.accountStyle)
  if (accountStyle == null) {
    return { exact: false, reason: 'account_style_unsupported' }
  }
  if (context.splitBasisAt == null || context.splitBasisAt === '') {
    return { exact: false, reason: 'split_basis_missing' }
  }
  const splitBasisAt = canonicalIso(context.splitBasisAt)
  if (!splitBasisAt) return { exact: false, reason: 'split_basis_invalid' }
  if (context.powerups != null && !isRecord(context.powerups)) {
    return {
      exact: false,
      reason: 'legacy_generation_marker_unverifiable',
    }
  }
  const powerups = isRecord(context.powerups) ? context.powerups : {}
  const profitBonus = isRecord(powerups.profit_bonus)
    ? powerups.profit_bonus
    : null
  const legacyMigrationBonus =
    profitBonus?.orderRef === LEGACY_MIGRATION_BONUS_ORDER_REF
  const tuple = derivedCapTuple({
    accountSize,
    accountStyle,
    splitBasisAt,
    legacyMigrationBonus,
  })
  return {
    exact: true,
    basis: {
      source: 'legacy_frozen_rule_context',
      capturedAt,
      accountId: databaseAccountId,
      requestAmountUsd: clientAmount,
      accountSize,
      accountStyle,
      splitBasisAt,
      legacyMigrationBonus,
      ...tuple,
    },
  }
}

export function resolveRequestBoundPayoutCapBasis(input: {
  snapshot: unknown
  expectedAccountId: string
  expectedRequestAmountUsd: number
  expectedRequestCreatedAt: string
}): PayoutCapBasisResolution {
  if (!isRecord(input.snapshot)) {
    return { exact: false, reason: 'basis_missing' }
  }

  const resolved = hasOwn(input.snapshot, 'payoutCapBasis')
    ? resolveVersionedBasis(input.snapshot.payoutCapBasis)
    : resolveLegacyFrozenRuleContext({
        snapshot: input.snapshot,
        expectedAccountId: input.expectedAccountId,
        expectedRequestAmountUsd: input.expectedRequestAmountUsd,
      })
  if (!resolved.exact) return resolved

  const bindingFailure = validateBinding({
    basis: resolved.basis,
    expectedAccountId: input.expectedAccountId,
    expectedRequestAmountUsd: input.expectedRequestAmountUsd,
    expectedRequestCreatedAt: input.expectedRequestCreatedAt,
  })
  if (bindingFailure) return { exact: false, reason: bindingFailure }

  const tupleFailure = validateDerivedTuple(resolved.basis)
  return tupleFailure
    ? { exact: false, reason: tupleFailure }
    : resolved
}

export function evaluateRequestBoundPayoutCap(input: {
  snapshot: unknown
  expectedAccountId: string
  expectedRequestAmountUsd: number
  expectedRequestCreatedAt: string
}): PayoutCapCheck {
  const requestAmount = exactFiniteNumber(input.expectedRequestAmountUsd)
  const basis = resolveRequestBoundPayoutCapBasis(input)
  if (!basis.exact || requestAmount == null) {
    return {
      passed: true,
      verifiable: false,
      basis_exact: false,
      value: requestAmount,
      request_amount_exact: requestAmount != null,
      basis_version: null,
      basis_source: null,
      basis_failure_reason:
        basis.exact ? 'request_amount_mismatch' : basis.reason,
      account_size_usd: null,
      account_size_supported: false,
      account_style: null,
      split_basis_at: null,
      split_basis_exact: false,
      legacy_migration_bonus: null,
      generation: null,
      generation_inputs_exact: false,
      account_cap_gross_usd: null,
      global_cap_gross_usd: PAYOUT_RULES.MAX_PAYOUT,
      effective_cap_usd: null,
    }
  }

  return {
    passed: requestAmount <= basis.basis.effectiveCapGrossUsd,
    verifiable: true,
    basis_exact: true,
    value: requestAmount,
    request_amount_exact: true,
    basis_version: basis.basis.source === 'request_cap_basis_v1'
      ? PAYOUT_CAP_BASIS_VERSION
      : 0,
    basis_source: basis.basis.source,
    basis_failure_reason: null,
    account_size_usd: basis.basis.accountSize,
    account_size_supported: true,
    account_style: basis.basis.accountStyle,
    split_basis_at: basis.basis.splitBasisAt,
    split_basis_exact: true,
    legacy_migration_bonus: basis.basis.legacyMigrationBonus,
    generation: basis.basis.generation,
    generation_inputs_exact: true,
    account_cap_gross_usd: basis.basis.accountCapGrossUsd,
    global_cap_gross_usd: basis.basis.globalCapGrossUsd,
    effective_cap_usd: basis.basis.effectiveCapGrossUsd,
  }
}

export function evaluateSignedAgreementInvariantPayoutCap(input: {
  expectedAccountId: string
  expectedRequestAmountUsd: number
  expectedRequestCreatedAt: string
  agreement: {
    accountId: string
    agreementId: string
    acceptedAt: string
    accountSize: unknown
    signatureMatchedHolder: boolean
  } | null | undefined
}): PayoutCapCheck {
  const requestAmount = exactFiniteNumber(input.expectedRequestAmountUsd)
  const requestAt = canonicalIso(input.expectedRequestCreatedAt)
  const agreementAt = canonicalIso(input.agreement?.acceptedAt)
  const accountSize = exactAccountSize(input.agreement?.accountSize)
  const expectedAccountId = String(input.expectedAccountId ?? '').trim()
  const agreementAccountId = String(input.agreement?.accountId ?? '').trim()
  const agreementId = String(input.agreement?.agreementId ?? '').trim()

  const unknown = (reason: PayoutCapBasisFailureReason): PayoutCapCheck => ({
    passed: true,
    verifiable: false,
    basis_exact: false,
    value: requestAmount,
    request_amount_exact: requestAmount != null,
    basis_version: null,
    basis_source: null,
    basis_failure_reason: reason,
    account_size_usd: accountSize,
    account_size_supported: accountSize != null,
    account_style: null,
    split_basis_at: null,
    split_basis_exact: false,
    legacy_migration_bonus: null,
    generation: null,
    generation_inputs_exact: false,
    account_cap_gross_usd: null,
    global_cap_gross_usd: PAYOUT_RULES.MAX_PAYOUT,
    effective_cap_usd: null,
  })

  if (!input.agreement || !agreementId) return unknown('signed_agreement_missing')
  if (!expectedAccountId || agreementAccountId !== expectedAccountId) {
    return unknown('account_binding_mismatch')
  }
  if (input.agreement.signatureMatchedHolder !== true) {
    return unknown('signed_agreement_signature_unverified')
  }
  if (requestAmount == null) return unknown('request_amount_mismatch')
  if (!requestAt) return unknown('request_timestamp_invalid')
  if (!agreementAt) return unknown('basis_timestamp_invalid')
  if (Date.parse(agreementAt) > Date.parse(requestAt)) {
    return unknown('signed_agreement_after_request')
  }
  if (accountSize == null) return unknown('account_size_unsupported')

  const ordinaryCap = accountMaxPayoutGross(accountSize, null, 3)
  const lockedCap = Math.max(ordinaryCap, GEN2_FLAT_CAP_USD)
  if (ordinaryCap !== lockedCap) {
    return unknown('cap_not_invariant_without_generation')
  }
  const effectiveCap = Math.min(ordinaryCap, PAYOUT_RULES.MAX_PAYOUT)
  return {
    passed: requestAmount <= effectiveCap,
    verifiable: true,
    basis_exact: true,
    value: requestAmount,
    request_amount_exact: true,
    basis_version: 0,
    basis_source: 'signed_agreement_invariant_cap',
    basis_failure_reason: null,
    account_size_usd: accountSize,
    account_size_supported: true,
    account_style: null,
    split_basis_at: agreementAt,
    split_basis_exact: false,
    legacy_migration_bonus: null,
    generation: null,
    generation_inputs_exact: false,
    account_cap_gross_usd: ordinaryCap,
    global_cap_gross_usd: PAYOUT_RULES.MAX_PAYOUT,
    effective_cap_usd: effectiveCap,
  }
}
