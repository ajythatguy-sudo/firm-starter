'use client'

import { BRAND } from '@/config/brand'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import {
  PLATFORMS,
  TRADESEA_PLATFORM,
  EVAL_RULES_FOOTNOTE,
  INSTRUMENTS_SUBHEADING,
  HERO,
  FOOTER_DISCLAIMERS,
} from '@/app/home-data'
import { PRODUCTS, ACTIVATION_FEE } from '@/lib/stripe'
import { POWERUP_CATALOG } from '@/lib/powerups'
import { isWcSelectable } from '@/lib/wc-flags'
import {
  isTradeseaCheckedInComingSoon,
  isTradeseaPlatformName,
  type CustomerCheckoutProviderIntent,
} from '@/lib/tradesea-flags'
import { resolvePublicCheckoutProviderIntent } from '@/lib/tradesea-public-intent'
import {
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchImpression,
} from '@/lib/tradesea-launch-funnel-client'
import { resolveCheckoutProviderSelection } from '@/lib/checkout-provider-intent-state'
import {
  checkoutProviderQueryFingerprint,
  checkoutProviderQueryRequiresReset,
  isCheckoutProviderQuerySynchronized,
} from '@/lib/checkout-provider-query-sync'
import { observeVisibilityOnce } from '@/lib/visibility-impression'
import { tradeseaPremiumNote } from '@/lib/tradesea-pricing'

import { isWcSummitGiveawayCode } from '@/lib/promo'
import { contractLimitSummary, maeDenyPct } from '@/lib/accountRules'
import {
  STYLE_BRAND_LABEL,
  STYLE_BRAND_TAGLINE,
  type StyleBrand,
} from '@/components/admin/accountStyleDisplay'
import PaymentModal from './PaymentModal'
import PowerupsPanel, { type SelectedPowerup } from './PowerupsPanel'
import './checkout-v4.css'

const MAX_QTY = 5
const BUNDLE_QTY = 5
const BUNDLE_DISCOUNT = 0.05
const DEEPCHARTS_PLATFORM_NAME =
  PLATFORMS.find((platform) => platform.name.startsWith('DeepCharts'))?.name
  ?? 'DeepCharts Web'
const WEALTHCHARTS_PLATFORM_NAME =
  PLATFORMS.find((platform) => platform.name.startsWith('WealthCharts'))?.name
  ?? 'WealthCharts'

const ACTIVATION_FEE_USD = ACTIVATION_FEE / 100

type Size = '25k' | '50k' | '100k' | '150k'

type AccountStyle = 'track' | 'street'
type BillingStyle = 'standard' | 'activation' | 'instant'

const usd = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`

const STYLE_BRANDS: StyleBrand[] = ['gas', 'electric', 'diesel']

const ALL_SIZES: Size[] = ['25k', '50k', '100k', '150k']

const SIZE_SUFFIX: Record<Size, '25K' | '50K' | '100K' | '150K'> = {
  '25k': '25K',
  '50k': '50K',
  '100k': '100K',
  '150k': '150K',
}

function productKeyFor(
  brand: StyleBrand,
  size: Size,
  gasActivation: boolean,
): keyof typeof PRODUCTS | null {
  const suffix = SIZE_SUFFIX[size]
  if (brand === 'diesel') return `INSTANT_FUNDED_${suffix}` as keyof typeof PRODUCTS
  if (brand === 'electric') return `STREET_${suffix}` as keyof typeof PRODUCTS

  if (gasActivation) {
    if (size === '25k') return null
    return `ACTIVATION_${suffix}` as keyof typeof PRODUCTS
  }
  return `STANDARD_${suffix}` as keyof typeof PRODUCTS
}

function resolveStyle(
  brand: StyleBrand,
  gasActivation: boolean,
): { accountStyle: AccountStyle; billingStyle: BillingStyle } {
  if (brand === 'diesel') return { accountStyle: 'street', billingStyle: 'instant' }
  if (brand === 'electric') return { accountStyle: 'street', billingStyle: 'standard' }
  return { accountStyle: 'track', billingStyle: gasActivation ? 'activation' : 'standard' }
}

const DARK_CHIP_LOGOS = new Set(['/platforms/deepcharts.png', '/platforms/deepdom.avif'])

const LIGHT_CHIP_LOGOS = new Set(['/tradesea-logo.webp'])
const logoChipClass = (logo: string) => {
  if (DARK_CHIP_LOGOS.has(logo)) return 'cfg4-platform-logo cfg4-platform-logo--dark'
  if (LIGHT_CHIP_LOGOS.has(logo)) return 'cfg4-platform-logo cfg4-platform-logo--light'
  return 'cfg4-platform-logo'
}

interface PreviewResult {
  basePrice: number
  discountedPrice: number
  discountRate: number
  codeType: 'affiliate' | 'coupon' | 'invalid' | 'none'
  codeApplied: string | null

  buyNGetFree?: { buy: number; free: number } | null
}

interface Proof {
  id: string
  username: string
  avatarUrl: string | null
  contentSnippet: string | null
}

function maskHandle(name: string): string {
  if (!name) return 'verified trader'
  const visible = name.slice(0, 2)
  return `${visible}${'•'.repeat(Math.max(3, Math.min(6, name.length - 2)))}`
}

function cleanSnippet(raw: string | null): string | null {
  if (!raw) return null
  let s = raw
    .replace(/<a?:\w+:\d+>/g, '')
    .replace(/<@!?\d+>/g, '')
    .replace(/<@&\d+>/g, '')
    .replace(/<#\d+>/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`+/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/@everyone|@here/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  s = s.replace(/^[\s,.;:!-]+/, '').trim()
  if (s.length < 12) return null
  return s.length > 140 ? `${s.slice(0, 137).trim()}…` : s
}

