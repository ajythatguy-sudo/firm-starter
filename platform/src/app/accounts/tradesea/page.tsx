'use client'

import { BRAND } from '@/config/brand'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import SiteHeader from '@/components/SiteHeader'
import {
  getTradeseaStandardEvalPrice,
  standardBasePriceUsd,
  tradeseaPremiumNote,
  TRADESEA_PREMIUM_PEERS,
  type TradeseaSizeKey,
} from '@/lib/tradesea-pricing'
import {
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchImpression,
} from '@/lib/tradesea-launch-funnel-client'
import { joinTradeseaWaitlist } from '@/lib/tradesea-waitlist-client'

interface TradeseaTier {
  size: string
  sizeKey: TradeseaSizeKey
  description: string
  features: string[]
}

const TIER_FEATURES = [
  'Planned Rithmic-backed account experience',
  'Planned Tradesea web app access',
  'Planned use of published evaluation rules',
  'Planned 90% profit split on eligible payouts',
]

const TIERS: TradeseaTier[] = [
  { size: '$25K',  sizeKey: '25k',  description: 'Entry-size Rithmic plan', features: TIER_FEATURES },
  { size: '$50K',  sizeKey: '50k',  description: 'Mid-size Rithmic plan',  features: TIER_FEATURES },
  { size: '$100K', sizeKey: '100k', description: 'For serious traders',    features: TIER_FEATURES },
  { size: '$150K', sizeKey: '150k', description: 'Maximum buying power',   features: TIER_FEATURES },
]

const tierPrice = (sizeKey: TradeseaSizeKey): number =>
  getTradeseaStandardEvalPrice(sizeKey)?.priceUsd ?? 0

interface FAQ {
  q: string
  a: string
}

const FAQS: FAQ[] = [
  {
    q: 'What is Tradesea and how is it different from your standard accounts?',
    a: `Tradesea is our planned Rithmic-backed product line. It will use the Tradesea web app while retaining ${BRAND.name}'s published evaluation rules and 90/10 profit split. Final connectivity and operating details will be published before purchasing opens.`,
  },
  {
    q: 'Where will I trade?',
    a: 'Tradesea accounts are planned for the Tradesea web app. Any additional supported connections or platform compatibility will be confirmed in the product terms before purchasing opens.',
  },
  {
    q: "What's the evaluation process?",
    a: `The planned evaluation follows ${BRAND.name}’s published profit-target, drawdown, trading-day, and winning-day requirements. The final funded-transition terms will be published before any Tradesea plan is sold.`,
  },
  {
    q: 'How will payouts work?',
    a: 'Tradesea payouts will remain subject to eligibility, identity, and compliance review. Final processing details and timing will be published before purchasing opens; no payout-speed promise applies during Coming Soon.',
  },
  {
    q: 'When is Tradesea launching?',
    a: 'There is no public launch date yet. Select Notify Me and we will email you when purchasing opens and the final product terms are available.',
  },
]

