import { BRAND } from '@/config/brand'
import { MetadataRoute } from 'next'
import { getAllCompetitorSlugs } from './vs/_data'

const siteUrl = process.env.NEXT_PUBLIC_APP_URL || BRAND.siteUrl

const STATIC_LASTMOD: Record<string, string> = {
  '/about': '2026-07-18',
  '/contact': '2026-07-18',
  '/rules': '2026-04-15',
  '/accounts/tradesea': '2026-07-29',
  '/affiliates': '2026-03-20',
  '/allowed-countries': '2026-03-10',
  '/legal/terms': '2026-02-01',
  '/legal/privacy': '2026-02-01',
  '/legal/refund-policy': '2026-02-01',
  '/legal/risk': '2026-02-01',
  '/legal/risk-disclosure': '2026-02-01',
  '/legal/trader-agreement': '2026-02-01',
  '/legal/affiliate': '2026-02-01',
  '/legal/giveaway-rules': '2026-02-01',
  '/legal/accessibility': '2026-06-09',
}

function lastMod(path: string): Date {
  const iso = STATIC_LASTMOD[path]
  if (iso) return new Date(`${iso}T00:00:00Z`)
  return new Date()
}

export default function sitemap(): MetadataRoute.Sitemap {
  const compareLastMod = new Date(`2026-05-19T00:00:00Z`)
  const versusRoutes: MetadataRoute.Sitemap = getAllCompetitorSlugs().map(slug => ({
    url: `${siteUrl}/vs/${slug}`,
    lastModified: compareLastMod,
    changeFrequency: 'monthly',
    priority: 0.7,
  }))

  return [
    { url: siteUrl,                              lastModified: new Date(),                        changeFrequency: 'weekly',  priority: 1.0 },
    { url: `${siteUrl}/accounts`,                lastModified: new Date(),                        changeFrequency: 'weekly',  priority: 0.9 },
    { url: `${siteUrl}/accounts/tradesea`,       lastModified: lastMod('/accounts/tradesea'),     changeFrequency: 'weekly',  priority: 0.8 },
    { url: `${siteUrl}/rules`,                   lastModified: lastMod('/rules'),                 changeFrequency: 'monthly', priority: 0.8 },
    { url: `${siteUrl}/vs`,                      lastModified: compareLastMod,                    changeFrequency: 'monthly', priority: 0.8 },
    ...versusRoutes,
    { url: `${siteUrl}/leaderboard`,             lastModified: new Date(),                        changeFrequency: 'daily',   priority: 0.7 },

    { url: `${siteUrl}/affiliates`,              lastModified: lastMod('/affiliates'),            changeFrequency: 'monthly', priority: 0.7 },
    { url: `${siteUrl}/about`,                   lastModified: lastMod('/about'),                 changeFrequency: 'monthly', priority: 0.6 },
    { url: `${siteUrl}/contact`,                 lastModified: lastMod('/contact'),               changeFrequency: 'monthly', priority: 0.5 },
    { url: `${siteUrl}/allowed-countries`,       lastModified: lastMod('/allowed-countries'),     changeFrequency: 'monthly', priority: 0.5 },
    { url: `${siteUrl}/legal/terms`,             lastModified: lastMod('/legal/terms'),           changeFrequency: 'yearly',  priority: 0.3 },
    { url: `${siteUrl}/legal/privacy`,           lastModified: lastMod('/legal/privacy'),         changeFrequency: 'yearly',  priority: 0.3 },
    { url: `${siteUrl}/legal/accessibility`,     lastModified: lastMod('/legal/accessibility'),   changeFrequency: 'yearly',  priority: 0.3 },
    { url: `${siteUrl}/legal/refund-policy`,     lastModified: lastMod('/legal/refund-policy'),   changeFrequency: 'yearly',  priority: 0.3 },

    { url: `${siteUrl}/legal/risk`,              lastModified: lastMod('/legal/risk'),            changeFrequency: 'yearly',  priority: 0.2 },
    { url: `${siteUrl}/legal/risk-disclosure`,   lastModified: lastMod('/legal/risk-disclosure'), changeFrequency: 'yearly',  priority: 0.3 },
    { url: `${siteUrl}/legal/trader-agreement`,  lastModified: lastMod('/legal/trader-agreement'),changeFrequency: 'yearly',  priority: 0.3 },
    { url: `${siteUrl}/legal/affiliate`,         lastModified: lastMod('/legal/affiliate'),       changeFrequency: 'yearly',  priority: 0.3 },
    { url: `${siteUrl}/legal/giveaway-rules`,    lastModified: lastMod('/legal/giveaway-rules'),  changeFrequency: 'yearly',  priority: 0.3 },
  ]
}
