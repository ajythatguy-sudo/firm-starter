import releasePermitConfig from '../../config/tradesea-release-permits.json'
import {
  canonicalCheckoutProvider,
  type CanonicalCheckoutProvider,
} from '@/lib/checkout-provider-canonicalization'

export const TRADESEA_RELEASE_SCHEMA_REVISION = 'tradesea-stage4b-refund-v1'

export const TRADESEA_PRODUCTION_TRANSPORT_ATTESTATION_READY = true

export type TradeseaReleaseCeiling =
  | 'coming_soon'
  | 'internal_canary'
  | 'customer'

export const TRADESEA_RELEASE_CAPABILITIES = Object.freeze([
  'new_eval_purchase',
  'activation_purchase',
  'reset_purchase',
  'powerup_purchase',
  'customer_self_service_write',
  'payout_request',
  'payout_auto_approve',
  'payout_dispatch',
  'internal_payout_workflow',
  'internal_payout_dispatch',
  'admin_expansive_write',
  'eval_auto_transition',
  'funded_auto_grant',
  'risk_containment_write',
  'case_control_write',
  'case_release_finalize',
  'background_vendor_read',
  'customer_vendor_read',
  'vendor_reconciliation',
  'test_conformance_write',
  'launch_announcement',
] as const)

export type TradeseaReleaseCapability =
  (typeof TRADESEA_RELEASE_CAPABILITIES)[number]

export type TradeseaComingSoonCapabilityClass =
  | 'customer_money'
  | 'safe_operation'
  | 'runtime_control_required'
  | 'case_release_finalize'
  | 'test_conformance'

export const TRADESEA_COMING_SOON_CAPABILITY_CLASS = Object.freeze({
  new_eval_purchase: 'customer_money',
  activation_purchase: 'customer_money',
  reset_purchase: 'customer_money',
  powerup_purchase: 'customer_money',
  customer_self_service_write: 'runtime_control_required',
  payout_request: 'runtime_control_required',
  payout_auto_approve: 'customer_money',
  payout_dispatch: 'customer_money',
  internal_payout_workflow: 'runtime_control_required',
  internal_payout_dispatch: 'runtime_control_required',
  admin_expansive_write: 'runtime_control_required',
  eval_auto_transition: 'runtime_control_required',
  funded_auto_grant: 'runtime_control_required',
  risk_containment_write: 'safe_operation',

  case_control_write: 'safe_operation',
  case_release_finalize: 'case_release_finalize',
  background_vendor_read: 'safe_operation',
  customer_vendor_read: 'runtime_control_required',
  vendor_reconciliation: 'runtime_control_required',
  test_conformance_write: 'test_conformance',
  launch_announcement: 'runtime_control_required',
} as const satisfies Record<
  TradeseaReleaseCapability,
  TradeseaComingSoonCapabilityClass
>)

type CapabilityWithClass<
  Class extends TradeseaComingSoonCapabilityClass,
> = {
  [Capability in TradeseaReleaseCapability]:
    (typeof TRADESEA_COMING_SOON_CAPABILITY_CLASS)[Capability] extends Class
      ? Capability
      : never
}[TradeseaReleaseCapability]

type CustomerMoneyCapability = CapabilityWithClass<'customer_money'>

type CommitBoundCapability =
  | CustomerMoneyCapability
  | 'case_release_finalize'

interface TradeseaReleasePermit {
  id: string
  environment: string
  commitSha: string
  schemaRevision: string
  capabilities: readonly TradeseaReleaseCapability[]
  expiresAt: string
}

export type TradeseaReleaseDecisionReason =
  | 'allowed_safe_operation'
  | 'allowed_internal_release'
  | 'allowed_customer_release'
  | 'release_ceiling'
  | 'customer_flag'
  | 'checked_in_posture'
  | 'release_permit_missing'
  | 'vendor_target_not_configured'
  | 'runtime_control_missing'

