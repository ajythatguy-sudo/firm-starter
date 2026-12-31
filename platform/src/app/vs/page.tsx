import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'
import Link from 'next/link'
import { COMPETITORS, PILOT_FACTS } from './_data'
import SiteHeader from '@/components/SiteHeader'

export const dynamic = 'force-static'
export const revalidate = 86400

export const metadata: Metadata = {
  title: `Best Futures Prop Firm 2026 — ${BRAND.name} vs Topstep, Apex, Tradeify, FundedNext`,
  description:
    `The honest 2026 prop firm comparison. Side-by-side breakdowns of ${BRAND.name} vs Topstep, Apex Trader Funding, Tradeify, FundedNext, and Lucid Trading — pricing, profit split, drawdown, payouts, platforms.`,
  alternates: { canonical: `${BRAND.siteUrl}/vs` },
  openGraph: {
    title: `Best Futures Prop Firm 2026 — ${BRAND.name} vs Topstep, Apex, Tradeify, FundedNext`,
    description:
      `Side-by-side breakdown of ${BRAND.name} against the top futures prop firms. Pricing, profit split, drawdown rules, payout terms.`,
    url: `${BRAND.siteUrl}/vs`,
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: `Best Futures Prop Firm 2026 — ${BRAND.name} vs the field`,
    description: `Honest side-by-side comparison: ${BRAND.name} vs Topstep, Apex, Tradeify, FundedNext, Lucid Trading.`,
  },
}

export default function CompareHubPage() {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${BRAND.siteUrl}/` },
          { '@type': 'ListItem', position: 2, name: 'Prop Firm Comparison', item: `${BRAND.siteUrl}/vs` },
        ],
      },
      {
        '@type': 'CollectionPage',
        '@id': `${BRAND.siteUrl}/vs#collection`,
        name: '2026 Futures Prop Firm Comparison',
        description:
          `Side-by-side comparison of ${BRAND.name} vs every major futures prop firm — Topstep, Apex Trader Funding, Tradeify, FundedNext, Lucid Trading.`,
        mainEntity: {
          '@type': 'ItemList',
          itemListElement: COMPETITORS.map((c, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            url: `${BRAND.siteUrl}/vs/${c.slug}`,
            name: `${BRAND.name} vs ${c.name}`,
          })),
        },
      },
    ],
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50 to-gray-50">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <SiteHeader />

      <main className="pt-6 sm:pt-10 pb-16 px-4 sm:px-6">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-10">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#DC143C]/10 border border-[#DC143C]/20 mb-4">
              <span className="text-xs font-bold tracking-wider text-[#DC143C] uppercase">2026 Comparison</span>
            </div>
            <h1 className="text-3xl sm:text-5xl font-black mb-4 text-slate-900 tracking-tight">
              The honest futures prop firm comparison
            </h1>
            <p className="text-base sm:text-lg text-slate-600 max-w-2xl mx-auto">
              How {BRAND.name} stacks up against every major futures prop firm — pricing, profit split, drawdown rules, and payout terms, no marketing fluff.
            </p>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-12">
            {COMPETITORS.map((c) => (
              <Link
                key={c.slug}
                href={`/vs/${c.slug}`}
                className="glass-strong rounded-2xl p-6 hover:scale-[1.02] transition-all border border-slate-200/40 hover:border-[#DC143C]/40 hover:shadow-xl"
              >
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">{BRAND.name} vs</div>
                <div className="text-xl font-black text-slate-900 mb-3">{c.name}</div>
                <div className="text-xs text-slate-600 line-clamp-3">{c.wherePilotWins.split('.')[0]}.</div>
                <div className="text-xs font-bold text-[#DC143C] mt-4">See the comparison →</div>
              </Link>
            ))}
          </div>

          { }
          <section className="glass-strong rounded-2xl p-6 sm:p-8 mb-12">
            <h2 className="text-2xl sm:text-3xl font-black mb-4 text-slate-900">Why traders pick {BRAND.name} in 2026</h2>
            <div className="space-y-4 text-sm sm:text-base text-slate-700 leading-relaxed">
              <p>
                Most prop firms run on a monthly-subscription Trading Combine model. You pay every month until you pass, and the longer the eval takes, the more they make. {BRAND.name} charges <strong>once</strong> — from $79 for a 25K, $95 for a 50K, $190 for a 100K, $238 for a 150K (Electric). No subscription. No "we hope you don't pass" dynamic.
              </p>
              <p>
                The eval rules are also written for how futures traders actually trade. <strong>No daily loss limit</strong> — only the trailing drawdown applies. <strong>No overnight or weekend holds — flat by session close.</strong> <strong>1-day minimum to pass</strong> — if you hit your profit target on day one without breaching the trailing DD, you've passed. Most competitors keep daily-loss rules or multi-day minimums on at least some plans.
              </p>
              <p>
                Profit split is a flat <strong>90% to the trader, 10% to the firm</strong>. No threshold gates ("90% but only after $15K"), no consistency rules ("no day greater than 30% of total"), no scaling tiers. You earn 90% from the first dollar of your first payout.
              </p>
              <p>
                Payouts settle in 24-48 hours via ACH, US wire, or Wise (international). Caps are $2,000 per cycle. Public payout certificates and a live <Link href="/leaderboard" className="text-[#DC143C] underline">leaderboard</Link> back up the marketing claims.
              </p>
            </div>
          </section>

          <div className="glass-strong rounded-2xl p-6 sm:p-8 text-center">
            <h2 className="text-2xl sm:text-3xl font-black mb-3 text-slate-900">Start a {BRAND.name} evaluation</h2>
            <p className="text-sm text-slate-600 mb-6 max-w-xl mx-auto">
              {PILOT_FACTS.pricing}. Skip the eval entirely with Diesel (instant-funded) if you'd rather start funded today.
            </p>
            <Link
              href="/#pricing"
              className="inline-flex items-center gap-2 bg-gradient-to-r from-[#DC143C] to-[#B91C1C] text-white no-underline font-bold px-6 py-3 rounded-xl shadow-[0_8px_24px_rgba(220,20,60,0.35)] hover:scale-105 transition-all"
            >
              See Pricing
            </Link>
          </div>
        </div>
      </main>
    </div>
  )
}
