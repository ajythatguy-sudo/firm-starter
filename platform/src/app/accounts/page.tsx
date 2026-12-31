'use client'

import { Suspense, useState, useEffect } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'

import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'
import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FooterV3 from '@/components/home-v3/FooterV3'
import { useReveal } from '@/components/home-v3/useReveal'
import { PRODUCTS } from '@/lib/stripe'
import { getAccountRules, contractLimitSummary, type AccountStyle } from '@/lib/accountRules'
import {
  isTradeseaCheckedInComingSoon,
} from '@/lib/tradesea-flags'
import { resolvePublicCheckoutProviderIntent } from '@/lib/tradesea-public-intent'
import { joinCheckoutAvailabilityWaitlist } from '@/lib/checkout-waitlist-client'
import { buildCustomerCheckoutHandoffUrl } from '@/lib/checkout-handoff-url'
import { checkoutProviderQueryFingerprint } from '@/lib/checkout-provider-query-sync'
import {
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchImpression,
} from '@/lib/tradesea-launch-funnel-client'
import {
  TRADESEA_STANDARD_EVAL_PRICING,
  tradeseaPremiumNote,
} from '@/lib/tradesea-pricing'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

const MAINTENANCE_MODE = SALES_DISABLED || process.env.NEXT_PUBLIC_MAINTENANCE_MODE === 'true'

const SIZE_ID_TO_NUM: Record<string, number> = {
  '25k': 25000,
  '50k': 50000,
  '100k': 100000,
  '150k': 150000,
}

const dollars = (cents: number) => cents / 100
const usd = (n: number) => `$${n.toLocaleString()}`

type AccountCard = {
  id: string
  name: string
  size: string
  price: number
  profitTarget: string
  maxDrawdown: string
  contractLimit: string
  popular: boolean
  features: string[]
  activationFee?: number
  isOneTime?: boolean
}