export default function CheckoutV4({ embedded = false }: { embedded?: boolean }) {
  const searchParams = useSearchParams()
  const searchParamsKey = searchParams.toString()
  const providerQueryFingerprint = useMemo(
    () => checkoutProviderQueryFingerprint(new URLSearchParams(searchParamsKey)),
    [searchParamsKey],
  )
  const routeProviderIntent = useMemo(
    () => resolvePublicCheckoutProviderIntent(
      new URLSearchParams(searchParamsKey),
      { wealthchartsEnabled: isWcSelectable() },
    ),
    [searchParamsKey],
  )

  const [brand, setBrand] = useState<StyleBrand>('electric')
  const [gasActivation, setGasActivation] = useState(false)
  const [size, setSize] = useState<Size>('50k')

  const [platform, setPlatform] = useState<string>(DEEPCHARTS_PLATFORM_NAME)
  const [qty, setQty] = useState(1)
  const [code, setCode] = useState('')
  const [preview, setPreview] = useState<PreviewResult | null>(null)
  const [codeLoading, setCodeLoading] = useState(false)
  const [reviews, setReviews] = useState<{ proof: Proof; snippet: string }[]>([])
  const [payOpen, setPayOpen] = useState(false)
  const [customerProviderIntent, setCustomerProviderIntent] =
    useState<CustomerCheckoutProviderIntent | null>(null)
  const syncedProviderQueryFingerprintRef = useRef<string | null>(null)
  const tradeseaPlatformOptionRef = useRef<HTMLButtonElement | null>(null)
  const providerQuerySynchronized = isCheckoutProviderQuerySynchronized(
    syncedProviderQueryFingerprintRef.current,
    providerQueryFingerprint,
  )
  const effectiveProviderIntent =
    providerQuerySynchronized
      ? customerProviderIntent
      : routeProviderIntent
  const accountProvider = effectiveProviderIntent?.provider ?? null
  const providerPricingUnavailable = accountProvider === null

  const [urlPreselectResolved, setUrlPreselectResolved] = useState(false)

  const [powerupsOpen, setPowerupsOpen] = useState(false)
  const [selectedPowerups, setSelectedPowerups] = useState<SelectedPowerup[]>([])

  const [proAnswer, setProAnswer] = useState<'yes' | 'no' | null>(null)
  const PRO_DATA_FEE = 1000

  const [referralCode, setReferralCode] = useState<string | null>(null)

  useEffect(() => {
    const sp = new URLSearchParams(searchParamsKey)

    const styleParam = sp.get('style')
    let resolvedBrand: StyleBrand | null = STYLE_BRANDS.includes(styleParam as StyleBrand)
      ? (styleParam as StyleBrand)
      : null
    let resolvedActivation = sp.get('activation') === '1' || sp.get('activation') === 'true'

    if (!resolvedBrand) {
      const billingParam = (sp.get('billing') || '').toLowerCase()
      const accountStyleParam = (sp.get('accountStyle') || '').toLowerCase()
      if (billingParam === 'instant') {
        resolvedBrand = 'diesel'
      } else if (accountStyleParam === 'street') {
        resolvedBrand = 'electric'
      } else if (billingParam === 'activation') {
        resolvedBrand = 'gas'
        resolvedActivation = true
      } else if (billingParam === 'standard') {
        resolvedBrand = 'gas'
      }
    }
    if (resolvedBrand) setBrand(resolvedBrand)

    const sizeParam = sp.get('size')
    let validSize = ALL_SIZES.includes(sizeParam as Size) ? (sizeParam as Size) : null

    if (resolvedBrand === 'gas' && resolvedActivation && validSize === '25k') validSize = '50k'
    if (validSize) setSize(validSize)
    if (resolvedBrand === 'gas') setGasActivation(resolvedActivation)

    const qtyParam = parseInt(sp.get('qty') || '', 10)
    if (Number.isFinite(qtyParam) && qtyParam >= 1 && qtyParam <= MAX_QTY) setQty(qtyParam)

    const ref = sp.get('ref')
    if (ref) {
      setCode(ref.toUpperCase())
      setReferralCode(ref.toUpperCase())
    }

    const nextProviderIntent = routeProviderIntent
    const providerQueryChanged = checkoutProviderQueryRequiresReset(
      syncedProviderQueryFingerprintRef.current,
      providerQueryFingerprint,
    )
    if (providerQueryChanged) {

      setPayOpen(false)
      syncedProviderQueryFingerprintRef.current = providerQueryFingerprint
      setCustomerProviderIntent(nextProviderIntent)

      if (nextProviderIntent.kind === 'tradesea_coming_soon') {
        setPlatform(TRADESEA_PLATFORM.name)
      } else if (nextProviderIntent.kind === 'provider_unavailable') {
        setPlatform(WEALTHCHARTS_PLATFORM_NAME)
      } else if (nextProviderIntent.provider === 'wealthcharts') {
        setPlatform(WEALTHCHARTS_PLATFORM_NAME)
      } else if (nextProviderIntent.provider === 'volumetrica') {
        setPlatform(DEEPCHARTS_PLATFORM_NAME)
      }
    }

    setUrlPreselectResolved(true)
  }, [providerQueryFingerprint, routeProviderIntent, searchParamsKey])

  useEffect(() => {
    if (brand === 'gas' && gasActivation && size === '25k') setSize('50k')
  }, [brand, gasActivation, size])

  const wcGiveaway = isWcSummitGiveawayCode(code)

  useEffect(() => {
    if (!wcGiveaway || !providerQuerySynchronized) return
    if (brand !== 'electric') setBrand('electric')
    if (gasActivation) setGasActivation(false)
    if (size !== '25k') setSize('25k')
    if (qty !== 1) setQty(1)
    const giveawayProvider = resolveCheckoutProviderSelection(
      accountProvider,
      'wealthcharts',
      'automatic',
    )
    if (giveawayProvider !== null) {
      if (accountProvider !== giveawayProvider) {
        setCustomerProviderIntent({ kind: 'live', provider: giveawayProvider })
      }
      const giveawayPlatform = resolveCheckoutProviderSelection(
        platform,
        WEALTHCHARTS_PLATFORM_NAME,
        'automatic',
      )
      if (platform !== giveawayPlatform) setPlatform(giveawayPlatform)
    }
  }, [
    wcGiveaway,
    providerQuerySynchronized,
    brand,
    gasActivation,
    size,
    qty,
    platform,
    accountProvider,
  ])

  const isWcPlatform = platform.startsWith('WealthCharts')
  useEffect(() => {
    if (isWcPlatform && gasActivation) setGasActivation(false)
  }, [isWcPlatform, gasActivation])

  const tradeseaComingSoon = isTradeseaCheckedInComingSoon()
  const platformOptions = tradeseaComingSoon
    ? [...PLATFORMS, TRADESEA_PLATFORM]
    : PLATFORMS

  useEffect(() => observeVisibilityOnce(
    tradeseaPlatformOptionRef.current,
    () => trackTradeseaLaunchImpression('checkout_v4', {
      placement: 'platform_option',
    }),
  ), [tradeseaComingSoon])

  const { accountStyle, billingStyle } = resolveStyle(brand, gasActivation)
  const activeProductKey = useMemo(
    () => productKeyFor(brand, size, gasActivation),
    [brand, size, gasActivation],
  )

  const activeProduct =
    PRODUCTS[activeProductKey ?? (productKeyFor(brand, '50k', gasActivation) as keyof typeof PRODUCTS)]
  const sizeLabel = `$${(activeProduct.accountSize / 1000).toLocaleString('en-US')}K`

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const runPreview = useCallback(
    (codeValue: string) => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
      const trimmed = codeValue.trim()
      if (!trimmed) {
        setPreview(null)
        setCodeLoading(false)
        return
      }
      setCodeLoading(true)
      debounceRef.current = setTimeout(async () => {
        try {
          const res = await fetch('/api/checkout/preview', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },

            body: JSON.stringify({
              accountSize: size,
              billingStyle,
              accountStyle,
              accountProvider,
              promoCode: trimmed,
            }),
          })
          const data = (await res.json()) as PreviewResult
          if (res.ok) setPreview(data)
          else setPreview(null)
        } catch {
          setPreview(null)
        } finally {
          setCodeLoading(false)
        }
      }, 450)
    },
    [size, billingStyle, accountStyle, accountProvider],
  )

  useEffect(() => {
    if (providerPricingUnavailable) {
      if (debounceRef.current) clearTimeout(debounceRef.current)
      setPreview(null)
      setCodeLoading(false)
      return
    }
    runPreview(code)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [code, providerPricingUnavailable, runPreview])

  useEffect(() => {
    let cancelled = false
    if (!BRAND.publishReviews) return
    fetch('/api/payout-proofs?limit=24')
      .then((r) => r.json())
      .then((d: { proofs: Proof[] }) => {
        if (cancelled) return
        const cleaned: { proof: Proof; snippet: string }[] = []
        for (const p of d.proofs || []) {
          const snippet = cleanSnippet(p.contentSnippet)
          if (snippet) cleaned.push({ proof: p, snippet })
          if (cleaned.length >= 4) break
        }
        setReviews(cleaned)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const fullPrice = activeProduct.priceMonthly / 100

  const gasStandardUpfront = useMemo(() => {
    const key = productKeyFor('gas', size, false)
    return key ? PRODUCTS[key].priceMonthly / 100 : null
  }, [size])
  const gasActivationUpfront = useMemo(() => {
    const key = productKeyFor('gas', size, true)
    return key ? PRODUCTS[key].priceMonthly / 100 : null
  }, [size])

  const lockedComboOk =
    !wcGiveaway ||
    (
      brand === 'electric'
      && size === '25k'
      && !gasActivation
      && platform === WEALTHCHARTS_PLATFORM_NAME
      && accountProvider === 'wealthcharts'
    )
  const codeValid =
    !providerPricingUnavailable
    && !!preview
    && (preview.codeType === 'coupon' || preview.codeType === 'affiliate')
    && lockedComboOk
  const unitDiscounted = codeValid ? preview!.discountedPrice : fullPrice

  const powerupsUsd = useMemo(
    () =>
      selectedPowerups.reduce((sum, slug) => {
        const def = POWERUP_CATALOG[slug]
        return sum + (typeof def?.usd === 'number' ? def.usd : 0)
      }, 0),
    [selectedPowerups],
  )

  const togglePowerup = useCallback((slug: SelectedPowerup, on: boolean) => {
    setSelectedPowerups((prev) =>
      on ? (prev.includes(slug) ? prev : [...prev, slug]) : prev.filter((s) => s !== slug),
    )
  }, [])

  const bogo = codeValid ? (preview?.buyNGetFree ?? null) : null
  const bogoGroup = bogo ? bogo.buy + bogo.free : 0
  const bundleFreeUnits = bogoGroup > 0 ? Math.floor(qty / bogoGroup) * bogo!.free : 0
  const bundleFreeAmount = Math.round(bundleFreeUnits * unitDiscounted * 100) / 100

  const bundleActive = qty >= BUNDLE_QTY && !bogo
  const subtotalFull = fullPrice * qty
  const subtotalDiscounted = unitDiscounted * qty
  const accountsTotal = Math.round(
    (subtotalDiscounted - bundleFreeAmount) * (bundleActive ? (1 - BUNDLE_DISCOUNT) : 1) * 100,
  ) / 100
  const proDataFee = proAnswer === 'yes' ? PRO_DATA_FEE : 0
  const orderTotal = Math.round((accountsTotal + powerupsUsd + proDataFee) * 100) / 100
  const orderWas = Math.round((subtotalFull + powerupsUsd) * 100) / 100
  const hasDiscount = orderTotal < orderWas - 0.001

  const cellPrice = (s: Size): number | null => {
    const key = productKeyFor(brand, s, gasActivation)
    return key ? PRODUCTS[key].priceMonthly / 100 : null
  }

  const isStreetRules = brand !== 'gas'
  const isFunded = brand === 'diesel'
  const ruleRows: { label: string; value: string; good?: boolean }[] = [
    {
      label: 'Profit Target',
      value: isFunded ? 'None (already funded)' : usd(activeProduct.profitTarget),
    },
    { label: 'Max Drawdown', value: usd(activeProduct.maxDrawdown) },
    {

      label: 'Drawdown Mode',
      value: brand === 'electric'
        ? 'End-of-day (eval and funded)'
        : 'Trailing (intraday)',
    },
    {

      label: 'Max Contracts',
      value: `${contractLimitSummary(activeProduct.accountSize, accountStyle, isFunded)} per side`,
      good: true,
    },
    {

      label: 'Single-Trade Risk Cap',
      value: `${maeDenyPct(accountStyle, undefined, undefined)}% of drawdown`,
    },
    { label: 'Daily Loss Limit', value: 'None', good: true },
    { label: 'Min Trading Days to Pass', value: 'None', good: true },

    isStreetRules
      ? { label: 'Consistency Rule', value: '30% (funded)' }
      : { label: 'Consistency Rule', value: 'None', good: true },
    { label: 'Overnight & Weekend Holds', value: 'Not allowed', good: false },
  ]

  const platformLabel = platform.replace(' Web', '')

  const providerSelectionBlocked = accountProvider === null
  const providerAdmissionReady =
    urlPreselectResolved
    && providerQuerySynchronized
    && !providerSelectionBlocked

  const accountTypeLabel =
    brand === 'gas'
      ? gasActivation
        ? 'Gas (Activation)'
        : 'Gas'
      : STYLE_BRAND_LABEL[brand]

  function handleContinue() {
    if (!providerAdmissionReady) {
      setPayOpen(false)
      return
    }

    setPayOpen(true)
  }

  return (
    <div className={`cfg4-root${embedded ? ' cfg4-root--embedded' : ''}`}>
      <div className="cfg4-inner">
        { }
        {!embedded && (
        <header className="cfg4-header">
          <a className="cfg4-brand" href="/" aria-label={`${BRAND.name} home`}>
            { }
            <img
              className="cfg4-brand-logo"
              src="/pilot-logo-white.png"
              alt={BRAND.name}
              width={150}
              height={40}
            />
          </a>
          <span className="cfg4-secure" aria-hidden>
            <svg
              className="cfg4-secure-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="11" width="18" height="11" rx="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            Secure checkout
          </span>
        </header>
        )}

        {!embedded && (
        <div className="cfg4-title-block">
          <span className="cfg4-eyebrow">Build your account</span>
          <h1 className="cfg4-title">
            Configure your <em>account</em>.
          </h1>
          <p className="cfg4-subtitle">
            Pick a style, size, and platform. No daily loss limit on any style.
            Your rule details update live on the right as you choose.
          </p>
        </div>
        )}

        <div className="cfg4-grid">
          { }
          <div>
            { }
            <section className="cfg4-card">
              <div className="cfg4-step-head">
                <span className="cfg4-step-num">1</span>
                <span className="cfg4-step-title">Account Type</span>
              </div>
              <div className="cfg4-opts">
                {STYLE_BRANDS.map((b) => {
                  const locked = wcGiveaway && b !== 'electric'
                  return (
                  <button
                    key={b}
                    type="button"
                    className="cfg4-opt"
                    aria-pressed={brand === b}
                    aria-disabled={locked || undefined}
                    disabled={locked}
                    style={locked ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                    onClick={() => { if (!locked) setBrand(b) }}
                  >
                    <span className="cfg4-opt-label">{STYLE_BRAND_LABEL[b]}</span>
                    <span className="cfg4-opt-desc">{STYLE_BRAND_TAGLINE[b]}</span>
                  </button>
                )})}
              </div>

              {

 }
              {brand === 'gas' && (
                <div className="cfg4-billing" role="group" aria-label="Gas billing option">
                  <span className="cfg4-billing-head">Billing option</span>
                  <div className="cfg4-billing-opts">
                    <button
                      type="button"
                      className="cfg4-billing-opt"
                      aria-pressed={!gasActivation}
                      onClick={() => setGasActivation(false)}
                    >
                      <span className="cfg4-billing-name">Standard</span>
                      <span className="cfg4-billing-price">
                        {gasStandardUpfront != null ? `${usd(gasStandardUpfront)} once` : ''}
                      </span>
                      <span className="cfg4-billing-note">
                        Pay in full now. No activation fee. Funded automatically when you pass.
                      </span>
                    </button>
                    <button
                      type="button"
                      className="cfg4-billing-opt"
                      aria-pressed={gasActivation}
                      aria-disabled={isWcPlatform || undefined}
                      disabled={isWcPlatform}
                      style={isWcPlatform ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                      onClick={() => { if (!isWcPlatform) setGasActivation(true) }}
                    >
                      <span className="cfg4-billing-name">Activation</span>
                      <span className="cfg4-billing-price">
                        {isWcPlatform
                          ? 'Not on WealthCharts'
                          : gasActivationUpfront != null ? `${usd(gasActivationUpfront)} now` : 'From $47 now'}
                      </span>
                      <span className="cfg4-billing-note">
                        {isWcPlatform
                          ? 'WealthCharts funds automatically when you pass — no activation fee. Pick Standard, or switch to DeepCharts for activation billing.'
                          : <>Lower upfront, then {usd(ACTIVATION_FEE_USD)} after you pass to unlock your
                            funded account. ($25K not available.)</>}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </section>

            { }
            <section className="cfg4-card">
              <div className="cfg4-step-head">
                <span className="cfg4-step-num">2</span>
                <span className="cfg4-step-title">Account Size</span>
                {brand === 'gas' && gasActivation && (
                  <span className="cfg4-step-hint">$25K not available with activation fee</span>
                )}
              </div>
              <div className="cfg4-opts cfg4-size-grid">
                {ALL_SIZES.map((s) => {
                  const price = cellPrice(s)

                  const disabled = price == null || (wcGiveaway && s !== '25k')
                  return (
                    <button
                      key={s}
                      type="button"
                      className="cfg4-opt"
                      aria-pressed={size === s && !disabled}
                      disabled={disabled}
                      onClick={() => !disabled && setSize(s)}
                    >
                      <span className="cfg4-size-name">${s.toUpperCase()}</span>
                      {price != null ? (
                        <span className="cfg4-size-prices">
                          <span className="cfg4-price-now">{usd(price)}</span>
                        </span>
                      ) : (
                        <span className="cfg4-size-na">Not available</span>
                      )}
                    </button>
                  )
                })}
              </div>
            </section>

            {

 }
            <section className="cfg4-card">
              <div className="cfg4-step-head">
                <span className="cfg4-step-num">3</span>
                <span className="cfg4-step-title">Platform you&rsquo;ll trade on</span>
              </div>
              <p className="cfg4-platform-sub">
                Pick <strong>one</strong> platform — your account is created on your choice only, not
                both. DeepCharts and WealthCharts run on the same dxFeed data and your {BRAND.name}
                account, so choosing between them does not change your price.
                {tradeseaComingSoon && (
                  <>
                    {' '}
                    Tradesea is <strong>coming soon</strong> and cannot be selected yet — when it
                    opens it is priced separately ({tradeseaPremiumNote()}).
                  </>
                )}
              </p>
              <div className="cfg4-opts cfg4-platform-list">
                {platformOptions.map((p) => {

                  const isWealthCharts = p.name.startsWith('WealthCharts')
                  const isTradesea = isTradeseaPlatformName(p.name)

                  const comingSoon =
                    (isWealthCharts && !isWcSelectable() && !wcGiveaway) ||
                    isTradesea
                  const giveawayLocked = wcGiveaway && !isWealthCharts
                  const blocked = comingSoon || giveawayLocked || isTradesea
                  const explicitProvider =
                    isWealthCharts ? 'wealthcharts' as const : 'volumetrica' as const
                  const blockedTradeseaIntent =
                    isTradesea
                    && effectiveProviderIntent?.kind === 'tradesea_coming_soon'
                  const selected =
                    !blocked
                    && accountProvider === explicitProvider
                    && platform === p.name
                  return (
                    <button
                      key={p.name}
                      type="button"
                      ref={isTradesea ? tradeseaPlatformOptionRef : undefined}
                      className={`cfg4-opt cfg4-platform-opt${comingSoon ? ' cfg4-platform-opt--soon' : ''}${blockedTradeseaIntent ? ' cfg4-platform-opt--blocked-intent' : ''}`}
                      aria-pressed={blocked ? undefined : selected}
                      aria-disabled={blocked || undefined}
                      disabled={blocked}
                      style={giveawayLocked ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                      title={giveawayLocked ? 'Giveaway codes redeem on WealthCharts only' : undefined}
                      onClick={() => {
                        if (!blocked) {
                          setCustomerProviderIntent({
                            kind: 'live',
                            provider: explicitProvider,
                          })
                          setPlatform((current) =>
                            resolveCheckoutProviderSelection(current, p.name, 'explicit'),
                          )
                        }
                      }}
                    >
                      <span className={logoChipClass(p.logo)} aria-hidden>
                        {p.logo ? (

                          <img src={p.logo} alt="" loading="lazy" />
                        ) : (
                          <span className="cfg4-platform-logo-fallback">{p.name.slice(0, 1)}</span>
                        )}
                      </span>
                      <span className="cfg4-platform-text">
                        <span className="cfg4-platform-name-row">
                          <span className="cfg4-opt-label">{p.name.replace(' Web', '')}</span>
                          {

 }
                          {comingSoon ? (
                            <span className="cfg4-platform-tag cfg4-platform-tag--soon">
                              Coming soon
                            </span>
                          ) : selected ? (
                            <span className="cfg4-platform-tag cfg4-platform-tag--included">
                              ✓ Selected
                            </span>
                          ) : null}
                        </span>
                        <span className="cfg4-opt-desc">
                          {isTradesea
                            ? `${p.description} ${tradeseaPremiumNote()}.`
                            : comingSoon
                            ? 'A separate account type on its own stack, arriving soon.'
                            : p.description}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
              {tradeseaComingSoon && (
                <p className="cfg4-tradesea-notify">
                  Want first access?{' '}
                  <a
                    href="/accounts/tradesea#waitlist"
                    onClick={() => trackTradeseaComingSoonClick('checkout_v4', {
                      placement: 'platform_option',
                    })}
                  >
                    Notify Me
                  </a>
                </p>
              )}
            </section>

            {

 }
            <section className="cfg4-card">
              <div className="cfg4-step-head">
                <span className="cfg4-step-num">3b</span>
                <span className="cfg4-step-title">Are you a professional trader?</span>
                <span className="cfg4-step-hint">Required</span>
              </div>
              <div style={{ fontSize: 13, opacity: 0.75, margin: '0 0 12px' }}>
                Are you series-licensed, or currently or previously employed as a professional trader? Professional traders are charged pro data (${PRO_DATA_FEE.toLocaleString()}/mo per platform).
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                {(['yes', 'no'] as const).map((ans) => (
                  <button
                    key={ans}
                    type="button"
                    onClick={() => setProAnswer(ans)}
                    style={{
                      flex: 1, padding: '12px', borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: 'pointer',
                      border: proAnswer === ans ? '2px solid #DC143C' : '1px solid rgba(148,163,184,0.35)',
                      background: proAnswer === ans ? 'rgba(220,20,60,0.12)' : 'transparent',
                      color: 'inherit',
                    }}
                  >
                    {ans === 'yes' ? `Yes — I'm a professional (+$${PRO_DATA_FEE.toLocaleString()}/mo)` : 'No'}
                  </button>
                ))}
              </div>
            </section>

            { }
            <section className="cfg4-card">
              <div className="cfg4-step-head">
                <span className="cfg4-step-num">4</span>
                <span className="cfg4-step-title">How many accounts</span>
                <span className="cfg4-step-hint">
                  {wcGiveaway ? 'Giveaway codes redeem exactly ONE free account' : `Up to ${MAX_QTY}, card payment`}
                </span>
              </div>
              <div className="cfg4-qty">
                <div className="cfg4-stepper" role="group" aria-label="Number of accounts">
                  <button
                    type="button"
                    className="cfg4-step-btn"
                    aria-label="Decrease quantity"
                    disabled={qty <= 1 || wcGiveaway}
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                  >
                    −
                  </button>
                  <span className="cfg4-qty-value" aria-live="polite">
                    {qty}
                  </span>
                  <button
                    type="button"
                    className="cfg4-step-btn"
                    aria-label="Increase quantity"
                    disabled={qty >= MAX_QTY || wcGiveaway}
                    onClick={() => setQty((q) => Math.min(MAX_QTY, q + 1))}
                  >
                    +
                  </button>
                </div>
                <div className="cfg4-qty-text">
                  <span className="cfg4-qty-line">
                    {qty} × {accountTypeLabel} {sizeLabel}
                    {qty > 1 ? ' accounts' : ' account'}
                  </span>
                  <span className="cfg4-qty-sub">
                    {bundleFreeUnits > 0 ? (
                      <span className="cfg4-qty-bundle">
                        Buy {bogo!.buy} get {bogo!.free} free — {bundleFreeUnits}{' '}
                        {bundleFreeUnits > 1 ? 'accounts' : 'account'} free
                      </span>
                    ) : bogo ? (
                      `Add ${bogoGroup - (qty % bogoGroup)} more to get ${bogo.free} free`
                    ) : bundleActive ? (
                      <span className="cfg4-qty-bundle">
                        Buy {BUNDLE_QTY}, save 5% applied
                      </span>
                    ) : qty === MAX_QTY - 1 ? (
                      'Add one more to unlock Buy 5, save 5%'
                    ) : (
                      `${usd(unitDiscounted)} per account`
                    )}
                  </span>
                </div>
              </div>
            </section>

            { }
            <PowerupsPanel
              open={powerupsOpen}
              onToggleOpen={() => setPowerupsOpen((o) => !o)}
              selected={selectedPowerups}
              onChange={togglePowerup}
            />

            { }
            <section className="cfg4-card">
              <div className="cfg4-step-head">
                <span className="cfg4-step-num">5</span>
                <span className="cfg4-step-title">Bundle and save</span>
              </div>
              <button
                type="button"
                className={`cfg4-bundle${bundleActive ? ' cfg4-bundle--on' : ''}`}
                aria-pressed={bundleActive}
                aria-disabled={wcGiveaway || undefined}
                disabled={wcGiveaway}
                style={wcGiveaway ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                onClick={() => { if (!wcGiveaway) setQty(bundleActive ? 1 : BUNDLE_QTY) }}
              >
                <span className="cfg4-bundle-check" aria-hidden>
                  {bundleActive ? '✓' : ''}
                </span>
                <span>
                  <span className="cfg4-bundle-title">
                    Buy {BUNDLE_QTY} accounts
                    <span className="cfg4-save">save 5%</span>
                  </span>
                  <span className="cfg4-bundle-desc">
                    {bundleActive
                      ? `You have ${BUNDLE_QTY} accounts in your cart, so an extra 5% comes off the order total. Tap to reset to 1.`
                      : `Set the quantity to ${BUNDLE_QTY} and an extra 5% comes off the order total. Card payment only.`}
                  </span>
                </span>
              </button>
            </section>

            { }
            <section className="cfg4-card">
              <div className="cfg4-step-head">
                <span className="cfg4-step-num">＋</span>
                <span className="cfg4-step-title">Affiliate or discount code</span>
              </div>
              <div className="cfg4-code-row">
                <input
                  className="cfg4-code-input"
                  placeholder="Enter affiliate or discount code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={providerPricingUnavailable}
                />
              </div>
              <div className="cfg4-code-status">
                {providerPricingUnavailable ? (
                  <span className="cfg4-status-muted">
                    <span className="cfg4-dot" />
                    {effectiveProviderIntent?.kind === 'tradesea_coming_soon'
                      ? 'Tradesea pricing and promo eligibility are unavailable until launch. Join the waitlist for updates.'
                      : 'Pricing and promo eligibility are unavailable until you select a live platform.'}
                  </span>
                ) : codeLoading ? (
                  <span className="cfg4-status-muted">
                    <span className="cfg4-dot" /> Checking code…
                  </span>
                ) : !code.trim() ? (
                  <span className="cfg4-status-muted">
                    <span className="cfg4-dot" /> Optional. Adds your discount to the total.
                  </span>
                ) : wcGiveaway
                    && effectiveProviderIntent?.kind === 'tradesea_coming_soon' ? (
                  <span className="cfg4-status-muted">
                    <span className="cfg4-dot" />
                    Giveaway recognized. Your Tradesea request remains Coming Soon; choose WealthCharts explicitly to redeem it.
                  </span>
                ) : wcGiveaway ? (
                  <span className="cfg4-status-ok">
                    <span className="cfg4-dot" />
                    Giveaway code applied - your FREE 25K Electric evaluation on WealthCharts is locked in. No other options apply to this code.
                  </span>
                ) : codeValid ? (
                  <span className="cfg4-status-ok">
                    <span className="cfg4-dot" />
                    Applied {usd(preview!.discountedPrice)} per account ·{' '}
                    {Math.round(preview!.discountRate * 100)}% off
                    <span className="cfg4-codetype">{preview!.codeType}</span>
                  </span>
                ) : (
                  <span className="cfg4-status-bad">
                    <span className="cfg4-dot" /> Code not valid
                    <span className="cfg4-codetype">invalid</span>
                  </span>
                )}
              </div>
            </section>
          </div>

          { }
          <aside>
            <section className="cfg4-card">
              <div className="cfg4-rules-title">{accountTypeLabel} {sizeLabel} rule details</div>
              <div className="cfg4-rules-sub">
                {accountTypeLabel} · {INSTRUMENTS_SUBHEADING.split('.')[0]}.
              </div>

              {ruleRows.map((r) => (
                <div className="cfg4-rule-row" key={r.label}>
                  <span className="cfg4-rule-label">{r.label}</span>
                  <span className={`cfg4-rule-val${r.good ? ' cfg4-rule-good' : ''}`}>
                    {r.value}
                  </span>
                </div>
              ))}

              <p className="cfg4-rule-note">{EVAL_RULES_FOOTNOTE}</p>
            </section>

            {reviews.length > 0 && (
              <section className="cfg4-card cfg4-reviews">
                <div className="cfg4-reviews-head">
                  <span className="cfg4-reviews-title">Real payouts from our traders</span>
                  {
 }
                </div>

                <div className="cfg4-reviews-list">
                  {reviews.map(({ proof, snippet }) => (
                    <div className="cfg4-review" key={proof.id}>
                      <p className="cfg4-quote">“{snippet}”</p>
                      <div className="cfg4-quote-attr">
                        { }
                        <img
                          className="cfg4-avatar"
                          src={proof.avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png'}
                          alt=""
                          aria-hidden
                          loading="lazy"
                        />
                        <span className="cfg4-attr-text">
                          <span className="cfg4-handle">{maskHandle(proof.username)}</span>
                          <span className="cfg4-verified" aria-label="Verified payout">
                            <svg
                              className="cfg4-verified-icon"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2.4}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden
                            >
                              <path d="M20 6 9 17l-5-5" />
                            </svg>
                            Verified payout
                          </span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </aside>
        </div>

        { }
        <div className="cfg4-legal" aria-label="Eligibility and disclosures">
          <p className="cfg4-legal-line">
            Must be 18+.{' '}
            <a href="/allowed-countries" target="_blank" rel="noopener noreferrer">
              Eligibility &amp; restricted countries
            </a>
            . Identity verification (KYC) is required before payout.
          </p>
          <p className="cfg4-legal-line cfg4-legal-disc">
            {HERO.disclaimer} {FOOTER_DISCLAIMERS[2]}
          </p>
          <p className="cfg4-legal-line cfg4-legal-help">
            Need help? Email{' '}
            <a href={`mailto:${BRAND.support}`}>{BRAND.support}</a>
          </p>
        </div>

        { }
        <div className="cfg4-summary">
          <div className="cfg4-summary-inner">
            <div className="cfg4-summary-config">
              <div className="cfg4-summary-line">
                {qty} × {accountTypeLabel} {sizeLabel} · {platformLabel}
              </div>
              <div className="cfg4-summary-meta">
                {providerPricingUnavailable ? (
                  effectiveProviderIntent?.kind === 'tradesea_coming_soon'
                    ? 'Tradesea pricing unavailable — join the waitlist for launch updates'
                    : 'Pricing unavailable until a live platform is selected'
                ) : (
                  <>
                    {codeValid ? (
                      <>
                        Code <strong>{preview!.codeApplied}</strong> ({preview!.codeType}){' '}
                        <span className="cfg4-disc">
                          −{Math.round(preview!.discountRate * 100)}%
                        </span>
                      </>
                    ) : (
                      'Full price'
                    )}
                    {bundleFreeUnits > 0 && (
                      <span className="cfg4-disc">
                        {' '}· buy {bogo!.buy} get {bogo!.free} free (−{usd(bundleFreeAmount)})
                      </span>
                    )}
                    {bundleActive && <span className="cfg4-disc"> · bundle −5%</span>}
                  </>
                )}
              </div>
              {!providerPricingUnavailable && brand === 'gas' && gasActivation && (
                <div className="cfg4-summary-afterpass">
                  + {usd(ACTIVATION_FEE_USD)} after you pass (not charged now)
                </div>
              )}
            </div>

            <div className="cfg4-summary-total">
              {providerPricingUnavailable ? (
                <div className="cfg4-total-now">Pricing unavailable</div>
              ) : (
                <>
                  {hasDiscount && <div className="cfg4-total-was">{usd(orderWas)}</div>}
                  <div className="cfg4-total-now">{usd(orderTotal)}</div>
                </>
              )}
            </div>

            <button
              type="button"
              className="cfg4-cta"
              onClick={handleContinue}
              disabled={!providerAdmissionReady || proAnswer === null}
              style={!providerAdmissionReady || proAnswer === null ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
            >
              {!urlPreselectResolved
                ? 'Loading platform selection…'
                : !providerQuerySynchronized
                ? 'Updating platform selection…'
                : effectiveProviderIntent?.kind === 'tradesea_coming_soon'
                ? 'Tradesea is coming soon — Notify Me'
                : effectiveProviderIntent?.kind === 'provider_unavailable'
                  ? 'That platform is unavailable — choose a live platform'
                : effectiveProviderIntent?.kind === 'invalid_provider'
                  ? 'Unsupported platform link — choose a live platform'
                : proAnswer === null
                  ? 'Answer the question above to continue'
                  : 'Continue to payment →'}
            </button>
          </div>
        </div>
      </div>

      { }
      {providerAdmissionReady && accountProvider !== null && (
        <PaymentModal
          open={payOpen}
          onClose={() => setPayOpen(false)}
          accountTypeLabel={accountTypeLabel}
          sizeLabel={sizeLabel}
          size={size}
          billing={billingStyle}
          accountStyle={accountStyle}
          platformLabel={platformLabel}
          accountProvider={accountProvider}
          qty={qty}
          appliedCode={codeValid ? preview!.codeApplied : null}
          appliedCodeType={codeValid ? preview!.codeType : null}
          discountRate={codeValid ? preview!.discountRate : 0}
          bundleActive={bundleActive}
          orderTotal={orderTotal}
          powerupsUsd={powerupsUsd}
          professional={proAnswer === 'yes'}
          selectedPowerups={selectedPowerups}
          referralCode={referralCode}
        />
      )}
    </div>
  )
}
