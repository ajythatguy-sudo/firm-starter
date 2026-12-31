'use client'

import Link from 'next/link'
import { HERO, PRICING_TIERS } from '@/app/home-data'
import { ACTIVE_PROMO, promoDiscountedPrice } from '@/lib/promo'
import { useCountUp } from '@/lib/useCountUp'
import RecentPayoutsTicker from '@/components/RecentPayoutsTicker'

const STRIP_TIERS = [...PRICING_TIERS.standard].sort((a, b) => a.accountSize - b.accountSize)

function priceHref(size: string) {
  return ACTIVE_PROMO.live
    ? `/accounts?style=standard&size=${size}&ref=${ACTIVE_PROMO.code}`
    : `/accounts?style=standard&size=${size}`
}

function trackSpotlight(e: React.MouseEvent<HTMLElement>) {
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`)
  el.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`)
}

function PriceCard({ label, size, priceUsd, i }: { label: string; size: string; priceUsd: number; i: number }) {
  const promoLive = ACTIVE_PROMO.live
  const shown = promoLive ? promoDiscountedPrice(priceUsd) : priceUsd
  return (
    <Link
      href={priceHref(size)}
      onMouseMove={trackSpotlight}
      className="hv3-card hv3-price-chip hv3-enter min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
      style={{ ['--e-i' as string]: 6 + i }}
      aria-label={`${label} account - start evaluation`}
    >
      <span className="hv3-figure tabular-nums text-[10.5px] font-semibold uppercase tracking-[0.06em] text-white/45">{label}</span>
      <span className="flex items-baseline gap-1.5">
        {promoLive && (
          <span className="hv3-figure tabular-nums text-[12px] text-white/30 line-through">${priceUsd}</span>
        )}
        <span className="hv3-figure tabular-nums text-[24px] font-bold tracking-[-0.02em]">
          ${shown.toFixed(0)}
        </span>
      </span>
    </Link>
  )
}

function CountStat({ value, decimals = 0 }: { value: number; decimals?: number }) {
  const v = useCountUp(value, 1100)
  return <span className="hv3-figure tabular-nums tracking-[-0.01em]">{v.toFixed(decimals)}</span>
}

function Stars({ rating }: { rating: number }) {

  const full = Math.floor(rating)
  const frac = rating - full
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden>
      {Array.from({ length: 5 }).map((_, i) => {
        const fill = i < full ? 1 : i === full ? frac : 0
        return (
          <span key={i} className="relative inline-block text-[15px] leading-none">
            <span className="text-white/20">★</span>
            <span
              className="absolute inset-0 overflow-hidden text-[#00b67a]"
              style={{ width: `${fill * 100}%` }}
            >
              ★
            </span>
          </span>
        )
      })}
    </span>
  )
}

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <span className="hv3-mono text-[10.5px] uppercase tracking-[0.16em] text-white/40">{k}</span>
      <span className="text-[15px] font-semibold text-white/90">{children}</span>
    </div>
  )
}