export default function TradeseaPage() {
  const [waitlistEmail, setWaitlistEmail] = useState('')
  const [waitlistLoading, setWaitlistLoading] = useState(false)
  const [waitlistJoined, setWaitlistJoined] = useState(false)
  const [waitlistError, setWaitlistError] = useState('')
  const [openFaq, setOpenFaq] = useState<number | null>(0)

  useEffect(() => {
    trackTradeseaLaunchImpression('tradesea_landing')

    fetch('/api/auth/me')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (d?.user?.email) {
          setWaitlistEmail((current) => current || d.user.email)
        }
      })
      .catch(() => {})
  }, [])

  async function joinWaitlist(e: React.FormEvent) {
    e.preventDefault()
    if (waitlistLoading) return
    setWaitlistError('')
    if (!waitlistEmail.trim()) {
      setWaitlistError('Email required')
      return
    }
    setWaitlistLoading(true)
    try {
      const result = await joinTradeseaWaitlist({
        email: waitlistEmail,
        surface: 'tradesea_landing',
        metadata: { placement: 'waitlist_form' },
      })
      if (!result.ok) {
        setWaitlistError(result.error)
        return
      }
      setWaitlistJoined(true)
    } finally {
      setWaitlistLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-white to-slate-50">
      <SiteHeader />

      {
 }
      <div className="px-4 sm:px-6 max-w-6xl mx-auto -mt-2 mb-2 flex justify-end">
        <Link
          href="/accounts"
          className="text-xs sm:text-sm font-semibold text-slate-600 hover:text-slate-900 transition-colors"
        >
          ← Browse accounts
        </Link>
      </div>

      { }
      <section className="relative px-4 sm:px-6 pt-6 sm:pt-10 pb-12 sm:pb-16 max-w-6xl mx-auto overflow-hidden">
        <div className="absolute inset-x-0 -top-10 h-72 bg-gradient-to-br from-amber-100/40 via-orange-50/60 to-transparent rounded-full blur-3xl -z-10" />
        <div className="text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-amber-100 border border-amber-300 mb-6 shadow-sm">
            <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-widest text-amber-700">Coming Soon</span>
          </div>
          <h1 className="text-4xl sm:text-6xl md:text-7xl font-black text-slate-900 mb-5 leading-[1.02] tracking-tight">
            Tradesea
          </h1>
          <p className="text-lg sm:text-2xl text-slate-600 font-semibold mb-2">
            Rithmic-backed futures accounts.
          </p>
          <p className="text-base sm:text-lg text-slate-500 max-w-2xl mx-auto mb-8">
            A Rithmic-backed account experience in the Tradesea web app, with the same planned 90/10 profit split.
          </p>
          <a
            href="#waitlist"
            onClick={() =>
              trackTradeseaComingSoonClick('tradesea_landing', {
                placement: 'hero_cta',
              })
            }
            className="inline-flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-amber-500 to-orange-500 text-white font-bold rounded-xl shadow-lg shadow-amber-500/30 hover:scale-[1.02] transition-transform"
          >
            Notify Me
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
            </svg>
          </a>
        </div>
      </section>

      { }
      <section className="px-4 sm:px-6 mb-12 sm:mb-16 max-w-6xl mx-auto">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Infrastructure</div>
            <div className="text-2xl font-black text-slate-900 mb-1">Rithmic-backed</div>
            <p className="text-xs text-slate-500">The integration is being validated before any customer purchase opens.</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Trading access</div>
            <div className="text-2xl font-black text-slate-900 mb-1">Tradesea web app</div>
            <p className="text-xs text-slate-500">Final connection and compatibility details will be published before launch.</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Payout split</div>
            <div className="text-2xl font-black text-slate-900 mb-1">Planned 90 / 10</div>
            <p className="text-xs text-slate-500">The planned split matches standard accounts; final terms will be published before launch.</p>
          </div>
        </div>
      </section>

      { }
      <section id="pricing" className="px-4 sm:px-6 mb-16 sm:mb-20 max-w-6xl mx-auto">
        <div className="text-center mb-10">
          <h2 className="text-3xl sm:text-4xl font-black text-slate-900 mb-2">Preview planned sizes</h2>
          <p className="text-slate-500">Each planned tier uses the same proposed feature set. Final product terms will be published before checkout opens.</p>
          {
 }
          <p className="mt-4 inline-flex flex-col sm:flex-row items-center gap-1 sm:gap-2 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs sm:text-sm font-semibold">
            <span>{tradeseaPremiumNote()}.</span>
            <span className="font-normal text-amber-700">
              Rithmic charges us per user and per account; {TRADESEA_PREMIUM_PEERS} do not.
            </span>
          </p>
        </div>

        <div className="grid gap-4 sm:gap-6 max-w-6xl mx-auto sm:grid-cols-2 lg:grid-cols-4">
          {TIERS.map(tier => (
            <div
              key={tier.size}
              className="relative bg-white rounded-2xl p-6 sm:p-7 border-2 border-slate-200 transition-all hover:shadow-xl hover:-translate-y-1"
            >
              <div className="text-center mb-5">
                <h3 className="text-lg font-bold text-slate-900 mb-1">{tier.size} Tradesea</h3>
                <div className="text-4xl font-black text-[#DC143C] mb-1 leading-none">
                  ${tierPrice(tier.sizeKey)}
                </div>
                {
 }
                <p className="text-[11px] font-semibold text-amber-700 mt-1.5">
                  ${standardBasePriceUsd(tier.sizeKey)} on {TRADESEA_PREMIUM_PEERS} · +$
                  {tierPrice(tier.sizeKey) - standardBasePriceUsd(tier.sizeKey)} platform fee
                </p>
                <p className="text-xs text-slate-500 mt-1">{tier.description}</p>
              </div>
              <ul className="space-y-2 mb-6">
                {tier.features.map((f, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs text-slate-700">
                    <svg className="w-4 h-4 text-emerald-500 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-auto">
                <p className="mb-2 text-center text-[10px] font-bold uppercase tracking-[0.18em] text-amber-700">
                  Coming Soon
                </p>
                <a
                  href="#waitlist"
                  aria-label={`Notify me when the ${tier.size} Tradesea plan opens`}
                  onClick={() =>
                    trackTradeseaComingSoonClick('tradesea_landing', {
                      placement: 'pricing_cta',
                      accountSize: tier.sizeKey,
                    })
                  }
                  className="block w-full px-4 py-3 text-center font-bold rounded-xl text-sm transition-all bg-slate-900 hover:bg-slate-800 text-white"
                >
                  Notify Me
                </a>
              </div>
            </div>
          ))}
        </div>
      </section>

      { }
      <section className="px-4 sm:px-6 mb-16 sm:mb-20 max-w-5xl mx-auto">
        <div className="text-center mb-10">
          <h2 className="text-3xl sm:text-4xl font-black text-slate-900 mb-2">How it works</h2>
          <p className="text-slate-500">A preview of the planned Tradesea journey.</p>
        </div>
        <div className="grid sm:grid-cols-3 gap-6">
          {[
            { n: '1', title: 'Pick your plan', body: 'Compare all four canonical prices now. Purchasing remains closed while the integration is validated.' },
            { n: '2', title: 'Trade the evaluation', body: 'At launch, work toward the published profit target while respecting drawdown, trading-day, and winning-day requirements.' },
            { n: '3', title: 'Advance to funded', body: 'Funded-transition and payout-processing terms will be published before checkout opens, with no hidden launch-date or timing promise.' },
          ].map(step => (
            <div key={step.n} className="bg-white rounded-2xl border border-slate-200 p-6">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#DC143C] to-[#B91C1C] text-white flex items-center justify-center font-black text-lg shadow-md shadow-red-500/30 mb-4">
                {step.n}
              </div>
              <h3 className="font-bold text-slate-900 mb-1.5">{step.title}</h3>
              <p className="text-sm text-slate-600 leading-relaxed">{step.body}</p>
            </div>
          ))}
        </div>
      </section>

      { }
      <section className="px-4 sm:px-6 mb-16 sm:mb-20 max-w-3xl mx-auto">
        <div className="text-center mb-10">
          <h2 className="text-3xl sm:text-4xl font-black text-slate-900 mb-2">Questions</h2>
          <p className="text-slate-500">Common questions about Tradesea.</p>
        </div>
        <div className="space-y-3">
          {FAQS.map((faq, i) => (
            <div key={i} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <button
                onClick={() => setOpenFaq(openFaq === i ? null : i)}
                className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
              >
                <span className="font-semibold text-slate-900 text-sm sm:text-base">{faq.q}</span>
                <svg
                  className={`w-5 h-5 text-slate-400 flex-shrink-0 transition-transform ${openFaq === i ? 'rotate-180' : ''}`}
                  fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {openFaq === i && (
                <div className="px-5 pb-4 text-sm text-slate-600 leading-relaxed">
                  {faq.a}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {
 }
      <section id="waitlist" className="px-4 sm:px-6 pb-20 max-w-3xl mx-auto">
          <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white rounded-2xl p-8 sm:p-12 text-center shadow-xl">
            <h2 className="text-3xl sm:text-4xl font-black mb-3">Be first in line</h2>
            <p className="text-slate-300 max-w-md mx-auto mb-7 text-sm sm:text-base">
              We&apos;ll email you when Tradesea purchasing opens and the final product terms are published.
            </p>
            {waitlistJoined ? (
              <div className="inline-flex items-center px-5 py-3 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 font-semibold">
                <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
                You're on the list. Watch your inbox.
              </div>
            ) : (
              <form onSubmit={joinWaitlist} className="flex flex-col sm:flex-row gap-2 max-w-md mx-auto">
                <input
                  type="email"
                  value={waitlistEmail}
                  onChange={(e) => setWaitlistEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  required
                  disabled={waitlistLoading}
                  className="flex-1 px-4 py-3 rounded-xl bg-white/10 border border-white/20 text-white placeholder:text-white/40 focus:outline-none focus:border-amber-400 focus:bg-white/15 text-sm"
                />
                <button
                  type="submit"
                  disabled={waitlistLoading || !waitlistEmail.trim()}
                  className="px-6 py-3 bg-gradient-to-r from-amber-500 to-orange-500 text-white font-bold rounded-xl shadow-lg disabled:opacity-50 disabled:cursor-not-allowed hover:scale-[1.02] transition-transform text-sm whitespace-nowrap"
                >
                  {waitlistLoading ? 'Joining…' : 'Notify Me'}
                </button>
              </form>
            )}
            {waitlistError && (
              <p className="text-rose-300 text-xs mt-3">{waitlistError}</p>
            )}
            {!waitlistJoined && (
              <p className="mt-3 text-[11px] leading-relaxed text-slate-400">
                By joining, you agree to receive TradeSea availability and final-terms
                updates from {BRAND.name}. You can unsubscribe at any time.
              </p>
            )}
          </div>
      </section>

      { }
      <footer className="border-t border-slate-200 py-8">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-gradient-to-br from-[#DC143C] to-[#B91C1C] flex items-center justify-center text-white font-black text-[10px]">R</div>
            <span>{BRAND.name}</span>
          </div>
          <div className="flex items-center gap-4">
            <Link href="/accounts" className="hover:text-slate-700 transition-colors">Browse accounts</Link>
            <Link href="/legal/trader-agreement" className="hover:text-slate-700 transition-colors">Trader agreement</Link>
            <a href={`mailto:${BRAND.support}`} className="hover:text-slate-700 transition-colors">Support</a>
          </div>
        </div>
      </footer>
    </div>
  )
}