export interface TradeseaReleaseDecision {
  allowed: boolean
  capability: TradeseaReleaseCapability
  ceiling: TradeseaReleaseCeiling
  reason: TradeseaReleaseDecisionReason
}

export const TRADESEA_CUSTOMER_PURCHASE_DISABLED = Object.freeze({
  error: 'TradeSea is coming soon. Join the waitlist and we will let you know when purchasing opens.',
  code: 'tradesea_customer_purchase_disabled',
})

export const TRADESEA_PAYOUT_DISABLED = Object.freeze({
  error: 'TradeSea payouts are not open while the integration is in internal testing.',
  code: 'tradesea_payout_disabled',
})

export const PAYOUT_PROVIDER_UNVERIFIED = Object.freeze({
  error: 'Payout dispatch is unavailable because the account provider could not be verified.',
  code: 'payout_provider_unverified',
})

export const TRADESEA_INTERNAL_ACTION_DISABLED = Object.freeze({
  error: 'TradeSea expansive actions are disabled until the internal-canary controls are approved.',
  code: 'tradesea_internal_action_disabled',
})

export type TradeseaVendorMutationCapability = Extract<
  TradeseaReleaseCapability,
  | 'new_eval_purchase'
  | 'activation_purchase'
  | 'reset_purchase'
  | 'customer_self_service_write'
  | 'admin_expansive_write'
  | 'funded_auto_grant'
  | 'risk_containment_write'
  | 'case_control_write'
  | 'vendor_reconciliation'
  | 'test_conformance_write'
>

const VENDOR_MUTATION_CAPABILITIES =
  new Set<TradeseaReleaseCapability>([
    'new_eval_purchase',
    'activation_purchase',
    'reset_purchase',
    'customer_self_service_write',
    'admin_expansive_write',
    'funded_auto_grant',
    'risk_containment_write',
    'case_control_write',
    'vendor_reconciliation',
    'test_conformance_write',
  ])

export function isTradeseaVendorMutationCapability(
  capability: TradeseaReleaseCapability,
): capability is TradeseaVendorMutationCapability {
  return VENDOR_MUTATION_CAPABILITIES.has(capability)
}

function releaseCeiling(): TradeseaReleaseCeiling {
  const configured = process.env.TRADESEA_RELEASE_CEILING?.trim().toLowerCase()
  if (configured === 'internal_canary' || configured === 'customer') {
    return configured
  }
  return 'coming_soon'
}

function deploymentEnvironment(): string {
  return process.env.VERCEL_ENV?.trim()
    || process.env.NEXT_PUBLIC_VERCEL_ENV?.trim()
    || process.env.NODE_ENV?.trim()
    || 'unknown'
}

function deploymentCommitSha(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA?.trim()
    || process.env.GITHUB_SHA?.trim()
    || ''
}

function activePermit(
  capability: CommitBoundCapability,
  nowMs: number,
): TradeseaReleasePermit | null {
  const permits = releasePermitConfig.permits as TradeseaReleasePermit[]
  const environment = deploymentEnvironment()
  const commitSha = deploymentCommitSha()
  if (environment === 'unknown' || commitSha === '') return null

  return permits.find((permit) => {
    const expiryMs = Date.parse(permit.expiresAt)
    return permit.environment === environment
      && permit.commitSha === commitSha
      && permit.schemaRevision === TRADESEA_RELEASE_SCHEMA_REVISION
      && permit.capabilities.includes(capability)
      && Number.isFinite(expiryMs)
      && expiryMs > nowMs
  }) ?? null
}

const RITHMIC_FOLDER_OVERRIDE_KEYS = [
  'RITHMIC_IN_FLIGHT_FOLDER',
  'RITHMIC_COPERATIONS_FOLDER',
  'RITHMIC_UNPROCESSED_FOLDER',
  'RITHMIC_ARCHIVE_FOLDER',
  'RITHMIC_ERRORS_FOLDER',
  'RITHMIC_AUDIT_TRAIL_FOLDER',
  'RITHMIC_REPORT_ACCOUNTS_FOLDER',
] as const

