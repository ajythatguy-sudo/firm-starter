export type StoredAccountProvider =
  | 'volumetrica'
  | 'wealthcharts'
  | 'tradesea'

export type StoredAccountProviderResolution =
  | {
      kind: 'resolved'
      provider: StoredAccountProvider
      source: 'explicit' | 'legacy_default' | 'sentinel'
    }
  | {
      kind: 'invalid'
      reason:
        | 'unknown_provider'
        | 'conflicting_provider_signals'
        | 'external_id_without_provider'
        | 'external_id_on_volumetrica'
        | 'empty_provider_sentinel'
        | 'sentinel_external_id_mismatch'
    }

interface AccountProviderSignals {
  provider?: unknown
  volumetricaAccountId?: unknown
  externalAccountId?: unknown
  externalUserId?: unknown
}

interface CustomerAccessibleAccountSignals extends AccountProviderSignals {
  status?: unknown
}

const TRADESEA_CUSTOMER_ACCESSIBLE_STATUSES = new Set([
  'active',
  'awaiting_agreement',
  'awaiting_activation',
  'pending_activation',
  'passed',
  'waiting_slot',
])

function canonicalStoredProvider(value: unknown): StoredAccountProvider | null {
  if (typeof value !== 'string') return null

  const normalized = value.trim().toLowerCase()
  if (
    normalized === 'volumetrica'
    || normalized === 'wealthcharts'
    || normalized === 'tradesea'
  ) {
    return normalized
  }
  return null
}

interface ProviderSentinel {
  provider: Exclude<StoredAccountProvider, 'volumetrica'>
  externalAccountId: string
}

function providerSentinel(value: unknown): ProviderSentinel | null {
  if (typeof value !== 'string') return null

  const trimmed = value.trim()
  const separator = trimmed.indexOf(':')
  if (separator < 0) return null
  const prefix = trimmed.slice(0, separator).trim().toLowerCase()
  const externalAccountId = trimmed.slice(separator + 1).trim()
  if (prefix === 'wealthcharts' || prefix === 'tradesea') {
    return { provider: prefix, externalAccountId }
  }
  return null
}

function hasExternalId(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

export function resolveStoredAccountProvider(
  account: AccountProviderSignals,
): StoredAccountProviderResolution {
  const sentinel = providerSentinel(account.volumetricaAccountId)
  if (sentinel && sentinel.externalAccountId.length === 0) {
    return { kind: 'invalid', reason: 'empty_provider_sentinel' }
  }
  if (
    sentinel
    && hasExternalId(account.externalAccountId)
    && sentinel.externalAccountId.toLowerCase()
      !== String(account.externalAccountId).trim().toLowerCase()
  ) {
    return { kind: 'invalid', reason: 'sentinel_external_id_mismatch' }
  }
  const providerIsAbsent = account.provider === null || account.provider === undefined

  if (providerIsAbsent) {
    if (sentinel) {
      return {
        kind: 'resolved',
        provider: sentinel.provider,
        source: 'sentinel',
      }
    }
    if (
      hasExternalId(account.externalAccountId)
      || hasExternalId(account.externalUserId)
    ) {
      return { kind: 'invalid', reason: 'external_id_without_provider' }
    }
    return {
      kind: 'resolved',
      provider: 'volumetrica',
      source: 'legacy_default',
    }
  }

  const explicit = canonicalStoredProvider(account.provider)
  if (!explicit) {
    return { kind: 'invalid', reason: 'unknown_provider' }
  }

  if (sentinel && sentinel.provider !== explicit) {
    return { kind: 'invalid', reason: 'conflicting_provider_signals' }
  }
  if (
    explicit === 'volumetrica'
    && (
      hasExternalId(account.externalAccountId)
      || hasExternalId(account.externalUserId)
    )
  ) {
    return { kind: 'invalid', reason: 'external_id_on_volumetrica' }
  }

  return { kind: 'resolved', provider: explicit, source: 'explicit' }
}

export function findCustomerAccessibleTradeseaAccount<
  T extends CustomerAccessibleAccountSignals,
>(accounts: readonly T[]): T | null {
  return accounts.find((account) => {
    const resolution = resolveStoredAccountProvider(account)
    if (
      resolution.kind !== 'resolved'
      || resolution.provider !== 'tradesea'
    ) {
      return false
    }
    if (
      typeof account.externalAccountId !== 'string'
      || account.externalAccountId.trim().length === 0
    ) {
      return false
    }
    return typeof account.status === 'string'
      && TRADESEA_CUSTOMER_ACCESSIBLE_STATUSES.has(
        account.status.trim().toLowerCase(),
      )
  }) ?? null
}

export function adminAccountProviderFencePayload(
  operation: string,
  resolution: StoredAccountProviderResolution,
  supportedProviders: readonly StoredAccountProvider[],
): { error: string; code: string; provider?: StoredAccountProvider } | null {
  if (resolution.kind === 'invalid') {
    return {
      error: `${operation} refused because the account provider attribution is invalid`,
      code: 'account_provider_attribution_invalid',
    }
  }

  if (supportedProviders.includes(resolution.provider)) return null

  return {
    error: resolution.provider === 'tradesea'
      ? `${operation} does not support TradeSea accounts; use the dedicated TradeSea admin controls`
      : `${operation} does not support ${resolution.provider} accounts`,
    code: 'admin_account_provider_not_supported',
    provider: resolution.provider,
  }
}
