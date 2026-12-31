'use client'

import { BRAND } from '@/config/brand'

import { useState, useEffect, useRef, useCallback } from 'react'
import Link from 'next/link'
import {
  PRICING_TIERS,
  BILLING_DESCRIPTIONS,
  ACTIVATION_FEE_LABEL,
  type BillingStyle,
  type PricingTier,
} from '@/app/home-data'
import { ACTIVE_PROMO, promoDiscountedPrice, activePromoAppliesTo } from '@/lib/promo'
import { useReveal } from './useReveal'
import {
  TRADESEA_STANDARD_EVAL_PRICING,
  tradeseaPremiumNote,
  type TradeseaSizeKey,
} from '@/lib/tradesea-pricing'
import { isTradeseaCheckedInComingSoon } from '@/lib/tradesea-flags'
import {
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchImpression,
} from '@/lib/tradesea-launch-funnel-client'
import { TRADESEA_WAITLIST_HREF } from '@/lib/tradesea-public-intent'

const STYLES: { key: BillingStyle; label: string }[] = [
  { key: 'standard', label: 'Standard' },
  { key: 'activation', label: 'Activation Fee' },
  { key: 'instant', label: 'Instant Funded' },
]

const FEATURED_SIZE: PricingTier['size'] = '50k'

function ctaHref(
  style: BillingStyle,
  size: PricingTier['size'],
  ref: string | null,
) {
  const params = new URLSearchParams({ size, billing: style })
  const refCode = ref || (ACTIVE_PROMO.live ? ACTIVE_PROMO.code : '')
  if (refCode) params.set('ref', refCode)
  return `/checkout-v4?${params.toString()}`
}

function pixelViewContent(tier: PricingTier) {
  try {
    const fbq = (window as unknown as { fbq?: (...a: unknown[]) => void }).fbq
    fbq?.('track', 'ViewContent', {
      content_name: `${tier.label} ${tier.accountType}`,
      content_category: 'pricing',
      value: ACTIVE_PROMO.live ? promoDiscountedPrice(tier.priceUsd) : tier.priceUsd,
      currency: 'USD',
    })
  } catch {

  }
}

function trackSpotlight(e: React.MouseEvent<HTMLElement>) {
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`)
  el.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`)
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

const BIG_NUM = 'tabular-nums font-bold tracking-[-0.02em] [font-feature-settings:"tnum"]'