function controlPlaneConfigured(target: 'test' | 'production'): boolean {
  const opsPrefix = process.env.RITHMIC_OPS_PREFIX
    ?? process.env.RITHMIC_PATH_PREFIX
    ?? 'RithmicTest/'
  const envSuffix = process.env.RITHMIC_ENV_SUFFIX
    ?? process.env.RITHMIC_REPORT_SUFFIX
    ?? '_RithmicTest'
  const prefix = target === 'production' ? 'RITHMIC_PRODUCTION' : 'RITHMIC_TEST'
  const expectedHost = process.env[`${prefix}_SFTP_HOST`]?.trim() || ''
  const actualHost = process.env.RITHMIC_SFTP_HOST?.trim() || ''
  const expectedPort = Number(process.env[`${prefix}_SFTP_PORT`] || 22)
  const actualPort = Number(process.env.RITHMIC_SFTP_PORT || 22)
  const expectedIbId = process.env[`${prefix}_IB_ID`]?.trim() || ''
  const actualIbId = process.env.RITHMIC_IB_ID?.trim() || ''
  const expectedUser = process.env[`${prefix}_SFTP_USER`]?.trim() || ''
  const actualUser = process.env.RITHMIC_SFTP_USER?.trim() || ''
  const expectedHostKey =
    process.env[`${prefix}_SFTP_HOST_KEY_SHA256`]?.trim() || ''
  const actualHostKey = process.env.RITHMIC_SFTP_HOST_KEY_SHA256?.trim() || ''
  const encryptionKey = process.env.RITHMIC_PASSWORD_ENCRYPTION_KEY?.trim() || ''
  const expectedOpsPrefix = target === 'production' ? '' : 'RithmicTest/'
  const expectedEnvSuffix = target === 'production' ? '' : '_RithmicTest'

  return TRADESEA_PRODUCTION_TRANSPORT_ATTESTATION_READY
    && process.env.RITHMIC_TARGET_ENV?.trim().toLowerCase() === target
    && opsPrefix === expectedOpsPrefix
    && envSuffix === expectedEnvSuffix
    && RITHMIC_FOLDER_OVERRIDE_KEYS.every((key) => !process.env[key]?.trim())
    && expectedHost.length > 0
    && actualHost === expectedHost
    && Number.isInteger(expectedPort)
    && expectedPort > 0
    && actualPort === expectedPort
    && expectedIbId.length > 0
    && actualIbId === expectedIbId
    && expectedUser.length > 0
    && actualUser === expectedUser
    && /^SHA256:[A-Za-z0-9+/]{43}=?$/.test(expectedHostKey)
    && actualHostKey === expectedHostKey
    && Boolean(process.env.RITHMIC_SFTP_PASSWORD?.trim())
    && /^[0-9a-f]{64}$/i.test(encryptionKey)
}

function productionControlPlaneConfigured(): boolean {
  return controlPlaneConfigured('production')
}

function customerCapabilityFlagEnabled(capability: CustomerMoneyCapability): boolean {
  if (process.env.TRADESEA_CUSTOMER_PURCHASE_ENABLED !== 'true') return false
  if (capability === 'payout_auto_approve') {
    return process.env.TRADESEA_PAYOUT_AUTOMATION_ENABLED === 'true'
      && process.env.TRADESEA_PAYOUT_MODE === 'enabled'
  }
  if (capability === 'payout_dispatch') {
    return process.env.TRADESEA_PAYOUT_DISPATCH_ENABLED === 'true'
      && process.env.TRADESEA_PAYOUT_MODE === 'enabled'
  }
  return true
}

