import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/lib/stripe', () => ({
  PRODUCTS: {
    STREET_25K: { name: '$25K Electric', priceMonthly: 0 },
    STREET_50K: { name: '$50K Electric', priceMonthly: 0 },
    STREET_100K: { name: '$100K Electric', priceMonthly: 0 },
    STREET_150K: { name: '$150K Electric', priceMonthly: 0 },
  },
}))

describe('/register during the production sales shutdown', () => {
  it('renders only the closure notice without mounting registration or payment UI', async () => {
    const { default: RegisterPage } = await import('@/app/register/page')
    const html = renderToStaticMarkup(React.createElement(RegisterPage))

    expect(html).toContain('Purchases Closed')
    expect(html).toContain('New Purchases Unavailable')
    expect(html).toContain('Existing Customer Login')
    expect(html).toContain('href="/login"')
    expect(html).toContain('href="/"')

    expect(html).not.toContain('<form')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('Selected Account')
    expect(html).not.toContain('Pay with card')
    expect(html).not.toContain('Create Account &amp; Pay')
    expect(html).not.toContain('Authorize.net')
  })
})
