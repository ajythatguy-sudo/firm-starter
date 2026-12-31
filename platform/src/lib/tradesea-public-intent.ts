import {
  resolveCustomerCheckoutProviderIntent,
  type CustomerCheckoutProviderIntent,
} from '@/lib/tradesea-flags'

export const TRADESEA_WAITLIST_HREF = '/accounts/tradesea#waitlist'
export const PUBLIC_CHECKOUT_PROVIDER_QUERY_KEYS = [
  'accountProvider',
  'platformProvider',
  'provider',
  'platform',
] as const

type SearchParamsReader = {
  get(name: string): string | null
  getAll(name: string): string[]
  has(name: string): boolean
}

export function resolvePublicCheckoutProviderIntent(
  searchParams: SearchParamsReader,
  options: { wealthchartsEnabled: boolean },
): CustomerCheckoutProviderIntent {
  if (searchParams.has('tradesea')) {
    return resolveCustomerCheckoutProviderIntent('tradesea', options)
  }

  const providedValues = PUBLIC_CHECKOUT_PROVIDER_QUERY_KEYS
    .filter((key) => searchParams.has(key))
    .flatMap((key) => searchParams.getAll(key))

  if (providedValues.length === 0) {
    return resolveCustomerCheckoutProviderIntent(null, options)
  }

  const resolutions = providedValues.map((value) =>
    resolveCustomerCheckoutProviderIntent(value, options),
  )
  const tradesea = resolutions.find(
    (resolution) => resolution.kind === 'tradesea_coming_soon',
  )
  if (tradesea) return tradesea

  if (resolutions.some((resolution) => resolution.kind === 'invalid_provider')) {
    return { kind: 'invalid_provider', provider: null }
  }

  const explicit = resolutions.filter(
    (resolution) => resolution.kind !== 'absent',
  )
  if (explicit.length === 0) {
    return { kind: 'absent', provider: 'volumetrica' }
  }

  const unavailable = explicit.filter(
    (resolution) => resolution.kind === 'provider_unavailable',
  )
  if (unavailable.length > 0) {
    return unavailable.length === explicit.length
      ? { kind: 'provider_unavailable', provider: null }
      : { kind: 'invalid_provider', provider: null }
  }

  const providers = new Set(explicit.map((resolution) => resolution.provider))
  if (providers.size !== 1) {
    return { kind: 'invalid_provider', provider: null }
  }
  return explicit[0]
}

export function hasTradeseaRegistrationIntent(searchParams: SearchParamsReader): boolean {
  return resolvePublicCheckoutProviderIntent(searchParams, {
    wealthchartsEnabled: true,
  }).kind === 'tradesea_coming_soon'
}
