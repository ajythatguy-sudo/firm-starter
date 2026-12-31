import { BRAND } from '@/config/brand'
import Link from 'next/link'

import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FooterV3 from '@/components/home-v3/FooterV3'

import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'

export const dynamic = 'force-static'

export default function AboutPage() {
  return (
    <div className="hv4-skin hv4-page">
      { }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        <HomeNavV3 />

        <main className="mx-auto max-w-3xl px-4 sm:px-6 py-16 sm:py-24 text-white/70">
          <p className="hv3-mono text-[11px] uppercase tracking-[0.2em] text-[#ff6b81]">
            About us
          </p>
          <h1 className="mt-4 text-4xl font-bold text-white">{BRAND.name}</h1>
          <p className="mt-6 text-lg">
            Explore a simulated futures evaluation from signup through the first payout request.
            Sample balances show buying power for simulated trading. They cannot be withdrawn as cash.
          </p>
          <h2 className="mt-10 text-xl text-white">How the evaluation works</h2>
          <p className="mt-2">Choose a plan, track your profit target and monitor your drawdown.
            Each plan has its own limits. Review the rules and costs before starting.</p>
          <h2 className="mt-10 text-xl text-white">Account review</h2>
          <p className="mt-2">The dashboard shows your activity and progress. A request may require
            identity checks and a review of your order history. Payouts are never guaranteed.</p>
          <div className="mt-10 flex flex-wrap gap-5 text-white">
            <Link className="underline" href="/rules">Trading rules</Link>
            <Link className="underline" href="/accounts">Compare accounts</Link>
            <Link className="underline" href="/contact">Support</Link>
          </div>
        </main>

        <FooterV3 />
      </div>
    </div>
  )
}
