import { BRAND } from '@/config/brand'
import Link from 'next/link'
import type { Metadata } from 'next'
import { ALLOWED_COUNTRIES, BLOCKED_COUNTRIES } from '@/lib/countries'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FooterV3 from '@/components/home-v3/FooterV3'

import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'

import './allowed-countries-skin.css'

export const metadata: Metadata = {
  title: `Allowed Countries — Where ${BRAND.name} Operates`,
  description:
    'Full list of supported countries. We accept traders from every country Authorize.net + Volumetrica support that isn\'t under active US OFAC sanctions.',
  alternates: { canonical: '/allowed-countries' },
}

export const dynamic = 'force-static'

export default function AllowedCountriesPage() {
  return (
    <div className="hv4-skin hv4-page">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLdScript(
          breadcrumbJsonLd([
            { name: 'Home', url: '/' },
            { name: 'Allowed Countries', url: '/allowed-countries' },
          ]),
        )}
      />

      {
 }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        {

 }
        <HomeNavV3 />

        <main className="ac-skin pt-28 sm:pt-32 pb-16 px-6">
        <div className="max-w-5xl mx-auto">
          { }
          <div className="text-center mb-12">
            <h1 className="text-4xl sm:text-5xl font-black mb-4 text-slate-900">Allowed Countries</h1>
            <p className="text-lg text-slate-600 max-w-3xl mx-auto">
              {BRAND.name} accepts traders from every country supported by Authorize.net (our card processor) and Volumetrica (our trading platform), excluding only those subject to active US OFAC sanctions. {ALLOWED_COUNTRIES.length} countries listed below.
            </p>
          </div>

          { }
          <section className="mb-12">
            <div className="glass-strong p-8 rounded-2xl">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-emerald-500 to-emerald-600 text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">✓</span>
                Eligible
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-2">
                {ALLOWED_COUNTRIES.map((c) => (
                  <div key={c} className="text-sm text-slate-700 py-1">{c}</div>
                ))}
              </div>
            </div>
          </section>

          { }
          <section className="mb-12">
            <div className="glass-strong p-8 rounded-2xl">
              <h2 className="text-2xl font-bold mb-6 flex items-center gap-3">
                <span className="w-10 h-10 bg-gradient-to-br from-red-500 to-red-600 text-white rounded-xl flex items-center justify-center text-lg font-bold shadow-lg">×</span>
                Currently Excluded
              </h2>
              <p className="text-sm text-slate-600 mb-4">
                We&apos;re unable to onboard residents of countries under active US OFAC comprehensive sanctions:
              </p>
              <ul className="text-sm text-slate-700 space-y-1.5">
                {BLOCKED_COUNTRIES.map((c) => (
                  <li key={c}>— {c}</li>
                ))}
                <li className="pt-2 text-slate-500 italic">
                  — Crimea, Donetsk, and Luhansk regions of Ukraine (residents of Ukraine outside these regions are eligible)
                </li>
              </ul>
              <p className="text-xs text-slate-500 mt-4">
                If sanctions change, this list updates automatically. If your country is not listed and you believe it should be, contact{' '}
                <a href={`mailto:${BRAND.support}`} className="text-red-600 hover:underline">{BRAND.support}</a>.
              </p>
            </div>
          </section>

          { }
          <div className="text-center">
            <Link
              href="/register"
              className="inline-flex items-center gap-2 bg-gradient-to-r from-[#DC143C] to-[#B91C1C] text-white no-underline font-bold text-base px-8 py-4 rounded-xl shadow-lg transition-all duration-300 hover:scale-105"
            >
              Get Started
            </Link>
          </div>
        </div>
      </main>

        <FooterV3 />
      </div>
    </div>
  )
}
