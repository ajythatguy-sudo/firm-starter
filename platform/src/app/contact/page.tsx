import { BRAND } from '@/config/brand'
import Link from 'next/link'

import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FooterV3 from '@/components/home-v3/FooterV3'

import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'

export const dynamic = 'force-static'

const CARD =
  'block rounded-2xl border border-white/10 bg-white/[0.03] p-6 transition hover:border-white/20 hover:bg-white/[0.05]'

export default function ContactPage() {
  return (
    <div className="hv4-skin hv4-page">
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        <HomeNavV3 />

        <main className="mx-auto max-w-3xl px-4 sm:px-6 py-16 sm:py-24 text-white/70">
          <p className="hv3-mono text-[11px] uppercase tracking-[0.2em] text-[#ff6b81]">
            Contact
          </p>
          <h1 className="mt-4 text-4xl font-bold text-white">How can we help?</h1>
          <p className="mt-6">Include your account reference and a short description. Never send a password, identity document or payment details by email.</p>
          <div className="mt-7 flex flex-wrap gap-5 text-white">
            <a className="underline" href={`mailto:${BRAND.support}`}>{BRAND.support}</a>
            {BRAND.community !== '/contact' && <a className="underline" href={BRAND.community}>Community</a>}
          </div>
          <div className="mt-10 flex flex-wrap gap-5 text-white">
            <Link className="underline" href="/rules">Trading rules</Link>
            <Link className="underline" href="/legal/refund-policy">Refund policy</Link>
            <Link className="underline" href="/allowed-countries">Country eligibility</Link>
          </div>
        </main>

        <FooterV3 />
      </div>
    </div>
  )
}