function PricingCard({
  tier,
  style,
  featured,
  i,
  refCode,
  onOpenRules,
}: {
  tier: PricingTier
  style: BillingStyle
  featured: boolean
  i: number
  refCode: string | null
  onOpenRules: (tier: PricingTier) => void
}) {

  const promoLive = ACTIVE_PROMO.live && activePromoAppliesTo({ billingStyle: style })
  const shown = promoLive ? promoDiscountedPrice(tier.priceUsd) : tier.priceUsd
  const isFunded = tier.accountType === 'funded'

  return (
    <div
      className={`rv-item hv3-pcard min-w-0 ${featured ? 'hv3-pcard-featured' : ''}`}
      style={{ ['--rv-i' as string]: i }}
    >
      <div
        onMouseMove={trackSpotlight}
        className={`hv3-card hv3-pcard-inner ${featured ? 'hv3-card-featured' : ''} flex h-full flex-col p-6 sm:p-7`}
      >
        {featured && <span className="hv3-pcard-rail" aria-hidden />}

        { }
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="hv3-eyebrow !text-[10px] !tracking-[0.16em]">
              {isFunded ? 'Funded account' : 'Evaluation'}
            </span>
            <div className={`${BIG_NUM} mt-2 text-[32px] leading-none`}>
              {tier.label}
            </div>
          </div>
          {featured && (
            <span className="hv3-mono shrink-0 rounded-md border border-[rgba(220,20,60,0.5)] bg-[rgba(220,20,60,0.12)] px-2 py-1 text-[9px] font-bold uppercase tracking-[0.14em] text-[#ff6884]">
              Most popular
            </span>
          )}
        </div>

        { }
        <div className="mt-5">
          <div className="flex items-baseline gap-2">
            {promoLive && (
              <span key={`o-${shown}`} className={`${BIG_NUM} hv3-numfade text-[17px] text-white/30 line-through`}>
                {usd(tier.priceUsd)}
              </span>
            )}
            <span key={`p-${shown}`} className={`${BIG_NUM} hv3-numfade text-[42px] leading-none`}>
              {usd(shown)}
            </span>
          </div>
          <div className="hv3-mono mt-2 text-[11px] uppercase tracking-[0.14em] text-white/40">
            one-time payment
          </div>
          {tier.activationFeeUsd > 0 && (
            <div className="hv3-mono mt-2 inline-block rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-white/60">
              + {ACTIVATION_FEE_LABEL} activation after passing
            </div>
          )}
          {promoLive && (
            <div className="mt-2 text-[12px] text-white/55">
              <span className="hv3-mono font-bold text-white">
                {Math.round(ACTIVE_PROMO.rate * 100)}%
              </span>{' '}
              off with code{' '}
              <span className="hv3-mono font-bold text-white">{ACTIVE_PROMO.code}</span>
            </div>
          )}
        </div>

        { }
        <dl className="mt-6 space-y-px text-[13.5px]">
          <SpecRow label="Account size" value={usd(tier.accountSize)} />
          <SpecRow
            label={isFunded ? 'Status' : 'Profit target'}
            value={isFunded ? 'Funded' : usd(tier.profitTarget)}
            valueClass={isFunded ? 'text-[#34d399]' : undefined}
          />
          <SpecRow label="Max drawdown" value={usd(tier.maxDrawdown)} />
        </dl>

        { }
        <div className="mt-auto flex flex-col gap-2.5 pt-6">
          <Link
            href={ctaHref(style, tier.size, refCode)}
            onClick={() => pixelViewContent(tier)}
            className={`hv3-btn w-full ${featured ? 'hv3-btn-primary' : 'hv3-btn-ghost'} outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]`}
            aria-label={`${tier.label} ${tier.accountType} — get started`}
          >
            {isFunded ? 'Get Funded Now' : 'Start Evaluation'} →
          </Link>
          <button
            type="button"
            onClick={() => onOpenRules(tier)}
            className="hv3-rules-btn"
            aria-label={`View the rules for the ${tier.label} account`}
            aria-haspopup="dialog"
          >
            View rules
          </button>
        </div>
      </div>
    </div>
  )
}

function SpecRow({
  label,
  value,
  valueClass,
}: {
  label: string
  value: string
  valueClass?: string
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-white/[0.06] py-2.5">
      <dt className="min-w-0 text-white/50">{label}</dt>
      <dd className={`hv3-mono shrink-0 font-semibold ${valueClass ?? 'text-white/90'}`}>
        {value}
      </dd>
    </div>
  )
}

