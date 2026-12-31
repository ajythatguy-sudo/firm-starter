'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { ACTIVE_PROMO, promoDiscountedPrice } from '@/lib/promo'
import {
  PRICING_TIERS,
  BILLING_DESCRIPTIONS,
  ACTIVATION_FEE_LABEL,
  type BillingStyle,
  type PricingTier,
} from '@/app/home-data'
import {
  TRADESEA_STANDARD_EVAL_PRICING,
  tradeseaPremiumNote,
} from '@/lib/tradesea-pricing'
import { isTradeseaCheckedInComingSoon } from '@/lib/tradesea-flags'
import {
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchImpression,
} from '@/lib/tradesea-launch-funnel-client'
import { TRADESEA_WAITLIST_HREF } from '@/lib/tradesea-public-intent'
import { buildCustomerCheckoutHandoffUrl } from '@/lib/checkout-handoff-url'
import { useReveal } from '@/components/home-v3/useReveal'

const BILLING_STYLES: BillingStyle[] = ['standard', 'activation', 'instant']

const BILLING_LABEL: Record<BillingStyle, string> = {
  standard: 'Standard',
  activation: 'Activation',
  instant: 'Instant',
}

const TRADESEA_TIER_CARDS: PricingTier[] = TRADESEA_STANDARD_EVAL_PRICING.map(
  (entry) => {
    const standardTier = PRICING_TIERS.standard.find(
      (tier) => tier.size === entry.sizeKey,
    )
    if (!standardTier) {
      throw new Error(`Missing standard pricing tier for TradeSea ${entry.sizeKey}`)
    }
    return { ...standardTier, priceUsd: entry.priceUsd }
  },
)

