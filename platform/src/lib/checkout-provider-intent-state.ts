import { canonicalCheckoutProvider } from '@/lib/checkout-provider-canonicalization'

export type CheckoutProviderSelectionSource = 'automatic' | 'explicit'

export function resolveCheckoutProviderSelection<T extends string>(
  currentSelection: T,
  nextSelection: T,
  source: CheckoutProviderSelectionSource,
): T
export function resolveCheckoutProviderSelection<T extends string>(
  currentSelection: T | null,
  nextSelection: T,
  source: CheckoutProviderSelectionSource,
): T | null
export function resolveCheckoutProviderSelection<T extends string>(
  currentSelection: T | null,
  nextSelection: T,
  source: CheckoutProviderSelectionSource,
): T | null {
  if (
    source === 'automatic'
    && (
      currentSelection === null
      || canonicalCheckoutProvider(currentSelection) === 'tradesea'
    )
  ) {
    return currentSelection
  }

  return nextSelection
}
