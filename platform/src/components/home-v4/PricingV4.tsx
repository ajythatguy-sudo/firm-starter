'use client'

import { useEffect, useId, useState } from 'react'
import Link from 'next/link'
import { PRODUCTS, ACTIVATION_FEE, RESET_DISCOUNT_RATE } from '@/lib/stripe'
import {
  getAccountRules,
  contractLimitSummary,
  PAYOUT_RULES,
  accountMaxPayoutGross,
  accountTraderSharePct,
  type AccountStyle,
} from '@/lib/accountRules'
import { ACTIVE_PROMO, promoDiscountedPrice, activePromoAppliesTo } from '@/lib/promo'
import { isTradeseaCheckedInComingSoon } from '@/lib/tradesea-flags'
import {
  TRADESEA_STANDARD_EVAL_PRICING,
  tradeseaPremiumNote,
} from '@/lib/tradesea-pricing'
import {
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchImpression,
} from '@/lib/tradesea-launch-funnel-client'
import { useReveal } from '../home-v3/useReveal'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

type StyleKey = 'gas' | 'electric' | 'diesel'
type Size = '25k' | '50k' | '100k' | '150k'
type GasBilling = 'standard' | 'activation'

const ALL_SIZES: Size[] = ['25k', '50k', '100k', '150k']
const SIZE_SUFFIX: Record<Size, '25K' | '50K' | '100K' | '150K'> = {
  '25k': '25K',
  '50k': '50K',
  '100k': '100K',
  '150k': '150K',
}
const SIZE_NUM: Record<Size, 25000 | 50000 | 100000 | 150000> = {
  '25k': 25000,
  '50k': 50000,
  '100k': 100000,
  '150k': 150000,
}

const ACTIVATION_FEE_USD = ACTIVATION_FEE / 100

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

function ruleStyleFor(style: StyleKey): AccountStyle {
  return style === 'gas' ? 'track' : 'street'
}

function productKeyFor(
  style: StyleKey,
  size: Size,
  gasBilling: GasBilling,
): keyof typeof PRODUCTS | null {
  const suffix = SIZE_SUFFIX[size]
  if (style === 'diesel') return `INSTANT_FUNDED_${suffix}` as keyof typeof PRODUCTS
  if (style === 'electric') return `STREET_${suffix}` as keyof typeof PRODUCTS

  if (gasBilling === 'activation') {
    if (size === '25k') return null
    return `ACTIVATION_${suffix}` as keyof typeof PRODUCTS
  }
  return `STANDARD_${suffix}` as keyof typeof PRODUCTS
}

function ctaHref(
  style: StyleKey,
  size: Size,
  gasBilling: GasBilling,
  ref: string | null,
): string {
  if (SALES_DISABLED) return '/accounts'
  const params = new URLSearchParams({ style, size })
  if (style === 'gas' && gasBilling === 'activation') params.set('activation', '1')
  const refCode = ref || (ACTIVE_PROMO.live ? ACTIVE_PROMO.code : '')
  if (refCode) params.set('ref', refCode)
  return `/checkout-v4?${params.toString()}`
}

function pixelViewContent(name: string, priceUsd: number) {
  try {
    const fbq = (window as unknown as { fbq?: (...a: unknown[]) => void }).fbq
    fbq?.('track', 'ViewContent', {
      content_name: name,
      content_category: 'pricing',
      value: ACTIVE_PROMO.live ? promoDiscountedPrice(priceUsd) : priceUsd,
      currency: 'USD',
    })
  } catch {

  }
}

interface StyleMeta {
  key: StyleKey
  name: string
  tagline: string
  isFunded?: boolean
  hasBillingChoice?: boolean
}

const STYLES: Record<StyleKey, StyleMeta> = {
  gas: {
    key: 'gas',
    name: 'Gas',
    tagline: 'Trailing intraday drawdown. No daily loss limit.',
    hasBillingChoice: true,
  },
  electric: {
    key: 'electric',
    name: 'Electric',
    tagline: 'End-of-day drawdown. No daily loss limit.',
  },
  diesel: {
    key: 'diesel',
    name: 'Diesel',
    tagline: 'Skip the evaluation. Funded immediately, trailing drawdown.',
    isFunded: true,
  },
}