export default function PricingV2({
  provider,
  setProvider,
  billingStyle,
  setBillingStyle,
  refCode,
}: {
  provider: 'volumetrica' | 'tradesea'
  setProvider: (p: 'volumetrica' | 'tradesea') => void
  billingStyle: BillingStyle
  setBillingStyle: (b: BillingStyle) => void
  refCode: string
}) {
  const promoLive = ACTIVE_PROMO.live
  const tradeseaComingSoon = isTradeseaCheckedInComingSoon()
  const isTradesea = tradeseaComingSoon && provider === 'tradesea'
  const { ref, shown } = useReveal<HTMLElement>({
    rootMargin: '0px',
    threshold: 0.1,
  })
  useEffect(() => {
    if (!shown || !tradeseaComingSoon) return
    trackTradeseaLaunchImpression('home_v2_pricing', {
      placement: 'platform_option',
    })
  }, [shown, tradeseaComingSoon])

  const effectiveRef = refCode || (promoLive ? ACTIVE_PROMO.code : '')

  const tiers = isTradesea ? TRADESEA_TIER_CARDS : PRICING_TIERS[billingStyle]
  const desc = isTradesea
    ? {
        strong: 'Standard evaluation preview:',
        rest: ' Purchasing remains closed while the TradeSea integration and final product terms are validated.',
      }
    : BILLING_DESCRIPTIONS[billingStyle]

  const accent = isTradesea ? 'var(--accent-amber)' : '#DC143C'

  return (
    <section ref={ref} id="pricing" className="py-20 sm:py-24 px-5 sm:px-6 bg-[#f4f4f7]">
      <div className="max-w-[1240px] mx-auto">
        { }
        <div className="text-center mb-6">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">Pricing</div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Built for traders.{' '}
            <span className="gradient-text">
              {isTradesea ? 'Tradesea, coming soon.' : 'Instant payouts.'}
            </span>
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">
            {isTradesea ? (
              <>
                Preview canonical standard-evaluation pricing. Purchasing is closed,
                and live promotions do not apply to TradeSea while it is Coming Soon.
              </>
            ) : promoLive ? (
              <>
                Use code <span className="font-bold text-black">{ACTIVE_PROMO.code}</span> for{' '}
                {Math.round(ACTIVE_PROMO.rate * 100)}% off. Pick your size and start trading in minutes.
              </>
            ) : (
              <>Pick your size and start trading in minutes.</>
            )}
          </p>
        </div>

        { }
        <div className="flex justify-center mb-6">
          <div className="inline-flex gap-1 p-1.5 rounded-2xl bg-white border border-black/10 shadow-sm">
            <button
              onClick={() => setProvider('volumetrica')}
              className={`inline-flex items-center gap-2.5 px-5 py-3 rounded-xl text-[15px] font-bold whitespace-nowrap transition-all ${
                provider === 'volumetrica' ? 'bg-[#DC143C] text-white' : 'text-black/55 hover:text-black'
              }`}
            >
              Volumetrica
              <span
                className={`text-[11px] font-extrabold uppercase tracking-wide px-2 py-0.5 rounded-full ${
                  provider === 'volumetrica' ? 'bg-white/20 text-white' : 'bg-[#16a34a]/10 text-[#16a34a]'
                }`}
              >
                Live
              </span>
            </button>
            {tradeseaComingSoon && (
              <button
                onClick={() => {
                  trackTradeseaComingSoonClick('home_v2_pricing', {
                    placement: 'platform_option',
                  })
                  setProvider('tradesea')
                }}
                className={`inline-flex items-center gap-2.5 px-5 py-3 rounded-xl text-[15px] font-bold whitespace-nowrap transition-all ${
                  provider === 'tradesea' ? 'bg-[#f59e0b] text-white' : 'text-black/55 hover:text-black'
                }`}
              >
                Tradesea
                <span
                  className={`text-[11px] font-extrabold uppercase tracking-wide px-2 py-0.5 rounded-full ${
                    provider === 'tradesea' ? 'bg-white/20 text-white' : 'bg-[#f59e0b]/10 text-[#b45309]'
                  }`}
                >
                  Coming Soon
                </span>
              </button>
            )}
          </div>
        </div>

        <p className="text-center text-[14px] text-black/55 max-w-[600px] mx-auto mb-8">
          {isTradesea ? (
            <>
              <strong className="font-bold text-black">Tradesea</strong> — a planned Rithmic-backed
              experience in the TradeSea web app. Purchasing is closed; join the
              waitlist to be notified when purchasing and final terms are available.{' '}
              {tradeseaPremiumNote()}.
            </>
          ) : (
            <>
              <strong className="font-bold text-black">Volumetrica</strong> — Battle-tested execution. Available
              right now.
            </>
          )}
        </p>

        {
 }
        <div className="flex justify-center mb-5">
          {isTradesea ? (
            <div
              className="inline-flex px-5 py-2.5 rounded-full text-[14px] font-semibold text-white shadow-sm"
              style={{ background: accent }}
            >
              Standard Evaluation
            </div>
          ) : (
            <div className="inline-flex flex-wrap justify-center p-1.5 rounded-full bg-white border border-black/10 shadow-sm">
              {BILLING_STYLES.map((style) => {
                const active = billingStyle === style
                return (
                  <button
                    key={style}
                    onClick={() => setBillingStyle(style)}
                    className={`px-5 py-2.5 rounded-full text-[14px] font-semibold transition-all ${
                      active ? 'text-white' : 'text-black/55 hover:text-black'
                    }`}
                    style={active ? { background: accent } : undefined}
                  >
                    {BILLING_LABEL[style]}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        { }
        <div className="max-w-[720px] mx-auto mb-9 px-[22px] py-3.5 rounded-xl bg-white border border-black/10 shadow-sm text-center text-[14px] text-black/55">
          <strong className="font-bold text-black">{desc.strong}</strong>
          {desc.rest}
        </div>

        { }
        <div
          className={`grid gap-4 sm:gap-[18px] ${
            !isTradesea && billingStyle === 'activation' ? 'sm:grid-cols-2 lg:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-4'
          }`}
        >
          {tiers.map((tier) => {
            const tierPromoLive = promoLive && !isTradesea
            const discounted = promoDiscountedPrice(tier.priceUsd)
            const shownPrice = tierPromoLive ? discounted : tier.priceUsd
            const isFunded = tier.accountType === 'funded'

            const href = isTradesea
              ? TRADESEA_WAITLIST_HREF
              : buildCustomerCheckoutHandoffUrl('/register', {
                  size: tier.size,
                  billingStyle,
                  accountStyle: 'track',
                  accountProvider: 'volumetrica',
                  referralCode: effectiveRef,
                })

            return (
              <div
                key={tier.productKey}
                className={`flat-card ${isTradesea ? 'flat-card-amber' : ''} relative p-6 sm:p-7 flex flex-col`}
              >
                {isTradesea ? (
                  <span
                    className="absolute top-4 right-4 px-2 py-1 rounded-md text-[10px] font-extrabold uppercase tracking-wide text-white"
                    style={{ background: 'var(--accent-amber)' }}
                  >
                    Coming Soon
                  </span>
                ) : tierPromoLive ? (
                  <span className="absolute top-4 right-4 px-2 py-1 rounded-md text-[10px] font-extrabold uppercase tracking-wide bg-[#16a34a]/10 text-[#16a34a]">
                    {Math.round(ACTIVE_PROMO.rate * 100)}% off
                  </span>
                ) : null}

                <div className="text-[13px] font-semibold text-black/55 mb-1">
                  {isFunded ? 'Funded Account' : 'Evaluation Account'}
                </div>
                <div className="text-[28px] font-extrabold tracking-tight mb-4" style={{ color: '#0a0a0c' }}>
                  {tier.label}
                </div>

                { }
                <div className="flex items-baseline gap-2.5 mb-0.5">
                  <span
                    className="text-[32px] font-extrabold tracking-tight tabular-nums"
                    style={{ color: isTradesea ? 'var(--accent-amber)' : '#0a0a0c' }}
                  >
                    ${shownPrice.toFixed(2)}
                  </span>
                  {tierPromoLive && (
                    <span className="text-[15px] text-black/35 line-through">${tier.priceUsd.toFixed(2)}</span>
                  )}
                </div>
                <div className="text-[13px] text-black/55 mb-[18px]">
                  one-time
                  {tierPromoLive && (
                    <>
                      {' · with '}
                      <span className="font-bold text-black">{ACTIVE_PROMO.code}</span>
                    </>
                  )}
                </div>

                {tier.activationFeeUsd > 0 && (
                  <div className="self-start mb-[18px] px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-[12px] font-bold">
                    + {ACTIVATION_FEE_LABEL} activation fee after passing
                  </div>
                )}

                { }
                <div className="border-t border-black/10 pt-4 mb-5 grid gap-2 text-[13px]">
                  <div className="flex justify-between text-black/55">
                    <span>Account Size</span>
                    <strong className="font-semibold text-black">
                      ${tier.accountSize.toLocaleString('en-US')}
                    </strong>
                  </div>
                  {isFunded ? (
                    <div className="flex justify-between text-black/55">
                      <span>Status</span>
                      <strong className="font-semibold text-[#16a34a]">Funded</strong>
                    </div>
                  ) : (
                    <div className="flex justify-between text-black/55">
                      <span>Profit Target</span>
                      <strong className="font-semibold text-black">
                        ${tier.profitTarget.toLocaleString('en-US')}
                      </strong>
                    </div>
                  )}
                  <div className="flex justify-between text-black/55">
                    <span>Max Drawdown</span>
                    <strong className="font-semibold text-black">
                      ${tier.maxDrawdown.toLocaleString('en-US')}
                    </strong>
                  </div>
                </div>

                { }
                <Link
                  href={href}
                  onClick={isTradesea
                    ? () => trackTradeseaComingSoonClick('home_v2_pricing', {
                        placement: 'pricing_cta',
                        accountSize: tier.size,
                      })
                    : undefined}
                  className={`btn-pill ${isTradesea ? 'btn-pill-amber' : ''} mt-auto w-full text-[14px] py-3.5 no-underline`}
                >
                  {isTradesea ? 'Notify Me →' : isFunded ? `Get Funded — ${tier.label}` : `Start ${tier.label}`}
                </Link>
              </div>
            )
          })}
        </div>

        <p className="text-center text-[13px] text-black/55 mt-8">
          All accounts: 90% profit split · No daily loss limit · No overnight or weekend holds (flat by session close)
        </p>
      </div>
    </section>
  )
}
