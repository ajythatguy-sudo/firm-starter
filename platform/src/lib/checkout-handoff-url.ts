import type { LiveCustomerCheckoutProvider } from '@/lib/tradesea-flags'

export type CustomerCheckoutHandoffDestination =
  | '/accounts'
  | '/register'
  | '/dashboard/checkout'

export interface CustomerCheckoutHandoffInput {
  size: string
  billingStyle: string
  accountStyle: string
  accountProvider: LiveCustomerCheckoutProvider
  referralCode?: string | null
  error?: string | null
}

export function buildCustomerCheckoutHandoffUrl(
  destination: CustomerCheckoutHandoffDestination,
  input: CustomerCheckoutHandoffInput,
): string {
  const params = new URLSearchParams({
    size: input.size,
    style: input.billingStyle,
    accountStyle: input.accountStyle,
  })

  if (input.accountProvider === 'wealthcharts') {
    params.set('accountProvider', 'wealthcharts')
  }
  if (input.referralCode) params.set('ref', input.referralCode)
  if (input.error) params.set('error', input.error)

  return `${destination}?${params.toString()}`
}