const TYPE_ORDER: StyleKey[] = ['gas', 'electric', 'diesel']

const FEATURED_SIZE: Size = '50k'

const BIG_NUM = 'tabular-nums font-bold tracking-[-0.02em] [font-feature-settings:"tnum"]'

function trackSpotlight(e: React.MouseEvent<HTMLElement>) {
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`)
  el.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`)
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
    <div className="flex items-baseline justify-between gap-4 border-b border-white/[0.06] py-2.5 last:border-b-0">
      <dt className="min-w-0 text-white/50">{label}</dt>
      <dd className={`hv3-mono shrink-0 font-semibold ${valueClass ?? 'text-white/90'}`}>
        {value}
      </dd>
    </div>
  )
}

function SizeCard({
  meta,
  size,
  gasBilling,
  featured,
  i,
  refCode,
}: {
  meta: StyleMeta
  size: Size
  gasBilling: GasBilling
  featured: boolean
  i: number
  refCode: string | null
}) {
  const [flipped, setFlipped] = useState(false)
  const backId = useId()

  useEffect(() => {
    setFlipped(false)
  }, [meta.key, gasBilling])

  const noActivationTier =
    meta.key === 'gas' && gasBilling === 'activation' && size === '25k'
  const showActivationFee =
    meta.key === 'gas' && gasBilling === 'activation' && !noActivationTier

  const effectiveBilling: GasBilling = noActivationTier ? 'standard' : gasBilling

  const key = productKeyFor(meta.key, size, effectiveBilling) as keyof typeof PRODUCTS
  const product = PRODUCTS[key]
  const fullPrice = product.priceMonthly / 100

  const promoLive = ACTIVE_PROMO.live && activePromoAppliesTo({
    billingStyle: meta.key === 'diesel' ? 'instant' : 'standard',
    accountStyle: meta.key === 'gas' ? 'track' : 'street',
  })
  const shown = promoLive ? promoDiscountedPrice(fullPrice) : fullPrice

  const sizeNum = SIZE_NUM[size]
  const ruleStyle = ruleStyleFor(meta.key)
  const rules = getAccountRules(sizeNum, ruleStyle)
  const dllLabel = rules.dailyLossLimit == null ? 'None' : usd(rules.dailyLossLimit)

  const drawdownLabel =
    rules.drawdownType === 'trailing' || meta.key === 'diesel' ? 'Trailing' : 'End-of-day'
  const evalContractLimit = contractLimitSummary(sizeNum, ruleStyle)
  const fundedContractLimit = contractLimitSummary(sizeNum, ruleStyle, true)
  const consistencyLabel =
    rules.fundedConsistencyPct == null ? 'None' : `${rules.fundedConsistencyPct}%`

  const resetFeeUsd = fullPrice * (1 - RESET_DISCOUNT_RATE)

  const newAccountSharePct = Math.round(accountTraderSharePct(new Date().toISOString()) * 100)
  const maxPayoutGross = accountMaxPayoutGross(sizeNum)

  const sizeLabel = SIZE_SUFFIX[size]
  const typeLabel = meta.name.toUpperCase()
  const frontTitle = meta.isFunded
    ? `${sizeLabel} ${typeLabel}`
    : `${sizeLabel} ${typeLabel} EVAL`
  const backTitle = `${sizeLabel} ${typeLabel} FUNDED`

  const flip = () => setFlipped((v) => !v)

  return (
    <div
      className={`hv4-sizecard rv-item hv4-flip min-w-0 ${featured ? 'hv3-pcard-featured' : ''} ${flipped ? 'is-flipped' : ''}`}
      style={{ ['--rv-i' as string]: i }}
    >
      <div className="hv4-flip-inner">
        { }
        <div
          onMouseMove={trackSpotlight}
          className={`hv4-flip-face hv4-flip-front hv3-card hv3-pcard-inner ${
            featured ? 'hv3-card-featured' : ''
          } flex flex-col p-6 sm:p-7`}
          aria-hidden={flipped}
        >
          {featured && <span className="hv3-pcard-rail" aria-hidden />}

          {

 }
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-3">
              <span className="hv3-eyebrow !text-[10px] !tracking-[0.16em]">
                {meta.isFunded ? 'Instant funded' : 'Evaluation'}
              </span>
              {featured && (
                <span className="hv3-mono shrink-0 rounded-md border border-[rgba(220,20,60,0.5)] bg-[rgba(220,20,60,0.12)] px-2 py-1 text-[9px] font-bold uppercase tracking-[0.14em] text-[#ff6884]">
                  Most popular
                </span>
              )}
            </div>
            <div className={`hv4-sizecard-title ${BIG_NUM} mt-2 text-[26px] leading-none whitespace-nowrap`}>
              {frontTitle}
            </div>
          </div>

          <p className="mt-3 text-[13px] leading-relaxed text-white/55">{meta.tagline}</p>

          { }
          <div className="mt-5">
            <div className="flex items-baseline gap-2">
              {promoLive && (
                <span className={`${BIG_NUM} hv3-numfade text-[17px] text-white/30 line-through`}>
                  {usd(fullPrice)}
                </span>
              )}
              <span key={`p-${shown}`} className={`${BIG_NUM} hv3-numfade text-[42px] leading-none`}>
                {usd(shown)}
              </span>
            </div>
            <div className="hv3-mono mt-2 text-[11px] uppercase tracking-[0.14em] text-white/40">
              {`$${sizeLabel} · one-time payment`}
            </div>
            {showActivationFee && (
              <div className="hv3-mono mt-2 inline-block rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-white/60">
                {`Then ${usd(ACTIVATION_FEE_USD)} after you pass`}
              </div>
            )}
            {noActivationTier && (
              <div className="hv3-mono mt-2 inline-block rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-white/50">
                Not available with activation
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
          <dl className="mt-5 space-y-px text-[13.5px]">
            <SpecRow
              label={meta.isFunded ? 'Status' : 'Profit target'}
              value={meta.isFunded ? 'Funded' : usd(rules.profitTarget)}
              valueClass={meta.isFunded ? 'text-[#34d399]' : undefined}
            />
            <SpecRow label="Max loss limit" value={usd(rules.maxDrawdown)} />
            <SpecRow label="Drawdown type" value={drawdownLabel} />
            <SpecRow
              label="Daily loss limit"
              value={dllLabel}
              valueClass={rules.dailyLossLimit == null ? 'text-[#34d399]' : undefined}
            />
            <SpecRow label="Max size" value={evalContractLimit} />
            {!meta.isFunded && <SpecRow label="Reset fee" value={`${usd(resetFeeUsd)} within 72h`} />}
          </dl>

          { }
          <dl className="mt-4 space-y-px text-[13.5px]">
            <SpecRow
              label="Account activation"
              value={showActivationFee ? `${usd(ACTIVATION_FEE_USD)} after pass` : 'Included'}
              valueClass={showActivationFee ? undefined : 'text-[#34d399]'}
            />
            <SpecRow label="Trader dashboard" value="REALTIME" valueClass="text-[#34d399]" />
            <div className="flex items-baseline gap-2 py-2.5 text-[13px] text-white/70">
              <span className="text-[#34d399]" aria-hidden>✓</span>
              {meta.isFunded ? 'Funded the moment you check out' : 'Pass in as little as one day'}
            </div>
          </dl>

          { }
          <div className="mt-auto flex flex-col gap-2.5 pt-6">
            <button
              type="button"
              onClick={flip}
              aria-expanded={flipped}
              aria-controls={backId}
              className="hv4-rules-toggle hv3-mono outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
            >
              Funded Rules →
            </button>
            <Link
              href={ctaHref(meta.key, size, effectiveBilling, refCode)}
              onClick={SALES_DISABLED ? undefined : () => pixelViewContent(`${meta.name} ${size}`, fullPrice)}
              className={`hv3-btn w-full ${featured ? 'hv3-btn-primary' : 'hv3-btn-ghost'} outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]`}
              aria-label={SALES_DISABLED ? 'Purchases closed' : `Choose the ${meta.name} ${sizeLabel} account`}
            >
              {SALES_DISABLED ? 'Purchases Closed' : (meta.isFunded ? 'Get Funded Now' : 'Start Evaluation')} →
            </Link>
          </div>
        </div>

        { }
        <div
          id={backId}
          className={`hv4-flip-face hv4-flip-back hv3-card hv3-pcard-inner ${
            featured ? 'hv3-card-featured' : ''
          } flex flex-col p-6 sm:p-7`}
          aria-hidden={!flipped}
        >
          {featured && <span className="hv3-pcard-rail" aria-hidden />}

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="hv3-eyebrow !text-[10px] !tracking-[0.16em] !text-[#34d399]">
                Funded rules
              </span>
              <div className={`${BIG_NUM} mt-2 text-[22px] leading-tight`}>
                {backTitle}
              </div>
            </div>
          </div>

          <p className="mt-3 text-[13px] leading-relaxed text-white/55">
            What it takes to get paid once you are funded.
          </p>

          <dl className="mt-5 space-y-px text-[13.5px]">
            <SpecRow
              label="Payout profit min"
              value={`${usd(PAYOUT_RULES.MIN_PAYOUT)} per cycle`}
            />
            <SpecRow label="Max loss limit" value={usd(rules.maxDrawdown)} />
            <SpecRow label="Drawdown / DLL" value={`${drawdownLabel} · ${dllLabel}`} />
            <SpecRow
              label="Consistency"
              value={consistencyLabel}
              valueClass={rules.fundedConsistencyPct == null ? 'text-[#34d399]' : undefined}
            />
            <SpecRow label="Max size" value={fundedContractLimit} />
            <SpecRow
              label="Min trading days"
              value={`${PAYOUT_RULES.MIN_TRADING_DAYS} days`}
            />
            <SpecRow
              label="Winning days"
              value={`${PAYOUT_RULES.MIN_WINNING_DAYS} × ${usd(PAYOUT_RULES.MIN_WINNING_DAY_PNL)}+`}
            />
            <SpecRow
              label="Payout split"
              value={`${newAccountSharePct} / ${100 - newAccountSharePct}`}
              valueClass="text-[#34d399]"
            />
            <SpecRow
              label="Max payout / cycle"
              value={usd(maxPayoutGross)}
              valueClass="text-[#34d399]"
            />
          </dl>

          <div className="mt-auto flex flex-col gap-2.5 pt-6">
            <button
              type="button"
              onClick={flip}
              aria-expanded={flipped}
              className="hv4-rules-toggle hv4-rules-toggle--back hv3-mono outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
            >
              ← Back to Pricing
            </button>
            <Link
              href={ctaHref(meta.key, size, effectiveBilling, refCode)}
              onClick={SALES_DISABLED ? undefined : () => pixelViewContent(`${meta.name} ${size}`, fullPrice)}
              className={`hv3-btn w-full ${featured ? 'hv3-btn-primary' : 'hv3-btn-ghost'} outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]`}
              aria-label={SALES_DISABLED ? 'Purchases closed' : `Choose the ${meta.name} ${sizeLabel} account`}
            >
              {SALES_DISABLED ? 'Purchases Closed' : (meta.isFunded ? 'Get Funded Now' : 'Start Evaluation')} →
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function PricingV4() {
  const [type, setType] = useState<StyleKey>('electric')
  const [gasBilling, setGasBilling] = useState<GasBilling>('standard')
  const [refCode, setRefCode] = useState<string | null>(null)
  const { ref, shown } = useReveal<HTMLElement>()
  const tradeseaComingSoon = isTradeseaCheckedInComingSoon()

  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get('ref')
    if (r) setRefCode(r.toUpperCase())
  }, [])

  useEffect(() => {
    if (!shown || !tradeseaComingSoon) return
    trackTradeseaLaunchImpression('home_pricing', {
      placement: 'pricing_card',
    })
  }, [shown, tradeseaComingSoon])

  useEffect(() => {
    if (type !== 'gas') setGasBilling('standard')
  }, [type])

  const meta = STYLES[type]
  const isGas = type === 'gas'
  const CARD_BASE = 6

  return (
    <section
      ref={ref}
      id="pricing"
      className={`hv3-content rv-armed ${shown ? 'rv-shown' : ''} relative px-4 py-20 sm:px-6 sm:py-28`}
    >
      <div className="mx-auto max-w-[1180px]">
        { }
        <div className="mx-auto max-w-[700px] text-center">
          <span className="rv-item hv3-eyebrow justify-center" style={{ ['--rv-i' as string]: 0 }}>
            The rules, per type
          </span>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] leading-[1.04] sm:text-[44px]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            Simple rules.{' '}
            <span className="hv3-gradient-text">No hidden gotchas.</span>
          </h2>
          <p
            className="rv-item mx-auto mt-4 text-[15px] leading-relaxed text-white/60 sm:text-[17px]"
            style={{ ['--rv-i' as string]: 2 }}
          >
            Pick your type, then your size. Every rule that matters lives on the
            card. Tap Funded Rules to see exactly what it takes to get paid once
            you are funded. One-time payment, no daily loss limit on any type.
          </p>
        </div>

        {
 }
        <div className="mt-9 flex justify-center">
          <div
            className="rv-item hv4-typeseg"
            role="tablist"
            aria-label="Account type"
            style={{
              ['--rv-i' as string]: 3,
              ['--seg-count' as string]: TYPE_ORDER.length,
              ['--seg-active' as string]: TYPE_ORDER.indexOf(type),
            }}
          >
            <span className="hv4-typeseg-pill" aria-hidden />
            {TYPE_ORDER.map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={type === t}
                onClick={() => setType(t)}
                className={`hv4-typeseg-btn hv3-mono ${type === t ? 'is-active' : ''}`}
              >
                {STYLES[t].name}
              </button>
            ))}
          </div>
        </div>

        { }
        <p
          className="mx-auto mt-4 max-w-[560px] text-center text-[13px] leading-relaxed text-white/55"
          key={`tagline-${type}`}
        >
          {meta.tagline}
        </p>

        {

 }
        <div className="mt-5 flex flex-col items-center gap-2.5">
          <span className="hv3-mono text-[10.5px] uppercase tracking-[0.18em] text-white/40">
            Trade on
          </span>
          <div className="hv4-platseg" role="group" aria-label="Trading platforms available">
            <span className="hv4-platseg-chip">DeepCharts</span>
            <span className="hv4-platseg-chip">WealthCharts</span>
            {tradeseaComingSoon && (
              <span className="hv4-platseg-chip hv4-platseg-chip--soon">
                <span className="hv4-platseg-logo" aria-hidden>
                  { }
                  <img src="/tradesea-logo.webp" alt="" loading="lazy" />
                </span>
                Tradesea
                <span className="hv4-platseg-tag">Coming Soon</span>
              </span>
            )}
          </div>
          <p className="max-w-[480px] text-center text-[12px] leading-relaxed text-white/45">
            Choose your platform at checkout - same price on DeepCharts or WealthCharts.
          </p>
          {tradeseaComingSoon && (
            <div className="hv4-tradesea-note">
              <p className="hv4-tradesea-note-head">
                Tradesea (Rithmic) — coming soon
              </p>
              <p className="hv4-tradesea-note-prices hv3-mono">
                {TRADESEA_STANDARD_EVAL_PRICING.map((t) => (
                  <span key={t.sizeKey} className="hv4-tradesea-note-price">
                    {t.sizeKey.replace('k', 'K')} {usd(t.priceUsd)}
                  </span>
                ))}
              </p>
              <p className="hv4-tradesea-note-sub">
                {tradeseaPremiumNote()}. Purchasing is closed while the staged
                integration is validated.
              </p>
              <Link
                href="/accounts/tradesea#waitlist"
                onClick={() =>
                  trackTradeseaComingSoonClick('home_pricing', {
                    placement: 'pricing_cta',
                  })
                }
                className="hv4-tradesea-note-link"
              >
                Notify Me →
              </Link>
            </div>
          )}
        </div>

        {

 }
        {isGas && (
          <div className="mt-5 flex flex-col items-center gap-2.5">
            <span className="hv3-mono text-[10.5px] uppercase tracking-[0.18em] text-white/40">
              Gas billing
            </span>
            <label className="rv-item hv4-gas-activation" style={{ ['--rv-i' as string]: 4 }}>
              <input
                type="checkbox"
                className="hv4-gas-activation-input"
                checked={gasBilling === 'activation'}
                onChange={(e) => setGasBilling(e.target.checked ? 'activation' : 'standard')}
                aria-describedby="hv4-gas-activation-note"
              />
              <span className="hv4-gas-activation-box" aria-hidden>
                <svg viewBox="0 0 16 16" width="11" height="11">
                  <path
                    d="M6.4 11.2 3.2 8l1.1-1.1 2.1 2.1 4.9-4.9L12.5 5.2z"
                    fill="currentColor"
                  />
                </svg>
              </span>
              <span className="hv4-gas-activation-label hv3-mono">
                Add activation - lower upfront, pay the {usd(ACTIVATION_FEE_USD)} activation fee
                only after you pass
              </span>
            </label>
            <p
              id="hv4-gas-activation-note"
              className="max-w-[520px] text-center text-[12.5px] leading-relaxed text-white/50"
            >
              {gasBilling === 'activation'
                ? `Lower upfront price. A ${usd(ACTIVATION_FEE_USD)} activation fee is charged only after you pass the evaluation. $25K is not available with activation.`
                : 'Pay the full price once. Auto-funded when you pass, no activation fee. Activation applies to Gas only.'}
            </p>
          </div>
        )}

        {
 }
        <div className="hv4-flip-grid hv4-sizecards mt-9">
          {ALL_SIZES.map((s, idx) => (
            <SizeCard
              key={`${type}-${s}`}
              meta={meta}
              size={s}
              gasBilling={gasBilling}
              featured={s === FEATURED_SIZE}
              i={CARD_BASE + idx}
              refCode={refCode}
            />
          ))}
        </div>

        { }
        <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-[13px] text-white/65">
          {[
            'No daily loss limit on any type',
            'Pass in as little as 1 day',
            'One-time payment',
            'Cancel anytime',
          ].map((f) => (
            <span key={f} className="inline-flex items-center gap-2">
              <span className="inline-block h-[5px] w-[5px] rounded-full bg-[#dc143c]" aria-hidden />
              {f}
            </span>
          ))}
        </div>

        { }
        <div className="mt-8 flex justify-center">
          <Link
            href="/rules"
            className="hv3-btn hv3-btn-ghost outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
          >
            Read the full rulebook
          </Link>
        </div>
      </div>

      { }
      <style jsx>{`
        /* Platform display — both platforms lit/available (informational). */
        .hv4-platseg {
          display: inline-flex;
          /* The row grew a THIRD chip (Tradesea, which carries both a logo
             plate and a Coming Soon tag) but kept its original no-wrap,
             no-max-width sizing — so on phones it ran past the viewport and
             clipped "DeepCharts" on the left and the Coming Soon tag on the
             right. Wrapping + a viewport ceiling keeps every chip readable at
             any width; the desktop single-row look is unchanged because the
             three chips still fit on one line there. */
          flex-wrap: wrap;
          justify-content: center;
          max-width: 100%;
          gap: 4px;
          padding: 4px;
          border-radius: 14px;
          background: rgba(255, 255, 255, 0.045);
          border: 1px solid rgba(255, 255, 255, 0.08);
          backdrop-filter: blur(16px) saturate(180%);
          -webkit-backdrop-filter: blur(16px) saturate(180%);
        }
        .hv4-platseg-chip {
          min-height: 40px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 9px 20px;
          border-radius: 10px;
          font-family: var(--hv3-mono, ui-monospace, monospace);
          font-size: 12.5px;
          font-weight: 600;
          letter-spacing: 0.02em;
          color: rgba(244, 244, 246, 0.92);
          background: linear-gradient(135deg, rgba(226, 29, 68, 0.16), rgba(220, 20, 60, 0.07));
          border: 1px solid rgba(220, 20, 60, 0.3);
          white-space: nowrap;
        }
        /* Tradesea chip — muted "not yet" tone so it never reads as live, with
           its wordmark on a white plate (the logo is black ink). */
        .hv4-platseg-chip--soon {
          gap: 8px;
          color: rgba(244, 244, 246, 0.62);
          background: rgba(255, 255, 255, 0.05);
          border: 1px solid rgba(255, 255, 255, 0.1);
        }
        .hv4-platseg-logo {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 46px;
          height: 22px;
          padding: 2px 4px;
          border-radius: 5px;
          background: #ffffff;
          border: 1px solid rgba(0, 0, 0, 0.1);
        }
        .hv4-platseg-logo img {
          max-width: 100%;
          max-height: 100%;
          object-fit: contain;
          display: block;
        }
        /* Phones: the two LIVE platforms split the top row evenly and Tradesea
           wraps beneath them spanning that same full width, so the block reads
           as one aligned unit instead of a clipped scroller. */
        @media (max-width: 640px) {
          .hv4-platseg {
            display: flex;
            width: 100%;
          }
          .hv4-platseg-chip {
            flex: 1 1 0;
            min-width: 0;
            padding-left: 10px;
            padding-right: 10px;
          }
          .hv4-platseg-chip--soon {
            flex: 1 0 100%;
          }
        }
        .hv4-platseg-tag {
          font-size: 9px;
          font-weight: 800;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          padding: 2px 7px;
          border-radius: 999px;
          color: #f0b35b;
          background: rgba(240, 179, 91, 0.1);
          border: 1px solid rgba(240, 179, 91, 0.32);
        }
        /* Tradesea price + premium note. Prices come from tradesea-pricing.ts. */
        .hv4-tradesea-note {
          max-width: 560px;
          margin-top: 2px;
          padding: 11px 16px;
          border-radius: 12px;
          text-align: center;
          background: rgba(255, 255, 255, 0.035);
          border: 1px solid rgba(255, 255, 255, 0.08);
        }
        .hv4-tradesea-note-head {
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.01em;
          color: rgba(244, 244, 246, 0.86);
        }
        .hv4-tradesea-note-prices {
          margin-top: 5px;
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          gap: 4px 14px;
          font-size: 12.5px;
          font-weight: 700;
          color: rgba(244, 244, 246, 0.92);
          font-variant-numeric: tabular-nums;
        }
        .hv4-tradesea-note-sub {
          margin-top: 6px;
          font-size: 11.5px;
          line-height: 1.5;
          color: rgba(240, 179, 91, 0.9);
        }
        .hv4-tradesea-note-link {
          display: inline-flex;
          margin-top: 7px;
          font-size: 11.5px;
          font-weight: 800;
          color: #ff90a4;
          text-decoration: none;
          transition: color 0.18s ease, transform 0.18s ease;
        }
        .hv4-tradesea-note-link:hover {
          color: #ffd7df;
          transform: translateY(-1px);
        }
        .hv4-tradesea-note-link:focus-visible {
          border-radius: 4px;
          outline: 2px solid rgba(255, 144, 164, 0.9);
          outline-offset: 3px;
        }
        .hv4-typeseg {
          position: relative;
          display: grid;
          gap: 4px;
          padding: 4px;
          border-radius: 14px;
          background: rgba(255, 255, 255, 0.045);
          border: 1px solid rgba(255, 255, 255, 0.08);
          backdrop-filter: blur(16px) saturate(180%);
          -webkit-backdrop-filter: blur(16px) saturate(180%);
          grid-template-columns: repeat(var(--seg-count, 3), 1fr);
          width: 100%;
          max-width: 360px;
        }
        .hv4-typeseg-pill {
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
        .hv4-typeseg-btn {
          position: relative;
          z-index: 1;
          min-width: 0;
          min-height: 44px;
          padding: 11px 6px;
          border-radius: 10px;
          font-size: 13px;
          font-weight: 600;
          letter-spacing: 0.02em;
          color: rgba(244, 244, 246, 0.68);
          background: transparent;
          border: 0;
          cursor: pointer;
          white-space: nowrap;
          outline: none;
          transition: color 0.3s ease, opacity 0.3s ease;
        }
        .hv4-typeseg-btn:focus-visible {
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }
        .hv4-typeseg-btn.is-active {
          color: #fff;
        }

        /* Gas activation-fee CHECKBOX. Chrome-glass row, crimson fill when checked. */
        .hv4-gas-activation {
          display: inline-flex;
          align-items: flex-start;
          gap: 10px;
          max-width: 460px;
          padding: 11px 14px;
          border-radius: 12px;
          background: rgba(255, 255, 255, 0.045);
          border: 1px solid rgba(255, 255, 255, 0.08);
          backdrop-filter: blur(16px) saturate(180%);
          -webkit-backdrop-filter: blur(16px) saturate(180%);
          cursor: pointer;
          text-align: left;
          transition: border-color 0.3s ease, background 0.3s ease;
        }
        .hv4-gas-activation:hover {
          border-color: rgba(220, 20, 60, 0.35);
        }
        .hv4-gas-activation-input {
          position: absolute;
          width: 1px;
          height: 1px;
          padding: 0;
          margin: -1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
          border: 0;
        }
        .hv4-gas-activation-box {
          flex-shrink: 0;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 18px;
          height: 18px;
          margin-top: 1px;
          border-radius: 6px;
          border: 1.5px solid rgba(255, 255, 255, 0.28);
          background: rgba(255, 255, 255, 0.04);
          color: transparent;
          transition: background 0.24s ease, border-color 0.24s ease, color 0.24s ease;
        }
        .hv4-gas-activation-input:checked + .hv4-gas-activation-box {
          background: linear-gradient(135deg, #e21d44 0%, #dc143c 52%, #c41e1e 100%);
          border-color: #dc143c;
          color: #fff;
          box-shadow: 0 4px 14px rgba(220, 20, 60, 0.34);
        }
        .hv4-gas-activation-input:focus-visible + .hv4-gas-activation-box {
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }
        .hv4-gas-activation-label {
          font-size: 12px;
          line-height: 1.45;
          letter-spacing: 0.01em;
          color: rgba(244, 244, 246, 0.74);
        }
        .hv4-gas-activation-input:checked ~ .hv4-gas-activation-label {
          color: #fff;
        }

        /* "Funded Rules" / "Back to Pricing" flip toggles. */
        .hv4-rules-toggle {
          width: 100%;
          min-height: 42px;
          padding: 10px 14px;
          border-radius: 12px;
          font-size: 12px;
          font-weight: 700;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: #ff8a9e;
          background: rgba(220, 20, 60, 0.1);
          border: 1px solid rgba(220, 20, 60, 0.4);
          cursor: pointer;
          transition: background 0.24s ease, border-color 0.24s ease, color 0.24s ease;
        }
        .hv4-rules-toggle:hover {
          background: rgba(220, 20, 60, 0.18);
          border-color: rgba(220, 20, 60, 0.6);
          color: #fff;
        }
        .hv4-rules-toggle--back {
          color: rgba(244, 244, 246, 0.82);
          background: rgba(255, 255, 255, 0.05);
          border-color: rgba(255, 255, 255, 0.14);
        }
        .hv4-rules-toggle--back:hover {
          background: rgba(255, 255, 255, 0.1);
          border-color: rgba(255, 255, 255, 0.24);
          color: #fff;
        }
      `}</style>
    </section>
  )
}