function AccountsPageContent() {
  const searchParams = useSearchParams()
  const providerQueryFingerprint = checkoutProviderQueryFingerprint(searchParams)
  const [accountStyle, setAccountStyle] = useState<AccountStyle>('track')
  const [billingStyle, setBillingStyle] = useState<'standard' | 'activation' | 'instant'>('standard')

  const activeTab: 'gas' | 'electric' | 'diesel' =
    billingStyle === 'instant' ? 'diesel' : accountStyle === 'street' ? 'electric' : 'gas'
  const selectTab = (tab: 'gas' | 'electric' | 'diesel') => {
    if (tab === 'gas') { setAccountStyle('track'); if (billingStyle === 'instant') setBillingStyle('standard') }
    else if (tab === 'electric') { setAccountStyle('street'); setBillingStyle('standard') }
    else { setAccountStyle('street'); setBillingStyle('instant') }
  }
  const [isLoggedIn, setIsLoggedIn] = useState<boolean | null>(null)
  const [refCode, setRefCode] = useState('')
  const [notifyEmail, setNotifyEmail] = useState('')
  const [notifySubmitted, setNotifySubmitted] = useState(false)
  const [notifyLoading, setNotifyLoading] = useState(false)
  const [notifyError, setNotifyError] = useState('')

  const WC_ENABLED = process.env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED === 'true'
  const WC_PURCHASE_ENABLED = process.env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED === 'true'
  const wcComingSoon = WC_ENABLED && !WC_PURCHASE_ENABLED
  const [providerOverride, setProviderOverride] = useState<{
    fingerprint: string
    provider: 'volumetrica' | 'wealthcharts'
  } | null>(null)
  const {
    ref: tradeseaPlatformRef,
    shown: tradeseaPlatformShown,
  } = useReveal<HTMLDivElement>({ rootMargin: '0px', threshold: 0.1 })

  const tradeseaComingSoon = isTradeseaCheckedInComingSoon()
  const tradeseaVisible = tradeseaComingSoon
  const urlProviderIntent = resolvePublicCheckoutProviderIntent(searchParams, {
    wealthchartsEnabled: WC_ENABLED && WC_PURCHASE_ENABLED,
  })
  const currentProviderIntent =
    providerOverride?.fingerprint === providerQueryFingerprint
      ? { kind: 'live' as const, provider: providerOverride.provider }
      : urlProviderIntent
  const accountProvider = currentProviderIntent.provider
  const directTradeseaIntent =
    currentProviderIntent.kind === 'tradesea_coming_soon'
  const neutralProviderBlock =
    currentProviderIntent.kind === 'provider_unavailable'
    || currentProviderIntent.kind === 'invalid_provider'

  const providerOptions: {
    id: 'volumetrica' | 'wealthcharts' | null
    label: string
    comingSoon: boolean
  }[] = [
    { id: 'volumetrica', label: 'DeepCharts', comingSoon: false },
    ...(WC_ENABLED
      ? [{ id: 'wealthcharts' as const, label: 'WealthCharts', comingSoon: wcComingSoon }]
      : []),
    ...(tradeseaComingSoon ? [{ id: null, label: 'Tradesea', comingSoon: true }] : []),
  ]

  useEffect(() => {
    setRefCode(searchParams.get('ref') || '')
  }, [searchParams])

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const res = await fetch('/api/auth/me')
        setIsLoggedIn(res.ok)
      } catch {
        setIsLoggedIn(false)
      }
    }
    checkAuth()
  }, [])

  useEffect(() => {
    if (!tradeseaPlatformShown || !tradeseaComingSoon) return
    trackTradeseaLaunchImpression('accounts_catalog', {
      placement: 'platform_option',
    })
  }, [tradeseaPlatformShown, tradeseaComingSoon])

  const getAccountsByStyle = (): AccountCard[] => {

    if (accountStyle === 'street' && billingStyle !== 'instant') {
      const streetProducts = [
        { id: '25k', product: PRODUCTS.STREET_25K, popular: false },
        { id: '50k', product: PRODUCTS.STREET_50K, popular: false },
        { id: '100k', product: PRODUCTS.STREET_100K, popular: true },
        { id: '150k', product: PRODUCTS.STREET_150K, popular: false },
      ]
      return streetProducts.map(({ id, product, popular }) => {
        const rules = getAccountRules(SIZE_ID_TO_NUM[id], 'street')
        return {
          id,
          name: product.name,
          size: usd(product.accountSize),
          price: dollars(product.priceMonthly),
          profitTarget: usd(product.profitTarget),

          maxDrawdown: `${usd(rules.maxDrawdown)} (end-of-day)`,

          contractLimit: contractLimitSummary(SIZE_ID_TO_NUM[id], 'street'),
          popular,
          features: [
            'No activation fee',
            'Auto-funded when you pass',
            `End-of-day trailing drawdown — ${usd(rules.maxDrawdown)}, eval and funded`,
            'No daily loss limit',
            'No consistency rule to pass the eval',
            `${rules.fundedConsistencyPct}% consistency required on funded payouts`,
            '90% profit split when funded',
            rules.evalContracts === rules.fundedContracts
              ? `${rules.evalContracts} minis / ${rules.evalContracts * 10} micros per side`
              : `${rules.evalContracts} minis / ${rules.evalContracts * 10} micros eval · ${rules.fundedContracts} minis / ${rules.fundedContracts * 10} micros funded`,
          ],
        }
      })
    }

    if (billingStyle === 'instant') {
      const instantProducts = [
        { id: '25k', product: PRODUCTS.INSTANT_FUNDED_25K, popular: false },
        { id: '50k', product: PRODUCTS.INSTANT_FUNDED_50K, popular: false },
        { id: '100k', product: PRODUCTS.INSTANT_FUNDED_100K, popular: true },
        { id: '150k', product: PRODUCTS.INSTANT_FUNDED_150K, popular: false },
      ]

      return instantProducts.map(({ id, product, popular }) => {
        const rules = getAccountRules(SIZE_ID_TO_NUM[id], 'street')
        return {
          id,
          name: product.name,
          size: usd(product.accountSize),
          price: dollars(product.priceMonthly),
          profitTarget: 'None - Already Funded!',
          maxDrawdown: `${usd(rules.maxDrawdown)} (trailing)`,
          contractLimit: `${rules.fundedContracts} minis / ${rules.fundedContracts * 10} micros`,
          popular,
          isOneTime: true,
          features: [
            'Skip evaluation - trade live immediately',
            `Full ${usd(product.accountSize)} buying power from day 1`,
            `Trailing (intraday) drawdown — ${usd(rules.maxDrawdown)}`,
            'No daily loss limit',
            `${rules.fundedConsistencyPct}% consistency required on payouts`,
            '90% profit split on all earnings',
            'Unlimited trading days',
            'One-time payment',
            `${rules.fundedContracts} minis / ${rules.fundedContracts * 10} micros per side`,
          ],
        }
      })
    }

    if (billingStyle === 'activation') {
      const activationProducts = [
        { id: '50k', product: PRODUCTS.ACTIVATION_50K, popular: false },
        { id: '100k', product: PRODUCTS.ACTIVATION_100K, popular: true },
        { id: '150k', product: PRODUCTS.ACTIVATION_150K, popular: false },
      ]
      return activationProducts.map(({ id, product, popular }) => {
        const rules = getAccountRules(SIZE_ID_TO_NUM[id], 'track')
        const activationFee = dollars(product.activationFee)
        return {
          id,
          name: product.name,
          size: usd(product.accountSize),
          price: dollars(product.priceMonthly),
          profitTarget: usd(product.profitTarget),
          maxDrawdown: usd(product.maxDrawdown),
          contractLimit: `${rules.evalContracts} minis / ${rules.evalContracts * 10} micros`,
          activationFee,
          popular,
          features: [
            'Lower upfront cost',
            `Pass evaluation, pay $${activationFee} activation`,
            'Then get funded with same rules',
            '90% profit split on funded account',
            'One-time purchase - no subscription - 25-day evaluation window',
            `${rules.evalContracts} minis / ${rules.evalContracts * 10} micros per side`,
          ],
        }
      })
    }

    const standardProducts = [
      { id: '25k', product: PRODUCTS.STANDARD_25K, popular: false },
      { id: '50k', product: PRODUCTS.STANDARD_50K, popular: false },
      { id: '100k', product: PRODUCTS.STANDARD_100K, popular: true },
      { id: '150k', product: PRODUCTS.STANDARD_150K, popular: false },
    ]
    return standardProducts.map(({ id, product, popular }) => {
      const rules = getAccountRules(SIZE_ID_TO_NUM[id], 'track')
      return {
        id,
        name: product.name,
        size: usd(product.accountSize),
        price: dollars(product.priceMonthly),
        profitTarget: usd(product.profitTarget),
        maxDrawdown: usd(product.maxDrawdown),
        contractLimit: `${rules.evalContracts} minis / ${rules.evalContracts * 10} micros`,
        popular,
        features: [
          'No activation fee',
          'Auto-funded when you pass',
          'Keep same trading rules when funded',
          '90% profit split',
          'One-time purchase - no subscription - 25-day evaluation window',
          `${rules.evalContracts} minis / ${rules.evalContracts * 10} micros per side`,
        ],
      }
    })
  }

  const accounts = getAccountsByStyle()

  const checkoutDisabled = MAINTENANCE_MODE

  const getButtonLink = (accountId: string) => {
    if (checkoutDisabled || neutralProviderBlock) return '#'
    if (directTradeseaIntent) return '/accounts/tradesea#waitlist'
    if (accountProvider === null) return '#'

    const isInstant = billingStyle === 'instant'
    const billing = isInstant ? 'instant' : (accountStyle === 'street' ? 'standard' : billingStyle)
    const effectiveStyle = isInstant ? 'street' : accountStyle
    return buildCustomerCheckoutHandoffUrl(
      isLoggedIn ? '/dashboard/checkout' : '/register',
      {
        size: accountId,
        billingStyle: billing,
        accountStyle: effectiveStyle,
        accountProvider,
        referralCode: isLoggedIn ? undefined : refCode,
      },
    )
  }

  return (
    <div className="hv4-skin hv4-page">
      {
 }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        {

 }
        <HomeNavV3 />

        { }
        <div className="acc-v4 acc-wrap container mx-auto px-4 sm:px-6 py-12 sm:py-20 max-w-6xl">
        {checkoutDisabled && (
          <div className="acc-notify mb-10 p-6 rounded-2xl">
            <div className="text-center mb-4">
              <div className="acc-notify-icon w-12 h-12 rounded-full flex items-center justify-center mx-auto mb-3">
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11.42 15.17l-1.42 1.42a4.5 4.5 0 01-6.36-6.36l1.42-1.42M15.17 11.42l1.42-1.42a4.5 4.5 0 00-6.36-6.36l-1.42 1.42M8.5 15.5l7-7" />
                </svg>
              </div>
              <h2 className="text-xl font-bold mb-2 acc-notify-title">
                {SALES_DISABLED ? 'New Purchases Unavailable' : 'Evaluations Temporarily Unavailable'}
              </h2>
              <p className="acc-muted">
                {SALES_DISABLED
                  ? 'Purchases are disabled in this environment. Existing customers can continue to sign in and access their accounts.'
                  : "We are upgrading our payment system. Evaluation accounts will be available for purchase later today. Enter your email and we'll notify you when checkout is live."}
              </p>
            </div>
            {!SALES_DISABLED && (!notifySubmitted ? (
              <div className="flex gap-2 max-w-md mx-auto">
                <input
                  type="email"
                  value={notifyEmail}
                  onChange={(e) => setNotifyEmail(e.target.value)}
                  placeholder="your@example.com"
                  className="acc-input flex-1 px-4 py-2.5 rounded-lg text-sm focus:outline-none"
                />
                <button
                  onClick={async () => {
                    if (!notifyEmail || !notifyEmail.includes('@')) return
                    setNotifyLoading(true)
                    setNotifyError('')
                    const result = await joinCheckoutAvailabilityWaitlist(notifyEmail)
                    if (result.ok) {
                      setNotifySubmitted(true)
                    } else {
                      setNotifyError(result.error)
                    }
                    setNotifyLoading(false)
                  }}
                  disabled={notifyLoading || !notifyEmail.includes('@')}
                  className="hv3-btn hv3-btn-primary hv3-btn-sm whitespace-nowrap disabled:opacity-50"
                >
                  {notifyLoading ? 'Submitting...' : 'Notify Me'}
                </button>
              </div>
            ) : (
              <div className="acc-success max-w-md mx-auto p-3 rounded-lg text-center">
                <p className="font-medium text-sm">You're on the list! We'll email you as soon as checkout is live.</p>
              </div>
            ))}
            {!SALES_DISABLED && notifyError && !notifySubmitted && (
              <p className="mt-3 text-center text-sm text-red-300" role="alert">
                {notifyError}
              </p>
            )}
          </div>
        )}

        <div className="text-center mb-10 sm:mb-14">
          <span className="hv3-eyebrow">Funded Accounts</span>
          <h1 className="hv3-gradient-text text-3xl sm:text-4xl md:text-5xl font-bold mt-4 mb-3 sm:mb-4">
            Choose Your Account
          </h1>
          <p className="text-base sm:text-xl acc-muted max-w-2xl mx-auto">
            Select the account size and billing style that fits your trading goals
          </p>
        </div>

        {

 }
        <div className="flex justify-center mb-6">
          <div className="acc-toggle inline-flex rounded-xl p-1.5 gap-1">
            <button
              onClick={() => selectTab('gas')}
              className={`acc-toggle-btn px-4 sm:px-7 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${activeTab === 'gas' ? 'is-active' : ''}`}
            >
              Gas
            </button>
            <button
              onClick={() => selectTab('electric')}
              className={`acc-toggle-btn px-4 sm:px-7 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${activeTab === 'electric' ? 'is-active' : ''}`}
            >
              Electric
            </button>
            <button
              onClick={() => selectTab('diesel')}
              className={`acc-toggle-btn px-4 sm:px-7 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${activeTab === 'diesel' ? 'is-active' : ''}`}
            >
              Diesel
            </button>
          </div>
        </div>

        {

 }
        {providerOptions.length > 1 && (
          <div ref={tradeseaPlatformRef} className="flex flex-col items-center mb-6">
            <div className="acc-toggle inline-flex rounded-xl p-1.5 gap-1">
              {providerOptions.map((p) => (
                <button
                  key={p.label}
                  onClick={() => {
                    if (!p.comingSoon && p.id) {
                      setProviderOverride({
                        fingerprint: providerQueryFingerprint,
                        provider: p.id,
                      })
                    }
                  }}
                  disabled={p.comingSoon}
                  aria-disabled={p.comingSoon}
                  title={p.comingSoon ? `${p.label} is coming soon` : undefined}
                  className={`acc-toggle-btn px-3 sm:px-6 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${p.id !== null && accountProvider === p.id ? 'is-active' : ''} ${p.id === null && directTradeseaIntent ? 'ring-1 ring-amber-400/60' : ''} ${p.comingSoon ? 'opacity-50 cursor-not-allowed' : ''}`}
                >
                  <span className="inline-flex items-center gap-2">
                    {p.label}
                    {p.comingSoon && (
                      <span className="text-[9px] font-bold uppercase tracking-widest rounded-full px-2 py-0.5 bg-white/10 text-white/70 border border-white/15">
                        Coming Soon
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
            {wcComingSoon && (
              <p className="mt-2 text-xs text-white/50">WealthCharts is coming soon — available soon.</p>
            )}
            {tradeseaComingSoon && (
              <p className="mt-2 text-xs text-white/50">
                Tradesea is coming soon — pricing below.{' '}
                <Link
                  href="/accounts/tradesea#waitlist"
                  className="acc-link underline font-semibold"
                  onClick={() => trackTradeseaComingSoonClick('accounts_catalog', {
                    placement: 'platform_option',
                  })}
                >
                  Notify Me
                </Link>
              </p>
            )}
            {neutralProviderBlock && (
              <p className="mt-2 text-xs text-amber-300" role="alert">
                {currentProviderIntent.kind === 'provider_unavailable'
                  ? 'That platform is not open for purchasing. Choose a live platform.'
                  : 'That provider is not recognized. Choose a live platform.'}
              </p>
            )}
          </div>
        )}

        {

 }
        {tradeseaVisible && (
          <Link
            href="/accounts/tradesea#waitlist"
            className="block max-w-3xl mx-auto mb-8 sm:mb-10 group"
            onClick={() => trackTradeseaComingSoonClick('accounts_catalog', {
              placement: 'info_link',
            })}
          >
            <div className="acc-teaser relative overflow-hidden rounded-2xl p-5 sm:p-7 transition-transform group-hover:scale-[1.01]">
              {tradeseaComingSoon && (
                <div className="acc-teaser-badge absolute top-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#dc143c] animate-pulse" />
                  <span className="text-[10px] font-bold uppercase tracking-widest">Coming Soon</span>
                </div>
              )}
              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <div className="acc-teaser-logo flex-shrink-0 flex items-center justify-center">
                  { }
                  <img src="/tradesea-logo.webp" alt="Tradesea" loading="lazy" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-lg sm:text-xl font-bold text-white">
                    Tradesea <span className="acc-teaser-sub font-semibold text-sm sm:text-base">- Powered by Rithmic</span>
                  </h3>
                  <p className="text-sm acc-faint mt-0.5">
                    Rithmic-backed access in the Tradesea web app, with the same planned 90/10 split.
                  </p>
                  <p className="mt-2 text-sm font-bold text-white flex flex-wrap gap-x-4 gap-y-1">
                    {TRADESEA_STANDARD_EVAL_PRICING.map((t) => (
                      <span key={t.sizeKey}>
                        {t.sizeKey.replace('k', 'K')} {usd(t.priceUsd)}
                      </span>
                    ))}
                  </p>
                  <p className="acc-teaser-sub mt-1.5 text-xs font-semibold">
                    {tradeseaPremiumNote()}.
                  </p>
                  <p className="text-xs acc-faint mt-1">
                    {tradeseaComingSoon
                      ? 'Not on sale yet — view pricing and select Notify Me →'
                      : 'See the full breakdown →'}
                  </p>
                </div>
              </div>
            </div>
          </Link>
        )}

        {
 }
        {activeTab === 'gas' && (
        <div className="flex justify-center mb-12">
          <div className="acc-toggle inline-flex rounded-xl p-1.5 gap-1">
            <button
              onClick={() => setBillingStyle('standard')}
              className={`acc-toggle-btn px-3 sm:px-6 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${billingStyle === 'standard' ? 'is-active' : ''}`}
            >
              Standard
            </button>
            <button
              onClick={() => setBillingStyle('activation')}
              className={`acc-toggle-btn px-3 sm:px-6 py-2 sm:py-3 rounded-lg text-sm sm:text-base font-semibold transition-all ${billingStyle === 'activation' ? 'is-active' : ''}`}
            >
              Activation Fee
            </button>
          </div>
        </div>
        )}

        { }
        <div className={`grid gap-4 sm:gap-8 max-w-6xl mx-auto ${accounts.length === 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'md:grid-cols-3'}`}>

          {accounts.map((account) => (
            <div
              key={account.id}
              className={`hv3-card acc-card relative p-5 sm:p-8 ${account.popular ? 'hv3-card-featured is-popular' : ''}`}
            >
              {account.popular && (
                <div className="acc-popular-badge absolute -top-4 left-1/2 -translate-x-1/2 px-6 py-1.5 rounded-full text-sm font-bold">
                  MOST POPULAR
                </div>
              )}

              <div className="text-center mb-6">
                <h3 className="text-2xl font-bold acc-ink mb-2">{account.name}</h3>
                <div className="acc-price text-4xl font-bold mb-1">
                  ${account.price}
                  <span className="text-lg acc-faint font-normal"> one-time</span>
                </div>
                {!!account.activationFee && (
                  <p className="text-sm acc-faint">+ ${account.activationFee} activation fee after passing</p>
                )}
              </div>

              <div className="space-y-4 mb-8">
                <div className="acc-row flex justify-between items-center py-3">
                  <span className="acc-muted">Account Size</span>
                  <span className="font-bold acc-ink">{account.size}</span>
                </div>
                <div className="acc-row flex justify-between items-center py-3">
                  <span className="acc-muted">Profit Target</span>
                  <span className="font-bold acc-ink">{account.profitTarget}</span>
                </div>
                <div className="acc-row flex justify-between items-center py-3">
                  <span className="acc-muted">Max Drawdown</span>
                  <span className="font-bold acc-ink">{account.maxDrawdown}</span>
                </div>
                {!!account.contractLimit && (
                  <div className="acc-row flex justify-between items-center py-3">
                    <span className="acc-muted">Contract Limit</span>
                    <span className="font-bold acc-ink">{account.contractLimit}</span>
                  </div>
                )}
              </div>

              <ul className="space-y-3 mb-8">
                {account.features.map((feature, idx) => (
                  <li key={idx} className="flex items-start gap-2 acc-muted">
                    <svg className="acc-check w-5 h-5 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                      <path
                        fillRule="evenodd"
                        d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                        clipRule="evenodd"
                      />
                    </svg>
                    {feature}
                  </li>
                ))}
              </ul>

              <Link
                href={getButtonLink(account.id)}
                onClick={(e: React.MouseEvent) => {
                  if (checkoutDisabled || neutralProviderBlock) {
                    e.preventDefault()
                    return
                  }
                  if (directTradeseaIntent) {
                    trackTradeseaComingSoonClick('accounts_catalog', {
                      placement: 'pricing_cta',
                      accountSize: account.id as '25k' | '50k' | '100k' | '150k',
                    })
                  }
                }}
                className={`hv3-btn w-full justify-center text-base ${
                  checkoutDisabled
                    ? 'acc-btn-disabled'
                    : neutralProviderBlock
                    ? 'acc-btn-disabled'
                    : account.popular
                    ? 'hv3-btn-primary'
                    : 'hv3-btn-ghost'
                }`}
              >
                {checkoutDisabled
                  ? (SALES_DISABLED ? 'Purchases Closed' : 'Coming Soon')
                  : directTradeseaIntent
                    ? 'Notify Me'
                    : neutralProviderBlock
                      ? 'Choose a Live Platform'
                    : isLoggedIn
                      ? 'Select Account'
                      : 'Get Started'}
              </Link>
            </div>
          ))}
        </div>

        { }
        <div className="acc-disclosure mt-12 mx-auto max-w-3xl rounded-2xl p-5 text-sm">
          <p className="font-semibold mb-2">Results may vary - the majority of evaluation accounts do not pass.</p>
          <p className="leading-relaxed">
            Pass rates differ substantially by account size, trader experience, and market conditions. Most traders who buy an evaluation account do not reach the profit target before breaching the trailing drawdown. Funded-account payouts depend on continued discipline against the same drawdown floor and the per-cycle minimums (8 trading days, 6 winning days at $130+, per-size caps of $1,000-$2,500 gross). Past performance - including the trader testimonials and payout amounts shown on this site - is not indicative of future results. Read our full <Link href="/legal/risk-disclosure" className="acc-link underline font-semibold">Risk Disclosure</Link> before purchasing.
          </p>
        </div>

        { }
        <div className="mt-12 text-center">
          <p className="acc-muted mb-4">
            Questions? Check out our{' '}
            <Link href="/rules" className="acc-link font-semibold">
              Trading Rules
            </Link>{' '}
            or{' '}
            <Link href="/legal/terms" className="acc-link font-semibold">
              Terms of Service
            </Link>
          </p>
          <p className="text-sm acc-faint">
            All funded accounts split profits 90/10 in your favor. Withdraw anytime after meeting payout requirements.
          </p>
        </div>
        </div>

        <FooterV3 />
      </div>

      {
 }
      <style jsx global>{`
        .acc-v4 { color-scheme: dark; }
        .acc-v4 .acc-ink { color: #f4f4f6; }
        .acc-v4 .acc-muted { color: rgba(244, 244, 246, 0.74); }
        .acc-v4 .acc-faint { color: rgba(244, 244, 246, 0.56); }
        .acc-v4 .acc-price { color: #dc143c; }
        .acc-v4 .acc-check { color: #34d399; }

        /* Toggle segmented control */
        .acc-v4 .acc-toggle {
          background: rgba(255, 255, 255, 0.04);
          border: 1px solid rgba(255, 255, 255, 0.09);
        }
        .acc-v4 .acc-toggle-btn { color: rgba(244, 244, 246, 0.64); }
        .acc-v4 .acc-toggle-btn:hover { color: #f4f4f6; }
        .acc-v4 .acc-toggle-btn.is-active {
          color: #fff;
          background: linear-gradient(180deg, #dc143c 0%, #c41e1e 100%);
          box-shadow: 0 0 22px -4px rgba(220, 20, 60, 0.6);
        }

        /* Style/billing description panel */
        .acc-v4 .acc-desc {
          background: rgba(16, 14, 19, 0.66);
          -webkit-backdrop-filter: blur(18px) saturate(140%);
          backdrop-filter: blur(18px) saturate(140%);
          border: 1px solid rgba(255, 255, 255, 0.09);
        }
        .acc-v4 .acc-desc strong { color: #f4f4f6; }
        .acc-v4 .acc-callout {
          background: rgba(220, 20, 60, 0.10);
          border: 1px solid rgba(220, 20, 60, 0.45);
          color: #ff90a4;
        }
        .acc-v4 .acc-callout strong { color: #ffd7df; }

        /* Pricing cards (mirror the v4 .hv3-card look from PricingV4) */
        .acc-v4 .acc-card { display: flex; flex-direction: column; }
        .acc-v4 .acc-card.is-popular {
          box-shadow: 0 0 0 1px rgba(220, 20, 60, 0.5), 0 30px 80px -30px rgba(0, 0, 0, 0.8);
        }
        .acc-v4 .acc-row { border-bottom: 1px solid rgba(255, 255, 255, 0.08); }
        .acc-v4 .acc-popular-badge {
          background: linear-gradient(90deg, #dc143c, #c41e1e);
          color: #fff;
          box-shadow: 0 0 22px -4px rgba(220, 20, 60, 0.7);
          white-space: nowrap;
        }
        .acc-v4 .acc-card .hv3-btn { margin-top: auto; }
        .acc-v4 .acc-btn-disabled {
          background: rgba(255, 255, 255, 0.06);
          color: rgba(244, 244, 246, 0.4);
          cursor: not-allowed;
          pointer-events: none;
        }

        /* Tradesea teaser */
        .acc-v4 .acc-teaser {
          background: rgba(16, 14, 19, 0.7);
          border: 1px solid rgba(220, 20, 60, 0.3);
          box-shadow: 0 20px 60px -30px rgba(0, 0, 0, 0.8);
        }
        .acc-v4 .acc-teaser-badge {
          background: rgba(220, 20, 60, 0.12);
          border: 1px solid rgba(220, 20, 60, 0.4);
          color: #ff90a4;
        }
        .acc-v4 .acc-teaser-mark { background: linear-gradient(135deg, #dc143c, #c41e1e); }
        .acc-v4 .acc-teaser-sub { color: rgba(255, 144, 164, 0.85); }
        /* Tradesea wordmark is BLACK ink — it needs a white plate to read on
           the dark teaser panel. */
        .acc-v4 .acc-teaser-logo {
          width: 132px;
          height: 52px;
          padding: 6px 10px;
          border-radius: 12px;
          background: #ffffff;
          border: 1px solid rgba(0, 0, 0, 0.1);
        }
        .acc-v4 .acc-teaser-logo img {
          max-width: 100%;
          max-height: 100%;
          object-fit: contain;
          display: block;
        }

        /* Notify / maintenance card */
        .acc-v4 .acc-notify {
          background: rgba(220, 20, 60, 0.08);
          border: 1px solid rgba(220, 20, 60, 0.35);
        }
        .acc-v4 .acc-notify-icon { background: rgba(220, 20, 60, 0.15); color: #ff90a4; }
        .acc-v4 .acc-notify-title { color: #ff90a4; }
        .acc-v4 .acc-input {
          background: rgba(255, 255, 255, 0.05);
          border: 1px solid rgba(255, 255, 255, 0.12);
          color: #f4f4f6;
        }
        .acc-v4 .acc-input::placeholder { color: rgba(244, 244, 246, 0.4); }
        .acc-v4 .acc-input:focus { border-color: rgba(220, 20, 60, 0.6); }
        .acc-v4 .acc-success {
          background: rgba(52, 211, 153, 0.1);
          border: 1px solid rgba(52, 211, 153, 0.4);
          color: #34d399;
        }

        /* Disclosure box */
        .acc-v4 .acc-disclosure {
          background: rgba(255, 255, 255, 0.04);
          border: 1px solid rgba(255, 255, 255, 0.09);
          color: rgba(244, 244, 246, 0.7);
        }
        .acc-v4 .acc-disclosure p:first-child { color: #f4f4f6; }

        /* Links */
        .acc-v4 .acc-link { color: #ff4d6d; transition: color 0.18s ease; }
        .acc-v4 .acc-link:hover { color: #ffd7df; text-decoration: underline; }
      `}</style>
    </div>
  )
}

export default function AccountsPage() {
  return (
    <Suspense fallback={
      <div className="hv4-skin hv4-page min-h-screen bg-black" aria-busy="true" />
    }>
      <AccountsPageContent />
    </Suspense>
  )
}
