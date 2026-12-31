import { describe, expect, it } from 'vitest'
import { buildCustomerCheckoutHandoffUrl } from '../../src/lib/checkout-handoff-url'

describe('customer checkout handoff URLs', () => {
  it('preserves WealthCharts without allowing referral query injection', () => {
    const href = buildCustomerCheckoutHandoffUrl('/register', {
      size: '50k',
      billingStyle: 'standard',
      accountStyle: 'track',
      accountProvider: 'wealthcharts',
      referralCode: 'x&accountProvider=tradesea&size=150k',
    })
    const url = new URL(href, 'https://pilot.test')

    expect(url.searchParams.getAll('accountProvider')).toEqual(['wealthcharts'])
    expect(url.searchParams.get('size')).toBe('50k')
    expect(url.searchParams.get('ref')).toBe(
      'x&accountProvider=tradesea&size=150k',
    )
  })

  it('keeps an error string inert and omits the legacy DeepCharts provider', () => {
    const href = buildCustomerCheckoutHandoffUrl('/dashboard/checkout', {
      size: '100k',
      billingStyle: 'activation',
      accountStyle: 'track',
      accountProvider: 'volumetrica',
      error: 'declined&accountProvider=wealthcharts',
    })
    const url = new URL(href, 'https://pilot.test')

    expect(url.searchParams.has('accountProvider')).toBe(false)
    expect(url.searchParams.get('error')).toBe(
      'declined&accountProvider=wealthcharts',
    )
  })
})
