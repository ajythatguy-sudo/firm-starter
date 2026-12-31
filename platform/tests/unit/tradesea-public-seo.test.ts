import { describe, expect, it } from 'vitest'
import { metadata } from '../../src/app/accounts/tradesea/layout'
import sitemap from '../../src/app/sitemap'

describe('TradeSea Coming Soon SEO surface', () => {
  it('has route-specific, honest metadata and canonical URL', () => {
    expect(metadata.title).toBe('TradeSea Futures Accounts — Coming Soon')
    expect(metadata.description).toContain('Purchasing remains closed')
    expect(metadata.alternates).toMatchObject({
      canonical: '/accounts/tradesea',
    })
    expect(metadata.openGraph).toMatchObject({
      url: expect.stringContaining('/accounts/tradesea'),
    })
  })

  it('publishes the hype landing page in the sitemap', () => {
    const entry = sitemap().find((item) =>
      item.url.endsWith('/accounts/tradesea'),
    )

    expect(entry).toMatchObject({
      changeFrequency: 'weekly',
      priority: 0.8,
    })
  })
})
