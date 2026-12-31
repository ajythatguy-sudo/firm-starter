'use client'

import Link from 'next/link'
import { ACTIVE_PROMO, promoDiscountedPrice } from '@/lib/promo'
import { LOWEST_FULL_PRICE_USD } from '@/app/home-data'

export default function FinalCtaV2() {
  const promoLive = ACTIVE_PROMO.live
  const startPrice = promoLive
    ? promoDiscountedPrice(LOWEST_FULL_PRICE_USD)
    : LOWEST_FULL_PRICE_USD
  const ctaHref = promoLive
    ? `/accounts?style=standard&size=25k&ref=${ACTIVE_PROMO.code}`
    : '/accounts?style=standard&size=25k'

  return (
    <section
      className="relative overflow-hidden py-24 sm:py-28 px-5 sm:px-6"
      style={{ background: 'linear-gradient(135deg, #DC143C 0%, #8a0a25 100%)' }}
    >
      <div className="relative z-10 max-w-[860px] mx-auto text-center text-white">
        <h2 className="text-[34px] sm:text-[48px] font-extrabold tracking-tight leading-[1.08] mb-5">
          Stop renting accounts.{' '}
          <span className="block sm:inline" style={{ color: '#ffd1dc' }}>
            Start owning your edge.
          </span>
        </h2>
        <p className="text-[18px] text-white/85 max-w-[560px] mx-auto mb-9">
          Instant payouts. No daily loss limit. Funded in ~60 seconds.
          {promoLive && (
            <>
              {' '}
              Use code <strong className="font-bold text-white">{ACTIVE_PROMO.code}</strong> for{' '}
              {Math.round(ACTIVE_PROMO.rate * 100)}% off.
            </>
          )}
        </p>
        <Link
          href={ctaHref}
          className="inline-flex items-center justify-center gap-2.5 px-9 py-5 rounded-full text-[17px] font-extrabold no-underline transition-transform hover:-translate-y-0.5"
          style={{ background: '#fff', color: '#DC143C', boxShadow: '0 12px 36px rgba(0,0,0,0.25)' }}
        >
          Start Your Evaluation — From ${startPrice.toFixed(2)}
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
          </svg>
        </Link>
      </div>
    </section>
  )
}