export function getTradeseaReleaseDecision(
  capability: TradeseaReleaseCapability,
  nowMs: number = Date.now(),
): TradeseaReleaseDecision {
  const ceiling = releaseCeiling()
  const comingSoonClass = TRADESEA_COMING_SOON_CAPABILITY_CLASS[capability]

  if (
    comingSoonClass === 'test_conformance'
    && capability === 'test_conformance_write'
  ) {
    const testOnly =
      deploymentEnvironment() !== 'production'
      && process.env.RITHMIC_TARGET_ENV?.trim().toLowerCase() === 'test'
    return testOnly
      ? { allowed: true, capability, ceiling, reason: 'allowed_safe_operation' }
      : {
          allowed: false,
          capability,
          ceiling,
          reason: 'vendor_target_not_configured',
      }
  }

  if (
    comingSoonClass === 'case_release_finalize'
    && capability === 'case_release_finalize'
  ) {
    if (ceiling === 'coming_soon') {
      return {
        allowed: false,
        capability,
        ceiling,
        reason: 'release_ceiling',
      }
    }
    if (
      process.env.TRADESEA_CASE_RELEASE_FINALIZATION_ENABLED !== 'true'
    ) {
      return {
        allowed: false,
        capability,
        ceiling,
        reason: 'runtime_control_missing',
      }
    }
    if (String(releasePermitConfig.posture) !== ceiling) {
      return {
        allowed: false,
        capability,
        ceiling,
        reason: 'checked_in_posture',
      }
    }
    if (!activePermit(capability, nowMs)) {
      return {
        allowed: false,
        capability,
        ceiling,
        reason: 'release_permit_missing',
      }
    }
    return {
      allowed: true,
      capability,
      ceiling,
      reason: 'allowed_internal_release',
    }
  }

  if (comingSoonClass === 'safe_operation') {
    return { allowed: true, capability, ceiling, reason: 'allowed_safe_operation' }
  }

  if (comingSoonClass !== 'customer_money') {
    return { allowed: false, capability, ceiling, reason: 'runtime_control_missing' }
  }

  const customerCapability = capability as CustomerMoneyCapability
  if (ceiling !== 'customer') {
    return { allowed: false, capability, ceiling, reason: 'release_ceiling' }
  }
  if (!customerCapabilityFlagEnabled(customerCapability)) {
    return { allowed: false, capability, ceiling, reason: 'customer_flag' }
  }
  if (releasePermitConfig.posture !== 'customer') {
    return { allowed: false, capability, ceiling, reason: 'checked_in_posture' }
  }
  if (!activePermit(customerCapability, nowMs)) {
    return { allowed: false, capability, ceiling, reason: 'release_permit_missing' }
  }
  if (!productionControlPlaneConfigured()) {
    return { allowed: false, capability, ceiling, reason: 'vendor_target_not_configured' }
  }

  return { allowed: true, capability, ceiling, reason: 'allowed_customer_release' }
}

export function canAcceptTradeseaCustomerPurchase(): boolean {
  return getTradeseaReleaseDecision('new_eval_purchase').allowed
}

export function canFinalizeTradeseaCaseRelease(): boolean {
  return getTradeseaReleaseDecision('case_release_finalize').allowed
}

export class TradeseaReleaseDeniedError extends Error {
  readonly code = 'tradesea_customer_purchase_disabled'
  readonly status = 503
  readonly decision: TradeseaReleaseDecision

  constructor(decision: TradeseaReleaseDecision) {
    super(TRADESEA_CUSTOMER_PURCHASE_DISABLED.error)
    this.name = 'TradeseaReleaseDeniedError'
    this.decision = decision
  }
}

export function assertTradeseaReleaseCapability(
  capability: TradeseaReleaseCapability,
): void {
  const decision = getTradeseaReleaseDecision(capability)
  if (!decision.allowed) {
    throw new TradeseaReleaseDeniedError(decision)
  }
}