export default function HeroV3() {
  return (
    <section className="relative px-5 sm:px-6 pt-11 sm:pt-20 pb-14 sm:pb-24">
      <div className="max-w-[1180px] mx-auto min-w-0">

        { }
        <div className="text-center min-w-0">
          {
 }
          <div className="hv3-enter flex justify-center" style={{ ['--e-i' as string]: 0 }}>
            <span className="hv3-eyebrow">
              Futures prop firm · funded up to{' '}
              <span className="hv3-figure tabular-nums font-semibold tracking-[-0.01em] text-white/75">$150,000</span>
            </span>
          </div>

          {
 }
          <h1 className="hv3-display mt-4 sm:mt-5 text-[40px] leading-[1.04] sm:text-[58px] sm:leading-[1.02] lg:text-[68px] text-balance">
            <span className="hv3-enter block" style={{ ['--e-i' as string]: 1 }}>
              Where futures traders
            </span>
            <span className="hv3-enter block hv3-gradient-text" style={{ ['--e-i' as string]: 2 }}>
              become funded pros.
            </span>
          </h1>

          {
 }
          <p
            className="hv3-enter mt-5 sm:mt-6 mx-auto max-w-[340px] sm:max-w-[560px] text-[15px] sm:text-[18px] leading-relaxed text-white/65"
            style={{ ['--e-i' as string]: 3 }}
          >
            No daily loss limit. Pass in as little as 1 day, no minimum trading
            days, no consistency rule. Approved payouts hit your bank in minutes,
            not days.
          </p>

          {
 }
          <div
            className="hv3-enter mt-7 sm:mt-8 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3"
            style={{ ['--e-i' as string]: 4 }}
          >
            <Link
              href="/accounts"
              className="hv3-btn hv3-btn-primary w-full sm:w-auto min-h-[48px] outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
            >
              Start Evaluation →
            </Link>
            <Link
              href="/rules"
              className="hv3-btn hv3-btn-ghost w-full sm:w-auto min-h-[48px] outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
            >
              View Rules
            </Link>
          </div>

          {
 }
          <div className="mt-8 sm:mt-10 mx-auto max-w-[640px]">
            <div className="hv3-enter flex justify-center" style={{ ['--e-i' as string]: 5 }}>
              <span className="hv3-eyebrow">
                Pricing - standard evaluation
              </span>
            </div>
            <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {STRIP_TIERS.map((t, i) => (
                <PriceCard key={t.size} label={t.label} size={t.size} priceUsd={t.priceUsd} i={i} />
              ))}
            </div>
            {ACTIVE_PROMO.live && (
              <p
                className="hv3-enter mt-3 text-[13px] text-white/55"
                style={{ ['--e-i' as string]: 10 }}
              >
                <span className="hv3-figure tabular-nums font-bold tracking-[-0.01em] text-white">
                  {Math.round(ACTIVE_PROMO.rate * 100)}%
                </span>{' '}
                off with code{' '}
                <span className="hv3-mono font-bold text-white">{ACTIVE_PROMO.code}</span> at checkout
              </p>
            )}
          </div>
        </div>

        {

 }
        <aside
          className="hv3-enter hv3-live-panel hv3-card mx-auto mt-11 sm:mt-16 w-full max-w-[680px] min-w-0 overflow-hidden p-0 text-left"
          style={{ ['--e-i' as string]: 7 }}
          aria-label="Live activity"
        >
          {
 }
          <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-3.5 border-b border-white/10 bg-white/[0.015]">
            <div className="hv3-mono inline-flex items-center gap-2 text-[10.5px] uppercase tracking-[0.18em] text-white/45">
              <span className="hv3-live-dot" />
              Live activity
            </div>
          </div>

          { }
          <div className="px-5 sm:px-6 pt-1.5 pb-5 sm:pb-6">
            { }
            <div className="divide-y divide-white/6">
              <Fact k="Real-money split">
                <span className="hv3-figure tabular-nums tracking-[-0.01em]">90<span className="text-white/45">/</span>10</span>{' '}
                <span className="text-white/45 text-[13px] font-normal">to you</span>
              </Fact>
              <Fact k="Funded up to">
                <span className="hv3-figure tabular-nums tracking-[-0.01em]">$150,000</span>
              </Fact>
              <Fact k="Payout speed">
                Minutes <span className="text-white/45 text-[13px] font-normal">not days</span>
              </Fact>
              <Fact k="Min trading days">
                <span className="hv3-figure tabular-nums">0</span>
              </Fact>
            </div>

            {

 }
            <div className="hv3-ticker-shell mt-4">
              <div className="hv3-ticker-label">
                <span className="hv3-live-dot" />
                Recently approved payouts
              </div>
              <div className="hv3-ticker-body">
                <RecentPayoutsTicker />
              </div>
            </div>
          </div>
        </aside>
      </div>

      <p
        className="hv3-enter mt-7 sm:mt-8 text-center text-[12px] leading-relaxed text-white/35 max-w-[560px] mx-auto"
        style={{ ['--e-i' as string]: 11 }}
      >
        {HERO.disclaimer}
      </p>

      {

 }
      <style jsx>{`
        /* Premium DISPLAY figures — the prominent numbers (prices, rating,
           rule-stats) read as confident editorial numerals in the same
           Inter/display family as the headline the owner likes, NOT terminal
           mono. Explicitly inherit the family so we never fall back to
           .hv3-mono, and enable proper tabular + lining figures so columns of
           numbers stay aligned without the mechanical mono cadence. */
        .hv3-figure {
          font-family: inherit;
          font-feature-settings: 'tnum' 1, 'lnum' 1, 'ss01' 1;
          font-variant-numeric: tabular-nums lining-nums;
          letter-spacing: -0.01em;
        }

        /* A touch more smooth entrance: the prominent figures lift in with a
           gentler, slightly slower settle than the global reveal, so the
           numbers feel like they "land" rather than snap. GPU-only props. */
        .hv3-price-chip .hv3-figure {
          animation: hv3FigureRise var(--hv3-reveal-dur, 0.72s)
            cubic-bezier(0.16, 1, 0.3, 1) both;
          animation-delay: 80ms;
          will-change: transform, opacity;
        }
        @keyframes hv3FigureRise {
          from {
            opacity: 0;
            transform: translate3d(0, 6px, 0);
          }
          to {
            opacity: 1;
            transform: translate3d(0, 0, 0);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .hv3-price-chip .hv3-figure {
            animation: none !important;
            opacity: 1 !important;
            transform: none !important;
            will-change: auto;
          }
        }

        .hv3-live-panel {
          position: relative;
        }
        .hv3-live-panel::before {
          content: '';
          position: absolute;
          top: 0;
          left: 18%;
          right: 18%;
          height: 1px;
          background: linear-gradient(
            90deg,
            transparent,
            rgba(220, 20, 60, 0.55),
            transparent
          );
          pointer-events: none;
          z-index: 2;
        }
        @media (max-width: 640px) {
          .hv3-live-panel::before {
            left: 24%;
            right: 24%;
          }
        }
      `}</style>
    </section>
  )
}
