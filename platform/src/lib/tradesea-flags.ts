import { canonicalCheckoutProvider } from '@/lib/checkout-provider-canonicalization'

export const TRADESEA_PUBLIC_RELEASE_CEILING: 'coming_soon' | 'customer' = 'coming_soon'

export const TRADESEA_PUBLIC_ANNOUNCEMENT: 'hidden' | 'coming_soon' = 'hidden'

export function isTradeseaVisible(): boolean {

  if (TRADESEA_PUBLIC_ANNOUNCEMENT === 'hidden') return false

  return process.env.NEXT_PUBLIC_TRADESEA_ENABLED !== 'false'
}

export function isTradeseaSelectable(): boolean {
  return isTradeseaVisible()
    && TRADESEA_PUBLIC_RELEASE_CEILING === 'customer'
    && process.env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED === 'true'
}

export function isTradeseaComingSoon(): boolean {
  return isTradeseaVisible() && !isTradeseaSelectable()
}

export function isTradeseaCheckedInComingSoon(): boolean {
  return TRADESEA_PUBLIC_RELEASE_CEILING === 'coming_soon'
    && TRADESEA_PUBLIC_ANNOUNCEMENT === 'coming_soon'
}

export const TRADESEA_PLATFORM_NAME = 'Tradesea'

export function isTradeseaPlatformName(name: string): boolean {
  return canonicalCheckoutProvider(name) === 'tradesea'
}

export function isTradeseaPlatformSelectable(name: string): boolean {
  return !isTradeseaPlatformName(name) || isTradeseaSelectable()
}

export type LiveCustomerCheckoutProvider = 'volumetrica' | 'wealthcharts'

export type CustomerCheckoutProviderIntent =
  | { kind: 'absent'; provider: 'volumetrica' }
  | { kind: 'live'; provider: LiveCustomerCheckoutProvider }
  | { kind: 'tradesea_coming_soon'; provider: null }
  | { kind: 'provider_unavailable'; provider: null }
  | { kind: 'invalid_provider'; provider: null }

export function resolveCustomerCheckoutProviderIntent(
  requestedProviderOrPlatform: string | null | undefined,
  options: { wealthchartsEnabled: boolean },
): CustomerCheckoutProviderIntent {
  const requested = String(requestedProviderOrPlatform ?? '').trim()
  if (!requested) return { kind: 'absent', provider: 'volumetrica' }

  const canonical = canonicalCheckoutProvider(requested)
  if (canonical === 'tradesea') {
    return { kind: 'tradesea_coming_soon', provider: null }
  }
  if (canonical === 'wealthcharts') {
    return options.wealthchartsEnabled
      ? { kind: 'live', provider: 'wealthcharts' }
      : { kind: 'provider_unavailable', provider: null }
  }
  if (canonical === 'volumetrica') {
    return { kind: 'live', provider: 'volumetrica' }
  }
  return { kind: 'invalid_provider', provider: null }
}

export function resolveLiveCustomerCheckoutProvider(
  requestedProviderOrPlatform: string | null | undefined,
  options: { wealthchartsEnabled: boolean },
): LiveCustomerCheckoutProvider | null {
  return resolveCustomerCheckoutProviderIntent(
    requestedProviderOrPlatform,
    options,
  ).provider
}