function RulesModal({
  tier,
  open,
  onClose,
}: {
  tier: PricingTier | null
  open: boolean
  onClose: () => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    if (open) {
      setMounted(true)
      const id = requestAnimationFrame(() => closeRef.current?.focus())
      return () => cancelAnimationFrame(id)
    }

    const t = setTimeout(() => setMounted(false), 240)
    return () => clearTimeout(t)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, onClose])

  if (!mounted && !open) return null
  const t = tier
  const isFunded = t?.accountType === 'funded'

  const ruleRows: { label: string; value: string; accent?: string }[] = t
    ? [
        { label: 'Account size', value: usd(t.accountSize) },
        ...(isFunded
          ? [{ label: 'Status', value: 'Funded', accent: '#34d399' }]
          : [{ label: 'Profit target', value: usd(t.profitTarget), accent: '#34d399' }]),
        { label: 'Trailing drawdown', value: usd(t.maxDrawdown) },
        { label: 'Daily loss limit', value: 'None' },
        { label: 'Contract limit', value: '5 mini / 50 micro' },
        { label: 'Min trading days', value: 'None' },
        { label: 'Consistency rule', value: 'None' },
        { label: 'Overnight & weekend holds', value: 'Not allowed' },
      ]
    : []

  const payoutRows: { label: string; value: string }[] = [
    { label: 'Trading days required', value: '8 trading days' },
    { label: 'Winning days required', value: '6 days @ $130+' },
    { label: 'Payout per cycle', value: '$500 – $2,000' },
    { label: 'Profit split', value: `90% you / 10% ${BRAND.name}` },
  ]

  return (
    <div
      className={`hv3-modal-overlay ${open ? 'is-open' : ''}`}
      onClick={onClose}
      aria-hidden={!open}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rules-modal-title"
        aria-describedby="rules-modal-desc"
        className="hv3-modal-panel min-w-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <span className="hv3-eyebrow !text-[10px] !tracking-[0.16em]">
              {isFunded ? 'Funded account' : 'Evaluation'} · Rules
            </span>
            <h3
              id="rules-modal-title"
              className={`${BIG_NUM} mt-2 text-[30px] leading-none text-white`}
            >
              {t?.label} account
            </h3>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="hv3-modal-close"
            aria-label="Close rules"
          >
            ✕
          </button>
        </div>

        <p id="rules-modal-desc" className="mt-3 text-[13px] leading-relaxed text-white/55">
          The full rule set for the {t?.label} {isFunded ? 'funded account' : 'evaluation'}.
          No daily loss limit — only the trailing drawdown applies. Real CME data via
          dxFeed; simulated execution.
        </p>

        <dl className="mt-5 space-y-px text-[13.5px]">
          {ruleRows.map((r) => (
            <div
              key={r.label}
              className="flex items-baseline justify-between gap-4 border-b border-white/[0.06] py-2.5"
            >
              <dt className="min-w-0 text-white/50">{r.label}</dt>
              <dd
                className="shrink-0 font-semibold tabular-nums"
                style={{ color: r.accent ?? 'rgba(255,255,255,0.9)' }}
              >
                {r.value}
              </dd>
            </div>
          ))}
        </dl>

        <div className="mt-5 rounded-[12px] border border-[rgba(220,20,60,0.22)] bg-[rgba(220,20,60,0.06)] p-4">
          <span className="hv3-mono text-[10px] font-bold uppercase tracking-[0.16em] text-[#ff6884]">
            Payout requirements
          </span>
          <dl className="mt-2.5 space-y-px text-[13px]">
            {payoutRows.map((r) => (
              <div
                key={r.label}
                className="flex items-baseline justify-between gap-4 border-b border-white/[0.05] py-2 last:border-b-0"
              >
                <dt className="min-w-0 text-white/50">{r.label}</dt>
                <dd className="shrink-0 font-semibold tabular-nums text-white/90">{r.value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <Link
          href="/rules"
          className="hv3-mono mt-5 inline-flex items-center gap-1.5 rounded text-[12.5px] font-semibold uppercase tracking-[0.1em] text-[#ff6884] underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a0810]"
        >
          See full rules →
        </Link>
      </div>
    </div>
  )
}

type TsPlan = {
  sizeKey: TradeseaSizeKey
  size: string
  priceNum: number
  rows: { label: string; value: string }[]
}

const TRADESEA_PLANS: TsPlan[] = TRADESEA_STANDARD_EVAL_PRICING.map((entry) => {
  const standardTier = PRICING_TIERS.standard.find((tier) => tier.size === entry.sizeKey)
  if (!standardTier) {
    throw new Error(`Missing standard pricing tier for TradeSea ${entry.sizeKey}`)
  }
  return {
    sizeKey: entry.sizeKey,
    size: `$${entry.numericSize / 1000}K`,
    priceNum: entry.priceUsd,
    rows: [
      { label: 'Account size', value: usd(entry.numericSize) },
      { label: 'Profit target', value: usd(standardTier.profitTarget) },
      { label: 'Max drawdown', value: usd(standardTier.maxDrawdown) },
    ],
  }
})

function TradeseaCard({ plan, i }: { plan: TsPlan; i: number }) {
  return (
    <div className="rv-item hv3-ts-card min-w-0" style={{ ['--rv-i' as string]: i }}>
      <div className="flex h-full flex-col rounded-[16px] border border-amber-400/20 bg-[rgba(20,16,8,0.6)] p-6">
        <div className="flex items-center justify-between gap-2">
          <span className="hv3-mono text-[10px] font-bold uppercase tracking-[0.16em] text-amber-300/80">
            Standard evaluation
          </span>
          <span className="hv3-mono rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-[9px] font-bold uppercase tracking-[0.12em] text-amber-300/90">
            Coming soon
          </span>
        </div>
        <div className="hv3-mono mt-3 text-[26px] font-bold leading-none tracking-tight text-amber-200/90">
          {plan.size}
        </div>
        <div className="mt-4 flex items-baseline gap-2">
          <span className="hv3-mono text-[34px] font-bold leading-none tracking-tight text-amber-300">
            ${plan.priceNum}
          </span>
          <span className="hv3-mono text-[11px] uppercase tracking-[0.14em] text-amber-200/40">
            one-time
          </span>
        </div>
        <dl className="mt-5 space-y-px text-[13px]">
          {plan.rows.map((r) => (
            <div
              key={r.label}
              className="flex items-baseline justify-between gap-4 border-b border-amber-400/10 py-2"
            >
              <dt className="min-w-0 text-amber-100/45">{r.label}</dt>
              <dd className="hv3-mono shrink-0 font-semibold text-amber-100/85">{r.value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-auto pt-5">
          <Link
            href={TRADESEA_WAITLIST_HREF}
            onClick={() => trackTradeseaComingSoonClick('home_v3_pricing', {
              placement: 'pricing_cta',
              accountSize: plan.sizeKey,
            })}
            className="hv3-mono block w-full rounded-[12px] border border-amber-400/30 bg-amber-400/[0.08] px-4 py-3 text-center text-[13px] font-bold uppercase tracking-[0.1em] text-amber-200 transition-colors hover:bg-amber-400/[0.16] outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
            aria-label={`Join the Tradesea waitlist for the ${plan.size} plan`}
          >
            Notify Me →
          </Link>
        </div>
      </div>
    </div>
  )
}

type Platform = 'volumetrica' | 'tradesea'
const PLATFORMS: { key: Platform; label: string; soon?: boolean }[] = [
  { key: 'volumetrica', label: 'Volumetrica' },
  { key: 'tradesea', label: 'Tradesea', soon: true },
]

export default function PricingV3() {
  const [platform, setPlatform] = useState<Platform>('volumetrica')
  const [style, setStyle] = useState<BillingStyle>('standard')
  const [rulesTier, setRulesTier] = useState<PricingTier | null>(null)
  const [rulesOpen, setRulesOpen] = useState(false)

  const [refCode, setRefCode] = useState<string | null>(null)
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get('ref')
    if (r) setRefCode(r)
  }, [])
  const { ref, shown } = useReveal<HTMLElement>()
  const tradeseaComingSoon = isTradeseaCheckedInComingSoon()
  const platforms = tradeseaComingSoon ? PLATFORMS : PLATFORMS.filter(
    (candidate) => candidate.key !== 'tradesea',
  )

  useEffect(() => {
    if (!shown || !tradeseaComingSoon) return
    trackTradeseaLaunchImpression('home_v3_pricing', {
      placement: 'platform_option',
    })
  }, [shown, tradeseaComingSoon])

  const openRules = useCallback((tier: PricingTier) => {
    setRulesTier(tier)
    setRulesOpen(true)
  }, [])
  const closeRules = useCallback(() => setRulesOpen(false), [])

  const tiers = PRICING_TIERS[style]
  const desc = BILLING_DESCRIPTIONS[style]
  const activeIdx = STYLES.findIndex((s) => s.key === style)
  const platformIdx = platforms.findIndex((p) => p.key === platform)

  const CARD_BASE = 5

  return (
    <section
      ref={ref}
      id="pricing"
      className={`hv3-content rv-armed ${shown ? 'rv-shown' : ''} relative px-4 py-20 sm:px-6 sm:py-28`}
    >
      <div className="mx-auto max-w-[1180px]">
        { }
        <div className="mx-auto max-w-[640px] text-center">
          <span className="rv-item hv3-eyebrow" style={{ ['--rv-i' as string]: 0 }}>
            Pricing
          </span>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] leading-[1.04] sm:text-[44px]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            Choose your <span className="hv3-gradient-text">account size.</span>
          </h2>
          <p
            className="rv-item mx-auto mt-4 text-[15px] leading-relaxed text-white/60 sm:text-[17px]"
            style={{ ['--rv-i' as string]: 2 }}
          >
            {platform === 'tradesea'
              ? 'Preview canonical standard-evaluation pricing. Purchasing remains closed while the TradeSea integration and final product terms are validated.'
              : 'One-time payment. No recurring fees, no surprises. Pick a platform and a size, pay once, and trade — the larger the account, the larger your funded buying power.'}
          </p>
        </div>

        {

 }
        <div className="hv3-pricebar mt-9">
          <div
            className="hv3-pricebar-inner rv-item mx-auto flex max-w-[1180px] flex-col items-center gap-3"
            style={{ ['--rv-i' as string]: 3 }}
          >
            { }
            <div
              className="hv3-platseg"
              role="tablist"
              aria-label="Trading platform"
              style={{
                ['--seg-count' as string]: platforms.length,
                ['--seg-active' as string]: platformIdx,
              }}
            >
              <span className="hv3-platseg-pill" aria-hidden />
              {platforms.map((p) => (
                <button
                  key={p.key}
                  id={`platform-tab-${p.key}`}
                  role="tab"
                  aria-selected={platform === p.key}
                  aria-controls="platform-tabpanel"
                  onClick={() => {
                    if (p.key === 'tradesea') {
                      trackTradeseaComingSoonClick('home_v3_pricing', {
                        placement: 'platform_option',
                      })
                    }
                    setPlatform(p.key)
                  }}
                  className={`hv3-platseg-btn ${platform === p.key ? 'is-active' : ''}`}
                >
                  {p.label}
                  {p.soon && (
                    <span className="hv3-platseg-soon hv3-mono" aria-label="Coming soon">
                      Soon
                    </span>
                  )}
                </button>
              ))}
            </div>

            { }
            {platform === 'volumetrica' ? (
              <div
                className="hv3-seg hv3-seg-scroll"
                role="tablist"
                aria-label="Billing style"
                style={{
                  ['--seg-count' as string]: STYLES.length,
                  ['--seg-active' as string]: activeIdx,
                }}
              >
                <span className="hv3-seg-pill" aria-hidden />
                {STYLES.map((s) => (
                  <button
                    key={s.key}
                    id={`pricing-tab-${s.key}`}
                    role="tab"
                    aria-selected={style === s.key}
                    aria-controls="pricing-tabpanel"
                    onClick={() => setStyle(s.key)}
                    className={`hv3-seg-btn hv3-mono ${style === s.key ? 'is-active' : ''}`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            ) : (
              <div
                className="hv3-mono rounded-full border border-amber-400/25 bg-amber-400/[0.08] px-5 py-2.5 text-[11px] font-bold uppercase tracking-[0.14em] text-amber-200"
                aria-label="TradeSea standard evaluation preview"
              >
                Standard evaluation
              </div>
            )}
          </div>
        </div>

        { }
        <div
          key={platform}
          id="platform-tabpanel"
          role="tabpanel"
          aria-labelledby={`platform-tab-${platform}`}
          className="hv3-platfade"
        >
          {platform === 'volumetrica' ? (
            <>
              { }
              <div className="mt-7 flex flex-col items-center gap-3 text-center">
                <p className="max-w-[560px] text-[13.5px] text-white/65">
                  <span className="font-semibold text-white/85">{desc.strong}</span>
                  {desc.rest}
                </p>
                <p className="hv3-mono text-[11px] uppercase tracking-[0.18em] text-white/35">
                  Volumetrica · dxFeed market data
                </p>
              </div>

              { }
              <div
                key={style}
                id="pricing-tabpanel"
                role="tabpanel"
                aria-labelledby={`pricing-tab-${style}`}
                className={`hv3-cardfade mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 ${
                  tiers.length === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-4'
                }`}
              >
                {tiers.map((t, idx) => (
                  <PricingCard
                    key={t.size}
                    tier={t}
                    style={style}
                    featured={t.size === FEATURED_SIZE}
                    i={CARD_BASE + idx}
                    refCode={refCode}
                    onOpenRules={openRules}
                  />
                ))}
              </div>

              { }
              <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-[13px] text-white/65">
                {['1-day pass — no minimum trading days', 'No consistency rule', 'Cancel anytime', '3 billing options'].map(
                  (f) => (
                    <span key={f} className="inline-flex items-center gap-2">
                      <span
                        className="inline-block h-[5px] w-[5px] rounded-full bg-[#dc143c]"
                        aria-hidden
                      />
                      {f}
                    </span>
                  ),
                )}
              </div>
            </>
          ) : (
            <>
              { }
              <div className="mx-auto mt-10 max-w-[640px] text-center">
                <span className="hv3-mono inline-flex items-center gap-2.5 text-[11px] font-semibold uppercase tracking-[0.22em] text-amber-300/80">
                  <span className="inline-block h-px w-[22px] bg-gradient-to-r from-transparent to-amber-400" />
                  Coming soon · Tradesea
                  <span className="inline-block h-px w-[22px] bg-gradient-to-l from-transparent to-amber-400" />
                </span>
                <h3 className="hv3-display mt-4 text-[28px] leading-[1.06] text-amber-100/95 sm:text-[36px]">
                  Tradesea <span className="text-amber-400">— Rithmic-backed</span>
                </h3>
                <p className="mx-auto mt-3 text-[14px] leading-relaxed text-amber-100/55 sm:text-[16px]">
                  A planned Rithmic-backed account experience in the TradeSea web app,
                  with the same published evaluation rules and planned 90/10 split.
                  {' '}{tradeseaPremiumNote()}.
                </p>
              </div>

              <div
                id="ts-tabpanel"
                role="tabpanel"
                aria-label="TradeSea standard evaluation pricing"
                className="hv3-cardfade mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
              >
                {TRADESEA_PLANS.map((p, idx) => (
                  <TradeseaCard key={p.size} plan={p} i={idx} />
                ))}
              </div>

              <p className="mt-6 text-center text-[12.5px] text-amber-100/45">
                Purchasing remains closed while the staged integration is validated.{' '}
                <Link
                  href={TRADESEA_WAITLIST_HREF}
                  onClick={() => trackTradeseaComingSoonClick('home_v3_pricing', {
                    placement: 'info_link',
                  })}
                  className="rounded font-semibold text-amber-300/90 underline underline-offset-2 outline-none hover:text-amber-200 focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
                >
                  Notify Me →
                </Link>
              </p>
            </>
          )}
        </div>
      </div>

      { }
      <RulesModal tier={rulesTier} open={rulesOpen} onClose={closeRules} />

      {
 }
      <style jsx>{`
        /* ── sticky control bar (NO BOX) ──────────────────────────────────
           Pins the platform selector + account-type toggle just below the
           fixed nav so the user's choice stays visible while scrolling — but
           with NO surrounding panel: no background, no border, no glass box.
           The tabs sit transparently on the page (their own glass pills are
           the only chrome). Sticky stays scoped to the pricing <section>. */
        .hv3-pricebar {
          position: sticky;
          top: var(--hv3-nav-h, 64px);
          z-index: 30;
          padding: 12px 0;
          background: transparent;
          border: 0;
        }

        /* ── platform selector — primary control, larger than the billing seg ── */
        .hv3-platseg {
          position: relative;
          display: grid;
          grid-template-columns: repeat(var(--seg-count, 2), 1fr);
          gap: 5px;
          padding: 5px;
          border-radius: 18px;
          background: rgba(255, 255, 255, 0.05);
          border: 1px solid rgba(255, 255, 255, 0.1);
          backdrop-filter: blur(18px) saturate(180%);
          -webkit-backdrop-filter: blur(18px) saturate(180%);
          width: 100%;
          max-width: 460px;
        }
        .hv3-platseg-pill {
          position: absolute;
          top: 5px;
          left: 5px;
          bottom: 5px;
          width: calc((100% - 10px) / var(--seg-count, 2));
          border-radius: 14px;
          background: linear-gradient(135deg, #e21d44 0%, #dc143c 52%, #c41e1e 100%);
          box-shadow: 0 8px 26px rgba(220, 20, 60, 0.34);
          transform: translateX(calc(var(--seg-active, 0) * 100%));
          transition: transform 0.46s cubic-bezier(0.16, 1, 0.3, 1);
          will-change: transform;
          z-index: 0;
        }
        .hv3-platseg-btn {
          position: relative;
          z-index: 1;
          min-width: 0;
          min-height: 52px;
          padding: 14px 10px;
          border-radius: 14px;
          font-size: 15px;
          font-weight: 700;
          letter-spacing: 0.01em;
          color: rgba(244, 244, 246, 0.7);
          background: transparent;
          border: 0;
          cursor: pointer;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          outline: none;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          transition: color 0.3s ease;
        }
        .hv3-platseg-btn:focus-visible {
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }
        .hv3-platseg-btn.is-active {
          color: #fff;
        }
        .hv3-platseg-soon {
          flex: none;
          border-radius: 6px;
          border: 1px solid rgba(245, 158, 11, 0.45);
          background: rgba(245, 158, 11, 0.14);
          padding: 2px 6px;
          font-size: 9px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: #fbbf24;
          line-height: 1;
        }
        .hv3-platseg-btn.is-active .hv3-platseg-soon {
          border-color: rgba(255, 255, 255, 0.55);
          background: rgba(255, 255, 255, 0.16);
          color: #fff;
        }

        /* platform panel cross-fade on platform switch (keyed remount) */
        .hv3-platfade {
          animation: hv3PlatFade 0.5s cubic-bezier(0.16, 1, 0.3, 1);
        }
        @keyframes hv3PlatFade {
          from {
            opacity: 0;
            transform: translateY(12px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        .hv3-seg {
          position: relative;
          display: grid;
          grid-template-columns: repeat(var(--seg-count, 3), 1fr);
          gap: 4px;
          padding: 4px;
          border-radius: 14px;
          background: rgba(255, 255, 255, 0.045);
          border: 1px solid rgba(255, 255, 255, 0.08);
          backdrop-filter: blur(16px) saturate(180%);
          -webkit-backdrop-filter: blur(16px) saturate(180%);
          max-width: 520px;
        }
        .hv3-seg-pill {
          position: absolute;
          top: 4px;
          left: 4px;
          bottom: 4px;
          width: calc((100% - 8px) / var(--seg-count, 3));
          border-radius: 10px;
          background: linear-gradient(135deg, #e21d44 0%, #dc143c 52%, #c41e1e 100%);
          box-shadow: 0 6px 20px rgba(220, 20, 60, 0.3);
          transform: translateX(calc(var(--seg-active, 0) * 100%));
          transition: transform 0.42s cubic-bezier(0.16, 1, 0.3, 1);
          will-change: transform;
          z-index: 0;
        }
        .hv3-seg-amber .hv3-seg-pill {
          background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 55%, #d97706 100%);
          box-shadow: 0 6px 20px rgba(245, 158, 11, 0.3);
        }
        .hv3-seg-btn {
          position: relative;
          z-index: 1;
          min-width: 0;
          min-height: 44px;
          padding: 11px 6px;
          border-radius: 10px;
          font-size: 12.5px;
          font-weight: 600;
          letter-spacing: 0.02em;
          /* AA-readable inactive label on the dark glass toggle (#42) */
          color: rgba(244, 244, 246, 0.68);
          background: transparent;
          border: 0;
          cursor: pointer;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          outline: none;
          transition: color 0.3s ease;
        }
        .hv3-seg-btn:focus-visible {
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }
        .hv3-seg-btn.is-active {
          color: #fff;
        }
        .hv3-seg-amber .hv3-seg-btn.is-active {
          color: #1a1206;
        }

        /* card grid cross-fade on toggle switch (keyed remount) */
        .hv3-cardfade {
          animation: hv3CardFade 0.45s cubic-bezier(0.16, 1, 0.3, 1);
        }
        @keyframes hv3CardFade {
          from {
            opacity: 0;
            transform: translateY(10px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        /* featured card lift in size hierarchy (desktop only so mobile stays
           single-column with no horizontal overflow) */
        .hv3-pcard-featured {
          position: relative;
          z-index: 1;
        }
        @media (min-width: 1024px) {
          .hv3-pcard-featured {
            transform: scale(1.035);
          }
        }
        .hv3-pcard-rail {
          position: absolute;
          top: 0;
          left: 16px;
          right: 16px;
          height: 2px;
          border-radius: 2px;
          background: linear-gradient(90deg, transparent, #dc143c 50%, transparent);
          z-index: 2;
        }

        /* ── smooth card hover lift (GPU: transform only) ─────────────────── */
        .hv3-pcard-inner {
          transition: transform 0.34s cubic-bezier(0.16, 1, 0.3, 1),
            border-color 0.34s ease, box-shadow 0.34s ease;
          will-change: transform;
        }
        @media (min-width: 1024px) {
          .hv3-pcard:hover .hv3-pcard-inner {
            transform: translateY(-6px);
          }
          .hv3-pcard-featured:hover .hv3-pcard-inner {
            transform: translateY(-6px);
          }
        }

        /* ── price count / cross-fade when switching account type ─────────── */
        .hv3-numfade {
          animation: hv3NumFade 0.42s cubic-bezier(0.16, 1, 0.3, 1);
        }
        @keyframes hv3NumFade {
          from {
            opacity: 0;
            transform: translateY(6px) scale(0.985);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }

        /* ── "View rules" button — quiet secondary, smooth hover ──────────── */
        .hv3-rules-btn {
          width: 100%;
          min-height: 44px;
          border-radius: 12px;
          border: 1px solid rgba(255, 255, 255, 0.1);
          background: rgba(255, 255, 255, 0.025);
          color: rgba(244, 244, 246, 0.72);
          font-size: 12.5px;
          font-weight: 600;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          cursor: pointer;
          transition: background 0.28s ease, border-color 0.28s ease, color 0.28s ease;
          outline: none;
        }
        .hv3-rules-btn:hover {
          background: rgba(255, 255, 255, 0.06);
          border-color: rgba(220, 20, 60, 0.4);
          color: #fff;
        }
        .hv3-rules-btn:focus-visible {
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }

        /* ── Rules modal — premium dark glass, smooth scale+fade ──────────── */
        .hv3-modal-overlay {
          position: fixed;
          inset: 0;
          z-index: 100;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 16px;
          background: rgba(4, 3, 6, 0);
          backdrop-filter: blur(0px);
          -webkit-backdrop-filter: blur(0px);
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.24s ease, background 0.24s ease,
            backdrop-filter 0.24s ease;
        }
        .hv3-modal-overlay.is-open {
          opacity: 1;
          pointer-events: auto;
          background: rgba(4, 3, 6, 0.66);
          backdrop-filter: blur(8px) saturate(140%);
          -webkit-backdrop-filter: blur(8px) saturate(140%);
        }
        .hv3-modal-panel {
          width: 100%;
          max-width: 440px;
          max-height: calc(100vh - 32px);
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
          border-radius: 20px;
          border: 1px solid rgba(255, 255, 255, 0.1);
          background: linear-gradient(
            165deg,
            rgba(18, 14, 20, 0.96) 0%,
            rgba(10, 8, 14, 0.97) 100%
          );
          box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6),
            0 0 0 1px rgba(220, 20, 60, 0.1) inset;
          padding: 24px;
          transform: translateY(14px) scale(0.96);
          opacity: 0;
          transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1),
            opacity 0.3s ease;
        }
        .hv3-modal-overlay.is-open .hv3-modal-panel {
          transform: translateY(0) scale(1);
          opacity: 1;
        }
        .hv3-modal-close {
          flex: none;
          width: 34px;
          height: 34px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border-radius: 10px;
          border: 1px solid rgba(255, 255, 255, 0.1);
          background: rgba(255, 255, 255, 0.04);
          color: rgba(255, 255, 255, 0.6);
          font-size: 13px;
          cursor: pointer;
          transition: background 0.24s ease, color 0.24s ease, border-color 0.24s ease;
          outline: none;
        }
        .hv3-modal-close:hover {
          background: rgba(255, 255, 255, 0.08);
          color: #fff;
          border-color: rgba(220, 20, 60, 0.4);
        }
        .hv3-modal-close:focus-visible {
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }
        @media (max-width: 480px) {
          .hv3-modal-panel {
            padding: 20px;
            border-radius: 18px;
          }
        }

        /* ── mobile pass (≤480px): tap targets ≥44px, no horizontal overflow ──
           Platform tabs span full width (2 tabs); account-type toggle (3 tabs)
           stays a 3-up grid but is allowed to scroll horizontally as a last
           resort so long labels never clip the row or push the page wide.
           The compact min-height (44px) keeps tap targets accessible. */
        @media (max-width: 480px) {
          .hv3-platseg {
            max-width: 100%;
            border-radius: 16px;
          }
          .hv3-platseg-btn {
            font-size: 14px;
            padding: 12px 8px;
            min-height: 48px;
            gap: 6px;
          }
          .hv3-seg.hv3-seg-scroll {
            width: 100%;
            max-width: 100%;
          }
          .hv3-seg-amber.hv3-seg-scroll {
            max-width: 100%;
          }
          .hv3-seg-btn {
            font-size: 12px;
            padding: 11px 4px;
            letter-spacing: 0;
            min-height: 46px;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .hv3-seg-pill,
          .hv3-platseg-pill,
          .hv3-pcard-inner,
          .hv3-modal-overlay,
          .hv3-modal-panel {
            transition: none;
          }
          .hv3-cardfade,
          .hv3-platfade,
          .hv3-numfade {
            animation: none;
          }
          .hv3-pcard-featured {
            transform: none !important;
          }
          .hv3-pcard:hover .hv3-pcard-inner,
          .hv3-pcard-featured:hover .hv3-pcard-inner {
            transform: none;
          }
        }
      `}</style>
    </section>
  )
}
