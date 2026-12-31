'use client'

import Link from 'next/link'
import { ACTIVE_PROMO, promoDiscountedPrice } from '@/lib/promo'
import { HERO, LOWEST_FULL_PRICE_USD } from '@/app/home-data'
import RecentPayoutsTicker from '@/components/RecentPayoutsTicker'

export default function HeroV2() {
  const promoLive = ACTIVE_PROMO.live

  const startPrice = promoLive
    ? promoDiscountedPrice(LOWEST_FULL_PRICE_USD)
    : LOWEST_FULL_PRICE_USD

  const ctaHref = promoLive
    ? `/accounts?style=standard&size=25k&ref=${ACTIVE_PROMO.code}`
    : '/accounts?style=standard&size=25k'

  return (
    <section className="relative overflow-hidden pt-32 sm:pt-36 lg:pt-40 pb-12 sm:pb-16 px-5 sm:px-6">
      <div className="max-w-[1240px] mx-auto">
        <div className="max-w-[680px] animate-fade-up">
          { }
          <div className="inline-flex items-center gap-2 mb-6 px-3.5 py-1.5 rounded-full text-[13px] font-semibold bg-[#DC143C]/[0.08] border border-[#DC143C]/20 text-[#B91C1C]">
            <span className="w-[7px] h-[7px] rounded-full bg-[#10B981] animate-pulse" style={{ boxShadow: '0 0 8px #10B981' }} />
            {HERO.pillText}
          </div>

          { }
          <h1 className="text-[40px] sm:text-[56px] lg:text-[64px] font-extrabold leading-[1.02] tracking-tight mb-6" style={{ color: '#0a0a0c' }}>
            {HERO.headlineLines.map((line, i) => (
              <span key={i} className="block">
                {'text' in line ? (
                  line.text
                ) : (
                  <>
                    {line.lead}
                    <span className="gradient-text">{line.accent}</span>
                    {line.trail}
                  </>
                )}
              </span>
            ))}
          </h1>

          { }
          <div className="grid gap-2.5 mb-8 max-w-[540px]">
            {HERO.bullets.map((b) => (
              <div key={b.strong} className="flex items-start gap-2.5 text-[15px]" style={{ color: '#1f1f24' }}>
                <span className="mt-0.5 flex items-center justify-center w-[22px] h-[22px] shrink-0 rounded-full text-[13px] font-black bg-[#DC143C]/[0.08] text-[#DC143C]">
                  ✓
                </span>
                <span>
                  <strong className="font-bold text-black">{b.strong}</strong>
                  {b.rest}
                </span>
              </div>
            ))}
          </div>

          { }
          <div className="flex flex-wrap items-center gap-4 mb-7">
            <Link href={ctaHref} className="btn-pill text-[17px] px-8 py-4 no-underline">
              Start From ${startPrice.toFixed(2)}
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
              </svg>
            </Link>
          </div>

          { }
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 pt-5 border-t border-black/10 text-[13px] text-black/55">
            <span className="inline-flex items-center gap-1.5">
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-[#DC143C]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
              <strong className="font-bold text-black">Instant</strong>&nbsp;payouts
            </span>
            <span className="w-[3px] h-[3px] rounded-full bg-black/20" />
            <span className="inline-flex items-center gap-1.5">
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-[#DC143C]" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
              Powered by&nbsp;<strong className="font-bold text-black">DXFeed</strong>
            </span>
          </div>
        </div>

        {
 }
        <div className="relative left-1/2 right-1/2 -translate-x-1/2 w-screen mt-8 sm:mt-10">
          <RecentPayoutsTicker />
        </div>

        <p className="mt-5 text-[12px] italic text-black/40 max-w-[540px]">{HERO.disclaimer}</p>
      </div>
    </section>
  )
}