export function assertTradeseaVendorWriteCapability(
  capability: TradeseaReleaseCapability,
): void {
  const decision = getTradeseaReleaseDecision(capability)
  if (!decision.allowed) throw new TradeseaReleaseDeniedError(decision)

  const environment = deploymentEnvironment()
  const targetEnvironment = process.env.RITHMIC_TARGET_ENV?.trim().toLowerCase() || ''
  const targetAllowed = capability === 'test_conformance_write'
    ? targetEnvironment === 'test'
      && environment !== 'production'
      && controlPlaneConfigured('test')
    : targetEnvironment === 'production'
      ? environment === 'production' && productionControlPlaneConfigured()
      : targetEnvironment === 'test'
        ? environment !== 'production' && controlPlaneConfigured('test')
        : false

  if (!targetAllowed) {
    throw new TradeseaReleaseDeniedError({
      allowed: false,
      capability,
      ceiling: decision.ceiling,
      reason: 'vendor_target_not_configured',
    })
  }
}

export type CanonicalCheckoutAccountProvider = CanonicalCheckoutProvider

export type CheckoutProviderResolution =
  | { kind: 'absent'; provider: 'volumetrica' }
  | { kind: 'explicit'; provider: CanonicalCheckoutAccountProvider }
  | { kind: 'invalid'; reason: 'invalid_provider' | 'conflicting_providers' }

type StoredProviderResolution =
  | { kind: 'absent' }
  | { kind: 'known'; provider: CanonicalCheckoutAccountProvider }
  | { kind: 'invalid' }

function storedProvider(raw: unknown): StoredProviderResolution {
  if (raw === null || raw === undefined) return { kind: 'absent' }
  const provider = canonicalCheckoutProvider(raw)
  return provider
    ? { kind: 'known', provider }
    : { kind: 'invalid' }
}

export function resolvePayoutProviderAttribution(
  payoutProvider: unknown,
  accountProvider: unknown,
): CanonicalCheckoutAccountProvider | null {
  const payout = storedProvider(payoutProvider)
  const account = storedProvider(accountProvider)
  if (payout.kind === 'invalid' || account.kind === 'invalid') return null
  if (
    payout.kind === 'known'
    && account.kind === 'known'
    && payout.provider !== account.provider
  ) {
    return null
  }
  if (payout.kind === 'known') return payout.provider
  if (account.kind === 'known') return account.provider
  return 'volumetrica'
}

export function resolveCheckoutAccountProvider(
  body: unknown,
): CheckoutProviderResolution {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { kind: 'absent', provider: 'volumetrica' }
  }

  const input = body as Record<string, unknown>
  const hasAccountProvider = Object.prototype.hasOwnProperty.call(input, 'accountProvider')
  const hasPlatformProvider = Object.prototype.hasOwnProperty.call(input, 'platformProvider')
  const tradeseaSentinelValues = [
    ...(canonicalCheckoutProvider(input.provider) === 'tradesea' ? ['tradesea' as const] : []),
    ...(canonicalCheckoutProvider(input.platform) === 'tradesea' ? ['tradesea' as const] : []),
  ]
  if (!hasAccountProvider && !hasPlatformProvider && tradeseaSentinelValues.length === 0) {
    return { kind: 'absent', provider: 'volumetrica' }
  }

  const values: CanonicalCheckoutAccountProvider[] = []
  for (const raw of [
    ...(hasAccountProvider ? [input.accountProvider] : []),
    ...(hasPlatformProvider ? [input.platformProvider] : []),
  ]) {
    const provider = canonicalCheckoutProvider(raw)
    if (!provider) return { kind: 'invalid', reason: 'invalid_provider' }
    values.push(provider)
  }
  values.push(...tradeseaSentinelValues)

  if (new Set(values).size !== 1) {
    return { kind: 'invalid', reason: 'conflicting_providers' }
  }
  return { kind: 'explicit', provider: values[0] }
}
