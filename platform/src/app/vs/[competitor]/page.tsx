import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { COMPETITORS, getAllCompetitorSlugs, getCompetitorBySlug, PILOT_FACTS } from '../_data'
import SiteHeader from '@/components/SiteHeader'

export const dynamic = 'force-static'
export const revalidate = 86400

export function generateStaticParams() {
  return getAllCompetitorSlugs().map(competitor => ({ competitor }))
}

export function generateMetadata(
  { params }: { params: { competitor: string } },
): Metadata {
  const c = getCompetitorBySlug(params.competitor)
  if (!c) return {}
  const title = `${BRAND.name} vs ${c.name} — Futures Prop Firm Comparison (2026)`
  const description =
    `${c.name} vs ${BRAND.name}: side-by-side comparison of pricing, profit split, drawdown rules, ` +
    `payout speed and platforms. ${c.wherePilotWins.split('.')[0]}.`
  const url = `${BRAND.siteUrl}/vs/${c.slug}`
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      type: 'article',
    },
    twitter: { card: 'summary_large_image', title, description },
  }
}

export default function VersusPage({ params }: { params: { competitor: string } }) {
  const c = getCompetitorBySlug(params.competitor)
  if (!c) notFound()

  const url = `${BRAND.siteUrl}/vs/${c.slug}`
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${BRAND.siteUrl}/` },
          { '@type': 'ListItem', position: 2, name: 'Prop Firm Comparison', item: `${BRAND.siteUrl}/vs` },
          { '@type': 'ListItem', position: 3, name: `${BRAND.name} vs ${c.name}`, item: url },
        ],
      },
      {
        '@type': 'Article',
        headline: `${BRAND.name} vs ${c.name} — Futures Prop Firm Comparison (2026)`,
        description: `Side-by-side comparison of ${BRAND.name} and ${c.name}. Pricing, profit split, drawdown, payout terms.`,
        author: { '@type': 'Organization', name: BRAND.name },
        publisher: { '@type': 'Organization', name: BRAND.name },
        datePublished: '2026-05-19',
        dateModified: '2026-05-19',
        mainEntityOfPage: { '@type': 'WebPage', '@id': url },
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
          { }
          <div className="text-xs text-slate-500 mb-3">
            <Link href="/" className="hover:text-slate-700">Home</Link>
            <span className="mx-2">/</span>
            <Link href="/vs" className="hover:text-slate-700">Compare</Link>
            <span className="mx-2">/</span>
            <span className="text-slate-700">{BRAND.name} vs {c.name}</span>
          </div>

          <div className="mb-8 sm:mb-12">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#DC143C]/10 border border-[#DC143C]/20 mb-4">
              <span className="text-xs font-bold tracking-wider text-[#DC143C] uppercase">2026 Prop Firm Comparison</span>
            </div>
            <h1 className="text-3xl sm:text-5xl font-black mb-4 text-slate-900 tracking-tight">
              {BRAND.name} vs {c.name}
            </h1>
            <p className="text-base sm:text-lg text-slate-600 max-w-3xl">
              Looking for {c.searchIntent}? Here's how {BRAND.name} stacks up against {c.name} on the parameters that actually move money — pricing, profit split, drawdown rules, and payout terms.
            </p>
          </div>

          { }
          <div className="grid sm:grid-cols-2 gap-4 mb-12">
            <div className="glass-strong rounded-2xl p-6 border-2 border-emerald-500/30">
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-700 mb-2">Where {BRAND.name} wins</div>
              <p className="text-sm text-slate-800 leading-relaxed">{c.wherePilotWins}</p>
            </div>
            <div className="glass-strong rounded-2xl p-6 border border-slate-300/40">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">Where {c.name} wins</div>
              <p className="text-sm text-slate-800 leading-relaxed">{c.whereTheyWin}</p>
            </div>
          </div>

          { }
          <div className="glass-strong rounded-2xl overflow-hidden shadow-xl mb-12">
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[640px]">
                <thead>
                  <tr className="bg-white/50 border-b-2 border-black/10">
                    <th className="py-4 px-4 sm:px-6 text-left font-bold text-slate-800 w-1/3">Feature</th>
                    <th className="py-4 px-4 sm:px-6 text-left font-bold text-[#DC143C]">{BRAND.name}</th>
                    <th className="py-4 px-4 sm:px-6 text-left font-bold text-slate-700">{c.name}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/8">
                  {c.rows.map((row) => (
                    <tr key={row.label} className="hover:bg-white/30">
                      <td className="py-4 px-4 sm:px-6 font-semibold text-slate-700 align-top">{row.label}</td>
                      <td className="py-4 px-4 sm:px-6 text-slate-900 align-top">{row.pilot}</td>
                      <td className="py-4 px-4 sm:px-6 text-slate-700 align-top">{row.competitor}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          { }
          <div className="glass-strong rounded-2xl p-6 sm:p-8 text-center mb-12">
            <h2 className="text-2xl sm:text-3xl font-black mb-3 text-slate-900">Ready to switch?</h2>
            <p className="text-sm text-slate-600 mb-6 max-w-xl mx-auto">
              {BRAND.name} accounts start at $79 one-time — no monthly subscription, no consistency-rule traps, no daily loss limit, no overnight or weekend holds (flat by session close).
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <Link
                href="/#pricing"
                className="inline-flex items-center justify-center gap-2 bg-gradient-to-r from-[#DC143C] to-[#B91C1C] text-white no-underline font-bold px-6 py-3 rounded-xl shadow-[0_8px_24px_rgba(220,20,60,0.35)] hover:scale-105 transition-all"
              >
                See {BRAND.name} Pricing
              </Link>
              <Link
                href="/rules"
                className="inline-flex items-center justify-center gap-2 bg-white text-slate-900 no-underline font-bold px-6 py-3 rounded-xl border-2 border-slate-200 hover:border-slate-300 transition-all"
              >
                Read the Rules
              </Link>
              <Link
                href="/leaderboard"
                className="inline-flex items-center justify-center gap-2 bg-white text-slate-900 no-underline font-bold px-6 py-3 rounded-xl border-2 border-slate-200 hover:border-slate-300 transition-all"
              >
                View Leaderboard
              </Link>
            </div>
          </div>

          { }
          <div className="mb-8">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 mb-3">Compare against other prop firms</h3>
            <div className="flex flex-wrap gap-2">
              {COMPETITORS.filter(other => other.slug !== c.slug).map((other) => (
                <Link
                  key={other.slug}
                  href={`/vs/${other.slug}`}
                  className="px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:border-[#DC143C]/50 hover:text-[#DC143C] transition-all"
                >
                  {BRAND.name} vs {other.name} →
                </Link>
              ))}
            </div>
          </div>

          { }
          <details className="bg-white/50 rounded-xl p-4 text-xs text-slate-600">
            <summary className="cursor-pointer font-semibold text-slate-700">{BRAND.name} at a glance</summary>
            <dl className="mt-3 grid sm:grid-cols-2 gap-2">
              {Object.entries(PILOT_FACTS).map(([k, v]) => (
                <div key={k} className="flex gap-2">
                  <dt className="font-semibold text-slate-700 capitalize min-w-[120px]">{k.replace(/([A-Z])/g, ' $1').trim()}:</dt>
                  <dd className="text-slate-600">{v}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      </main>
    </div>
  )
}
