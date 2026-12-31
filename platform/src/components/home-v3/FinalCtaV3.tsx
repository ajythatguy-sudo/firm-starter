'use client'

import Link from 'next/link'
import { PRICING_TIERS } from '@/app/home-data'
import { ACTIVE_PROMO, promoDiscountedPrice } from '@/lib/promo'
import { SALES_DISABLED } from '@/lib/sales-shutdown'
import { useReveal } from './useReveal'

const TIER_50K = PRICING_TIERS.standard.find((t) => t.size === '50k')

function registerHref() {
  if (SALES_DISABLED) return '/v4-dashboard'
  return ACTIVE_PROMO.live ? `/register?ref=${ACTIVE_PROMO.code}` : '/register'
}

export default function FinalCtaV3() {
  const { ref, shown } = useReveal<HTMLDivElement>()

  const full = TIER_50K?.priceUsd
  const shownPrice =
    full != null && ACTIVE_PROMO.live ? promoDiscountedPrice(full) : full

  return (
    <section className="relative px-4 sm:px-6 py-20 sm:py-28">
      <div
        ref={ref}
        className={`relative max-w-[920px] mx-auto rv-armed ${shown ? 'rv-shown' : ''}`}
      >
        { }
        <div className="hv3-finalcta-glow" aria-hidden />

        <div className="rv-item hv3-card hv3-card-featured relative z-[1] px-6 py-12 sm:px-12 sm:py-16 text-center min-w-0">
          <span
            className="rv-item hv3-eyebrow justify-center"
            style={{ ['--rv-i' as string]: 0 }}
          >
            {SALES_DISABLED ? 'Try the dashboard' : 'Get funded'}
          </span>

          <h2
            className="rv-item hv3-display mx-auto mt-5 max-w-[640px] text-[36px] sm:text-[52px] leading-[1.02]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            {SALES_DISABLED ? (
              <>Explore a <span className="hv3-gradient-text">sample account</span></>
            ) : (
              <>Ready to <span className="hv3-gradient-text">Start Trading?</span></>
            )}
          </h2>

          <p
            className="rv-item mx-auto mt-5 max-w-[480px] text-[16px] sm:text-[18px] leading-relaxed text-white/65"
            style={{ ['--rv-i' as string]: 2 }}
          >
            {SALES_DISABLED
              ? 'Review a simulated trade history, monitor the drawdown floor and explore a sample payout cycle.'
              : 'Prove your edge on a simulated account, get funded, and keep 90% of what you make. No daily loss limit. Instant payouts.'}
          </p>

          <div
            className="rv-item mt-9 flex flex-col items-center gap-4"
            style={{ ['--rv-i' as string]: 3 }}
          >
            <Link
              href={registerHref()}
              className="hv3-btn hv3-btn-primary !px-9 !py-4 !text-[16px] outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
            >
              {SALES_DISABLED ? 'Open demo →' : 'Start Evaluation →'}
            </Link>

            {!SALES_DISABLED && full != null && shownPrice != null && (
              <p className="text-[13.5px] text-white/55">
                $50K evaluation from{' '}
                {ACTIVE_PROMO.live && (
                  <span className="hv3-mono text-white/35 line-through">
                    ${full}
                  </span>
                )}{' '}
                <span className="hv3-mono font-bold text-white">
                  ${shownPrice.toFixed(0)}
                </span>
                {ACTIVE_PROMO.live && (
                  <>
                    {' '}with code{' '}
                    <span className="hv3-mono font-bold text-white">
                      {ACTIVE_PROMO.code}
                    </span>
                  </>
                )}
              </p>
            )}
          </div>
        </div>
      </div>

      <style jsx>{`
        .hv3-finalcta-glow {
          position: absolute;
          inset: -10% -6% -30% -6%;
          z-index: 0;
          pointer-events: none;
          border-radius: 36px;
          background: radial-gradient(
            60% 70% at 50% 60%,
            rgba(220, 20, 60, 0.32),
            rgba(196, 30, 30, 0.1) 46%,
            transparent 72%
          );
          filter: blur(46px);
          opacity: 0.9;
          will-change: transform, opacity;
          animation: hv3FinalGlow 8s ease-in-out infinite;
        }
        @keyframes hv3FinalGlow {
          0%,
          100% {
            transform: scale(1);
            opacity: 0.78;
          }
          50% {
            transform: scale(1.06);
            opacity: 1;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .hv3-finalcta-glow {
            animation: none !important;
          }
        }
      `}</style>
    </section>
  )
}
