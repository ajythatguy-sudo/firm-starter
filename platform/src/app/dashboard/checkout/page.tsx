'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect, useRef, Suspense } from 'react'
import { TurnstileWidget, type TurnstileHandle } from '@/components/TurnstileWidget'
import Link from 'next/link'
import Script from 'next/script'
import { useSearchParams, useRouter } from 'next/navigation'
import {
  ACCOUNT_RULES,
  PAYOUT_RULES,
  accountMaxPayoutGross,
  MAX_PAYABLE_FUNDED_ACCOUNTS,
  getAccountRules,
  contractLimitSummary,
  type AccountStyle,
} from '@/lib/accountRules'
import { PRODUCTS } from '@/lib/stripe'
import { restrictedDiscountCouponConfig, freeCouponSlotMatches, freeAccountCouponConfig } from '@/lib/promo'
import { getMetaPixelParams } from '@/lib/meta-pixel-client'
import { ALLOWED_COUNTRY_OPTIONS } from '@/lib/countries'
import {
  isTradeseaCheckedInComingSoon,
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
  isCheckoutProviderSubmissionCurrent,
} from '@/lib/checkout-provider-query-sync'
import { joinCheckoutAvailabilityWaitlist } from '@/lib/checkout-waitlist-client'
import { observeVisibilityOnce } from '@/lib/visibility-impression'
import { tradeseaPremiumNote } from '@/lib/tradesea-pricing'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

const SIZE_ID_TO_RULES_KEY: Record<string, keyof typeof ACCOUNT_RULES> = {
  '25k': 25000,
  '50k': 50000,
  '100k': 100000,
  '150k': 150000,
}

const toDollars = (cents: number) => cents / 100

const AUTHNET_ACCEPT_JS_URL = process.env.NEXT_PUBLIC_AUTHNET_SANDBOX === 'false'
  ? 'https://js.authorize.net/v1/Accept.js'
  : 'https://jstest.authorize.net/v1/Accept.js'

const MAINTENANCE_MODE = SALES_DISABLED || process.env.NEXT_PUBLIC_MAINTENANCE_MODE === 'true'

type CheckoutAccountCard = {
  id: string
  name: string
  size: number
  price: number
  profitTarget: number
  maxDrawdown: number
  contractLimit: number
  fundedContractLimit: number
  popular: boolean
  billingStyle: 'standard' | 'activation' | 'instant'
  activationFee: number
  isOneTime?: boolean

  drawdownType?: 'trailing' | 'eod'
  dailyLossLimit?: number | null
  fundedConsistencyPct?: number | null
}

const STANDARD_ACCOUNTS: CheckoutAccountCard[] = [
  { id: '25k', product: PRODUCTS.STANDARD_25K, popular: false },
  { id: '50k', product: PRODUCTS.STANDARD_50K, popular: true },
  { id: '100k', product: PRODUCTS.STANDARD_100K, popular: false },
  { id: '150k', product: PRODUCTS.STANDARD_150K, popular: false },
].map(({ id, product, popular }) => {
  const rules = getAccountRules(product.accountSize, 'track')
  return {
    id,
    name: product.name,
    size: product.accountSize,
    price: toDollars(product.priceMonthly),
    profitTarget: product.profitTarget,
    maxDrawdown: product.maxDrawdown,
    contractLimit: rules.evalContracts,
    fundedContractLimit: rules.fundedContracts,
    popular,
    billingStyle: 'standard' as const,
    activationFee: toDollars(product.activationFee),
  }
})

const ACTIVATION_ACCOUNTS: CheckoutAccountCard[] = [
  { id: '50k', product: PRODUCTS.ACTIVATION_50K, popular: true },
  { id: '100k', product: PRODUCTS.ACTIVATION_100K, popular: false },
  { id: '150k', product: PRODUCTS.ACTIVATION_150K, popular: false },
].map(({ id, product, popular }) => {
  const rules = getAccountRules(product.accountSize, 'track')
  return {
    id,
    name: `$${(product.accountSize / 1000)}K Activation`,
    size: product.accountSize,
    price: toDollars(product.priceMonthly),
    profitTarget: product.profitTarget,
    maxDrawdown: product.maxDrawdown,
    contractLimit: rules.evalContracts,
    fundedContractLimit: rules.fundedContracts,
    popular,
    billingStyle: 'activation' as const,
    activationFee: toDollars(product.activationFee),
  }
})

const INSTANT_FUNDED_ACCOUNTS: CheckoutAccountCard[] = [
  { id: '25k', product: PRODUCTS.INSTANT_FUNDED_25K, popular: false },
  { id: '50k', product: PRODUCTS.INSTANT_FUNDED_50K, popular: true },
  { id: '100k', product: PRODUCTS.INSTANT_FUNDED_100K, popular: false },
  { id: '150k', product: PRODUCTS.INSTANT_FUNDED_150K, popular: false },
].map(({ id, product, popular }) => {
  const rules = getAccountRules(product.accountSize, 'street')
  return {
    id,
    name: product.name,
    size: product.accountSize,
    price: toDollars(product.priceMonthly),
    profitTarget: product.profitTarget,
    maxDrawdown: rules.maxDrawdown,
    contractLimit: rules.fundedContracts,
    fundedContractLimit: rules.fundedContracts,
    popular,
    billingStyle: 'instant' as const,
    activationFee: toDollars(product.activationFee),
    isOneTime: true,

    drawdownType: 'trailing' as const,
    dailyLossLimit: rules.dailyLossLimit,
    fundedConsistencyPct: rules.fundedConsistencyPct,
  }
})

const STREET_ACCOUNTS: CheckoutAccountCard[] = [
  { id: '25k', product: PRODUCTS.STREET_25K, popular: false },
  { id: '50k', product: PRODUCTS.STREET_50K, popular: true },
  { id: '100k', product: PRODUCTS.STREET_100K, popular: false },
  { id: '150k', product: PRODUCTS.STREET_150K, popular: false },
].map(({ id, product, popular }) => {
  const rules = getAccountRules(product.accountSize, 'street')
  return {
    id,
    name: product.name,
    size: product.accountSize,
    price: toDollars(product.priceMonthly),
    profitTarget: product.profitTarget,
    maxDrawdown: rules.maxDrawdown,
    contractLimit: rules.evalContracts,
    fundedContractLimit: rules.fundedContracts,
    popular,
    billingStyle: 'standard' as const,
    activationFee: 0,
    drawdownType: rules.drawdownType,
    dailyLossLimit: rules.dailyLossLimit,
    fundedConsistencyPct: rules.fundedConsistencyPct,
  }
})

interface CheckoutPowerup {
  type: string
  label: string
  description: string
  usd?: number
  ruleKey: string | null
  scope: string
  pricePer100Usd?: number
  enabled?: boolean

  sessionBoost?: boolean
}

const POWERUP_META: Record<string, { icon: string; tagline: string }> = {
  mae: { icon: '🛡️', tagline: 'Drawdown breach forgiven - one shield, one save.' },
  bot: { icon: '🤖', tagline: 'Run your automation without a conduct flag.' },
  doubling: { icon: '📈', tagline: 'Press your size - doubling stays inside the rules.' },
  over_trading: { icon: '🔥', tagline: 'Trade as active as you want, flag-free.' },
  scheduled_event: { icon: '📰', tagline: 'Hold through news prints - no event penalty.' },
  profit_concentration: { icon: '🎯', tagline: 'Big single-trade wins count, no concentration cap.' },
  profit_bonus: { icon: '💰', tagline: 'Boost your payout ceiling for the cycle.' },
  _default: { icon: '⚡', tagline: 'Relax a rule and lift your ceiling.' },
}

const MOST_PICKED_POWERUPS = ['mae', 'over_trading']

function CheckoutContent() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const [authChecked, setAuthChecked] = useState(false)
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [emailVerified, setEmailVerified] = useState(true)

  const [guestEmail, setGuestEmail] = useState('')
  const [guestName, setGuestName] = useState('')
  const [emailTaken, setEmailTaken] = useState<boolean | null>(null)
  const [emailCheckBusy, setEmailCheckBusy] = useState(false)
  const [showInlineLogin, setShowInlineLogin] = useState(false)
  const [inlineLoginPassword, setInlineLoginPassword] = useState('')
  const [inlineLoginBusy, setInlineLoginBusy] = useState(false)
  const [inlineLoginError, setInlineLoginError] = useState<string | null>(null)
  const [inlineMagicSent, setInlineMagicSent] = useState(false)
  const initialStyle = (searchParams.get('style') as 'standard' | 'activation' | 'instant') || 'standard'
  const initialSize = searchParams.get('size') || '50k'

  const initialAccountStyle: AccountStyle =
    (searchParams.get('accountStyle') === 'street' || searchParams.get('style') === 'instant') ? 'street'
    : (searchParams.get('accountStyle') === 'track'
        || searchParams.get('style') === 'standard'
        || searchParams.get('style') === 'activation'
        || searchParams.get('billing')) ? 'track'
    : 'street'
  const [accountStyle, setAccountStyle] = useState<AccountStyle>(initialAccountStyle)

  const WC_ENABLED = process.env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED === 'true'

  const WC_PURCHASE_ENABLED = process.env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED === 'true'
  const wcComingSoon = WC_ENABLED && !WC_PURCHASE_ENABLED
  const initialProviderIntent = resolvePublicCheckoutProviderIntent(
    searchParams,
    { wealthchartsEnabled: WC_ENABLED && WC_PURCHASE_ENABLED },
  )
  const [customerProviderIntent, setCustomerProviderIntent] =
    useState<CustomerCheckoutProviderIntent>(initialProviderIntent)
  const [accountProvider, setAccountProvider] = useState<
    'volumetrica' | 'wealthcharts' | null
  >(initialProviderIntent.provider)
  const providerQueryFingerprint = checkoutProviderQueryFingerprint(searchParams)
  const syncedProviderQueryFingerprintRef = useRef(providerQueryFingerprint)
  const currentProviderQueryFingerprintRef = useRef(providerQueryFingerprint)
  const activeCardSubmissionRef = useRef<object | null>(null)
  currentProviderQueryFingerprintRef.current = providerQueryFingerprint
  const providerQuerySynchronized = isCheckoutProviderQuerySynchronized(
    syncedProviderQueryFingerprintRef.current,
    providerQueryFingerprint,
  )
  const effectiveCustomerProviderIntent =
    providerQuerySynchronized
      ? customerProviderIntent
      : initialProviderIntent
  const effectiveAccountProvider = effectiveCustomerProviderIntent.provider
  const providerAdmissionReady =
    providerQuerySynchronized && effectiveAccountProvider !== null
  const tradeseaPlatformOptionRef = useRef<HTMLButtonElement | null>(null)

  const tradeseaComingSoon = isTradeseaCheckedInComingSoon()

  const [selectedSize, setSelectedSize] = useState(
    initialStyle === 'activation' && initialSize === '25k' ? '50k' : initialSize
  )

  const [billingStyle, setBillingStyle] = useState<'standard' | 'activation' | 'instant'>(

    initialStyle === 'instant' ? 'instant' : initialAccountStyle === 'street' ? 'standard' : initialStyle
  )
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [checkoutReady, setCheckoutReady] = useState(false)
  const [hasAffiliateDiscount, setHasAffiliateDiscount] = useState(false)
  const [promoCode, setPromoCode] = useState('')
  const [promoApplied, setPromoApplied] = useState(false)
  const [promoValidating, setPromoValidating] = useState(false)
  const [serverDiscountRate, setServerDiscountRate] = useState<number>(0)
  const [resending, setResending] = useState(false)
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
  const turnstileRef = useRef<TurnstileHandle>(null)
  const [resendMsg, setResendMsg] = useState('')
  const [notifyEmail, setNotifyEmail] = useState('')
  const [notifySubmitted, setNotifySubmitted] = useState(false)
  const [notifyLoading, setNotifyLoading] = useState(false)
  const [notifyError, setNotifyError] = useState<string | null>(null)
  const platform = 0

  const paymentMethod = 'card' as const

  const MAX_CART_SLOTS = 5
  const [quantity, setQuantity] = useState(1)

  const wcGiveawayPromo = promoApplied &&
    freeAccountCouponConfig(promoCode.trim().toUpperCase())?.requiredProvider === 'wealthcharts'

  const providerTiles: {
    id: 'volumetrica' | 'wealthcharts' | null
    name: string
    sub: string
    comingSoon: boolean
  }[] = [
    { id: 'volumetrica', name: 'DeepCharts', sub: 'dxFeed · in-browser', comingSoon: false },
    ...(WC_ENABLED
      ? [{
          id: 'wealthcharts' as const,
          name: 'WealthCharts',
          sub: 'WealthCharts platform',
          comingSoon: wcComingSoon && !wcGiveawayPromo,
        }]
      : []),
    ...(tradeseaComingSoon
      ? [{ id: null, name: 'Tradesea', sub: 'Rithmic · Tradesea web app', comingSoon: true }]
      : []),
  ]

  useEffect(() => {

    if (!authChecked) return
    return observeVisibilityOnce(
      tradeseaPlatformOptionRef.current,
      () => trackTradeseaLaunchImpression('dashboard_checkout', {
        placement: 'platform_option',
      }),
    )
  }, [authChecked, tradeseaComingSoon])

  useEffect(() => {
    if (wcGiveawayPromo && quantity !== 1) setQuantity(1)
  }, [wcGiveawayPromo, quantity])

  useEffect(() => {
    if (!wcGiveawayPromo || !providerQuerySynchronized) return
    const giveawayProvider = resolveCheckoutProviderSelection(
      effectiveAccountProvider,
      'wealthcharts',
      'automatic',
    )
    if (
      giveawayProvider !== null
      && effectiveAccountProvider !== giveawayProvider
    ) {
      setCustomerProviderIntent({ kind: 'live', provider: giveawayProvider })
      setAccountProvider(giveawayProvider)
    }
    if (accountStyle !== 'street') setAccountStyle('street')
    if (billingStyle !== 'standard') setBillingStyle('standard')
    if (selectedSize !== '25k') setSelectedSize('25k')
  }, [
    wcGiveawayPromo,
    providerQuerySynchronized,
    effectiveAccountProvider,
    accountStyle,
    billingStyle,
    selectedSize,
  ])

  const [rulesModalSizeId, setRulesModalSizeId] = useState<string | null>(null)

  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')

  const [cardName, setCardName] = useState('')

  const [billingStreet, setBillingStreet] = useState('')
  const [billingCity, setBillingCity] = useState('')
  const [billingState, setBillingState] = useState('')
  const [billingZip, setBillingZip] = useState('')
  const [billingCountry, setBillingCountry] = useState('')
  const [cardProcessing, setCardProcessing] = useState(false)
  const [cardError, setCardError] = useState<string | null>(null)
  const [cardSuccess, setCardSuccess] = useState(false)
  const [orderId, setOrderId] = useState<string | null>(null)
  const [userEmail, setUserEmail] = useState('')

  useEffect(() => {
    if (!checkoutProviderQueryRequiresReset(
      syncedProviderQueryFingerprintRef.current,
      providerQueryFingerprint,
    )) return

    syncedProviderQueryFingerprintRef.current = providerQueryFingerprint
    setCustomerProviderIntent(initialProviderIntent)
    setAccountProvider(initialProviderIntent.provider)

    setCheckoutReady(false)
    setLoading(false)
    setCardNumber('')
    setCardExpiry('')
    setCardCvv('')
    setCardName('')
    setBillingStreet('')
    setBillingCity('')
    setBillingState('')
    setBillingZip('')
    setBillingCountry('')
    setTurnstileToken(null)
    setCardError(null)
    setCardSuccess(false)
    setOrderId(null)
  }, [
    initialProviderIntent.kind,
    initialProviderIntent.provider,
    providerQueryFingerprint,
  ])

  const [powerupCatalog, setPowerupCatalog] = useState<CheckoutPowerup[]>([])
  const [selectedPowerups, setSelectedPowerups] = useState<string[]>([])

  const [proAnswer, setProAnswer] = useState<'yes' | 'no' | null>(null)
  const isProfessional = proAnswer === 'yes'
  const togglePowerup = (type: string) => {
    setSelectedPowerups((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    )
    trackEvent('powerup_toggled', { powerupType: type })
  }

  const [riskAcknowledged, setRiskAcknowledged] = useState(false)
  const [simulatedAcknowledged, setSimulatedAcknowledged] = useState(false)

  const [noRefundAcknowledged, setNoRefundAcknowledged] = useState(false)

  const sessionIdRef = useRef<string>('')
  if (typeof window !== 'undefined' && !sessionIdRef.current) {
    try {
      const existing = sessionStorage.getItem('pf_checkout_sid')
      if (existing) sessionIdRef.current = existing
      else {
        const sid = 'sid_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10)
        sessionStorage.setItem('pf_checkout_sid', sid)
        sessionIdRef.current = sid
      }
    } catch {
      sessionIdRef.current = 'sid_' + Date.now().toString(36)
    }
  }

  const trackEvent = (eventType: string, metadata?: Record<string, unknown>) => {
    if (typeof window === 'undefined') return
    try {
      fetch('/api/track-checkout-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          eventType,
          accountSize: selectedSize,
          billingStyle,
          paymentMethod,
          metadata: metadata || null,
        }),
      }).catch(() => {})
    } catch {   }
  }

  useEffect(() => {

    trackEvent('page_loaded')

    trackEvent('size_selected', { size: selectedSize, source: 'initial' })
    trackEvent('payment_method_selected', { method: paymentMethod, source: 'initial' })

    fetch('/api/auth/me').then(async res => {
      if (res.ok) {
        const data = await res.json()
        setIsAuthenticated(true)
        setEmailVerified(data.user?.emailVerified ?? false)
        setUserEmail(data.user?.email || '')

        if (data.user?.referredBy && !promoCode) {
          setPromoCode(data.user.referredBy)
          validatePromoCode(data.user.referredBy)
        }
      } else {
        setIsAuthenticated(false)

        const refFromUrl = searchParams.get('ref')
        if (refFromUrl && /^[A-Z0-9_]{3,20}$/i.test(refFromUrl)) {
          setPromoCode(refFromUrl.toUpperCase())
          validatePromoCode(refFromUrl.toUpperCase())
        }
      }
      setAuthChecked(true)

      fetch('/api/track-checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountSize: selectedSize, billingStyle }),
      }).catch(() => {})
    }).catch(() => {
      setIsAuthenticated(false)
      setAuthChecked(true)
    })
  }, [router])

  useEffect(() => {
    fetch('/api/powerups', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return
        const data = await res.json()
        const catalog = data.powerups || {}
        setPowerupCatalog(Object.values(catalog) as CheckoutPowerup[])
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!rulesModalSizeId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRulesModalSizeId(null)
    }
    window.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [rulesModalSizeId])

  useEffect(() => {
    if (isAuthenticated) return
    const trimmed = guestEmail.trim().toLowerCase()
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailTaken(null)
      setShowInlineLogin(false)
      return
    }
    const timeoutId = setTimeout(async () => {
      setEmailCheckBusy(true)
      try {
        const res = await fetch('/api/auth/email-taken', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: trimmed }),
        })
        const data = await res.json()
        setEmailTaken(!!data.taken)
        if (data.taken) setShowInlineLogin(true)
      } catch {
        setEmailTaken(null)
      } finally {
        setEmailCheckBusy(false)
      }
    }, 500)
    return () => clearTimeout(timeoutId)
  }, [guestEmail, isAuthenticated])

  const inlineLogin = async () => {
    setInlineLoginError(null)
    setInlineLoginBusy(true)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: guestEmail.trim(), password: inlineLoginPassword }),
      })
      const data = await res.json()
      if (!res.ok) {
        setInlineLoginError(data.error || 'Login failed')
        return
      }

      const meRes = await fetch('/api/auth/me')
      if (meRes.ok) {
        const me = await meRes.json()
        setIsAuthenticated(true)
        setEmailVerified(me.user?.emailVerified ?? false)
        setUserEmail(me.user?.email || '')
        setShowInlineLogin(false)
        setEmailTaken(null)
      }
    } catch (err: any) {
      setInlineLoginError(err?.message || 'Network error')
    } finally {
      setInlineLoginBusy(false)
    }
  }

  const sendInlineMagicLink = async () => {
    setInlineLoginError(null)
    setInlineLoginBusy(true)
    try {
      await fetch('/api/auth/magic-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: guestEmail.trim() }),
      })
      setInlineMagicSent(true)
    } catch {
      setInlineMagicSent(true)
    } finally {
      setInlineLoginBusy(false)
    }
  }

  const ACCOUNTS =
    billingStyle === 'instant' ? INSTANT_FUNDED_ACCOUNTS :
    accountStyle === 'street' ? STREET_ACCOUNTS :
    billingStyle === 'activation' ? ACTIVATION_ACCOUNTS :
    STANDARD_ACCOUNTS
  const selected = ACCOUNTS.find(a => a.id === selectedSize) || ACCOUNTS[0]

  const activeTab: 'gas' | 'electric' | 'diesel' =
    billingStyle === 'instant' ? 'diesel' : accountStyle === 'street' ? 'electric' : 'gas'

  const TRADER_SHARE = 0.9
  const payoutPotentialNet = (acc: { maxDrawdown: number; size: number }) => {

    const grossCap = Math.min(accountMaxPayoutGross(acc.size), acc.maxDrawdown)
    return Math.round(grossCap * TRADER_SHARE)
  }

  const appliedRestrictedCfg = promoApplied ? restrictedDiscountCouponConfig(promoCode) : null

  const wcGiveawayComboMismatch = wcGiveawayPromo && (
    selectedSize !== '25k' || accountStyle !== 'street' || billingStyle !== 'standard' || effectiveAccountProvider !== 'wealthcharts'
  )
  const promoBlockedOnThisTier = (!!appliedRestrictedCfg && !freeCouponSlotMatches(appliedRestrictedCfg, {
    accountSize: selectedSize, billingStyle, accountStyle,
  })) || wcGiveawayComboMismatch
  const effectivePromoApplied = promoApplied && !promoBlockedOnThisTier

  const discountRate = effectivePromoApplied ? serverDiscountRate : 0
  const getDiscountedPrice = (price: number) =>
    effectivePromoApplied && discountRate > 0 ? Math.round(price * (1 - discountRate) * 100) / 100 : price

  const perUnitDisplayPrice = getDiscountedPrice(selected.price)
  const cartDisplayTotal = Math.round(perUnitDisplayPrice * quantity * 100) / 100

  const checkoutPowerups = powerupCatalog.filter(
    (p) =>
      p.type !== 'balance_boost' &&

      !p.sessionBoost &&
      p.enabled !== false &&
      typeof p.usd === 'number'
  )
  const selectedCheckoutPowerups = checkoutPowerups.filter((p) =>
    selectedPowerups.includes(p.type)
  )
  const powerupsSubtotal = selectedCheckoutPowerups.reduce(
    (sum, p) => sum + (p.usd ?? 0),
    0
  )

  const PRO_DATA_FEE = 1000
  const proDataFee = isProfessional ? PRO_DATA_FEE : 0

  const grandTotal = Math.round((cartDisplayTotal + powerupsSubtotal + proDataFee) * 100) / 100

  const validatePromoCode = async (code: string) => {
    setPromoValidating(true)
    setError(null)
    try {
      const res = await fetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, billingStyle }),
      })
      const data = await res.json()
      if (data.valid) {
        setServerDiscountRate(data.discountRate)
        setPromoApplied(true)

        const freeCfg = freeAccountCouponConfig(code)
        if (freeCfg?.requiredProvider === 'wealthcharts') {
          setAccountStyle('street')
          setBillingStyle('standard')
          if (freeCfg.requiredSize) setSelectedSize(`${freeCfg.requiredSize / 1000}k`)
          setQuantity(1)
        }
        trackEvent('promo_applied', { code, discountRate: data.discountRate, type: data.type })
      } else {
        setError(data.error || 'Invalid promo code')
        setPromoApplied(false)
      }
    } catch {
      setError('Failed to validate code')
      setPromoApplied(false)
    } finally {
      setPromoValidating(false)
    }
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30 dark:from-slate-950 dark:to-slate-900">
        <div className="spinner w-8 h-8" />
      </div>
    )
  }

  const startCheckout = async () => {
    if (activeCardSubmissionRef.current) {
      setError('Your previous payment attempt is still settling. Please wait.')
      setCheckoutReady(false)
      return
    }
    if (!providerQuerySynchronized) {
      setError('Your platform selection changed. Review it before continuing.')
      setCheckoutReady(false)
      return
    }
    if (effectiveAccountProvider === null) {
      setError(
        effectiveCustomerProviderIntent.kind === 'tradesea_coming_soon'
          ? 'Tradesea is coming soon. Choose a live platform to continue, or select Notify Me for launch access.'
          : 'Choose a supported live platform to continue.',
      )
      setCheckoutReady(false)
      return
    }
    setLoading(true)
    setError(null)

    if ((window as any).fbq) {
      (window as any).fbq('track', 'InitiateCheckout', {
        value: cartDisplayTotal,
        currency: 'USD',
        num_items: quantity,
        content_name: `${BRAND.name} ${selectedSize.toUpperCase()} ${billingStyle === 'instant' ? 'Instant Funded' : 'Evaluation'}`,
      })
    }

    setCheckoutReady(true)
    setCardError(null)
    setCardSuccess(false)
    setLoading(false)
  }

  const submitCardPayment = async () => {
    if (!providerQuerySynchronized) {
      setCardError('Your platform selection changed. Review it before submitting payment.')
      setCheckoutReady(false)
      return
    }
    const selectedCheckoutProvider = effectiveAccountProvider
    if (selectedCheckoutProvider === null) {
      setCardError(
        effectiveCustomerProviderIntent.kind === 'tradesea_coming_soon'
          ? 'Tradesea is coming soon and cannot be submitted for payment.'
          : 'Choose a supported live platform before submitting payment.',
      )
      setCheckoutReady(false)
      return
    }

    if (proAnswer === null) {
      setCardError('Please answer whether you are a professional trader before continuing.')
      return
    }
    if (!cardNumber || !cardExpiry || !cardCvv) {
      setCardError('Please fill in all card fields')
      return
    }

    const [expMonth, expYear] = cardExpiry.replace(/\s/g, '').split('/')
    if (!expMonth || !expYear) {
      setCardError('Invalid expiry format. Use MM/YY')
      return
    }
    if (activeCardSubmissionRef.current) return
    const cardSubmission = {}
    activeCardSubmissionRef.current = cardSubmission
    const admittedProviderQueryFingerprint = providerQueryFingerprint
    const cardSubmissionIsCurrent = () =>
      isCheckoutProviderSubmissionCurrent(
        activeCardSubmissionRef.current,
        cardSubmission,
        currentProviderQueryFingerprintRef.current,
        admittedProviderQueryFingerprint,
      )
    const finishCardSubmission = () => {
      if (activeCardSubmissionRef.current !== cardSubmission) return
      activeCardSubmissionRef.current = null
      setCardProcessing(false)
    }

    trackEvent('card_submitted')
    setCardProcessing(true)
    setCardError(null)

    const authData = {
      clientKey: process.env.NEXT_PUBLIC_AUTHNET_CLIENT_KEY || '',
      apiLoginID: process.env.NEXT_PUBLIC_AUTHNET_LOGIN_ID || '',
    }

    const cardData = {
      cardNumber: cardNumber.replace(/\s/g, ''),
      month: expMonth.padStart(2, '0'),
      year: expYear.length === 2 ? `20${expYear}` : expYear,
      cardCode: cardCvv,
    }

    try {

      const waitForAccept = async () => {
        for (let i = 0; i < 20; i++) {
          if ((window as any).Accept) return (window as any).Accept
          await new Promise(r => setTimeout(r, 250))
        }
        return null
      }
      const Accept = await waitForAccept()
      if (!cardSubmissionIsCurrent()) return

      const opaqueData = await new Promise<{ dataDescriptor: string; dataValue: string }>((resolve, reject) => {
        if (!Accept) {
          reject(new Error('Payment system not loaded. Please refresh and try again.'))
          return
        }
        Accept.dispatchData(
          { authData, cardData },
          (response: any) => {
            if (response.messages.resultCode === 'Error') {
              const errMsg = response.messages.message.map((m: any) => m.text).join('. ')
              reject(new Error(errMsg))
            } else {
              resolve(response.opaqueData)
            }
          }
        )
      })
      if (!cardSubmissionIsCurrent()) return

      const guestPayload = !isAuthenticated
        ? { guestEmail: guestEmail.trim(), guestName: guestName.trim(), referralCode: promoCode || undefined }
        : {}

      const cartBody = quantity > 1
        ? { items: [{ accountSize: selectedSize, billingStyle, qty: quantity }] }
        : { accountSize: selectedSize, billingStyle }

      const freshTurnstile = (await turnstileRef.current?.getToken().catch(() => null)) || turnstileToken || null
      if (!cardSubmissionIsCurrent()) return

      const { fbp: metaFbp, fbc: metaFbc } = getMetaPixelParams()
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...cartBody,

          accountStyle,

          accountProvider: selectedCheckoutProvider,
          platform,
          promoCode: promoCode || undefined,
          paymentMethod: 'card',

          selectedPowerups,

          professional: isProfessional,
          dataDescriptor: opaqueData.dataDescriptor,
          dataValue: opaqueData.dataValue,
          cardholderName: cardName.trim() || undefined,

          billingStreet: billingStreet.trim() || undefined,
          billingCity: billingCity.trim() || undefined,
          billingState: billingState.trim() || undefined,
          billingZip: billingZip.trim() || undefined,
          billingCountry: billingCountry || undefined,
          turnstileToken: freshTurnstile || undefined,
          fbp: metaFbp || undefined,
          fbc: metaFbc || undefined,

          acknowledgedRisk: riskAcknowledged,
          acknowledgedSimulated: simulatedAcknowledged,
          acknowledgedNoRefund: noRefundAcknowledged,
          ...guestPayload,
        }),
      })
      const admissionCurrentAfterFetch = cardSubmissionIsCurrent()
      const data = await res.json()
      if (!admissionCurrentAfterFetch || !cardSubmissionIsCurrent()) return
      if (res.status === 409 && data.requiresLogin) {
        setShowInlineLogin(true)
        setEmailTaken(true)
        setCardError('That email is already registered — log in below to continue.')
        return
      }

      if (!res.ok) throw new Error(data.error || 'Payment failed')

      setCardSuccess(true)
      setOrderId(data.orderId)
      trackEvent('card_succeeded', { orderId: data.orderId })

      const productSku = `${BRAND.name} ${selectedSize.toUpperCase()} ${billingStyle === 'instant' ? 'Instant Funded' : 'Evaluation'}`

      setTimeout(() => {
        if (
          currentProviderQueryFingerprintRef.current
          !== admittedProviderQueryFingerprint
        ) return
        const params = new URLSearchParams({
          status: 'success',
          orderId: data.orderId,
          amount: String(data.amountUsd ?? cartDisplayTotal),
          product: productSku,
        })
        router.push(`/dashboard/checkout/complete?${params.toString()}`)
      }, 2000)
    } catch (err: any) {
      if (!cardSubmissionIsCurrent()) return

      const rawMsg = err?.message?.trim()
      const friendly = 'Your card was declined. Double-check your card number, expiry, and CVV - or try a different card.'
      const decline = rawMsg && rawMsg.toLowerCase() !== 'payment failed'
        ? `${friendly} (${rawMsg})`
        : friendly
      setCardError(decline)
      trackEvent('card_failed', { error: err?.message || 'unknown' })
    } finally {
      finishCardSubmission()
    }
  }

  const changeSize = (id: string) => {
    setSelectedSize(id)
    setCheckoutReady(false)
    setOrderId(null)
    setCardSuccess(false)
    setCardError(null)
    trackEvent('size_selected', { size: id })
  }

  const changeBillingStyle = (style: 'standard' | 'activation' | 'instant') => {
    setBillingStyle(style)

    if (style === 'activation' && selectedSize === '25k') {
      setSelectedSize('50k')
    }
    setCheckoutReady(false)
    setOrderId(null)
    setCardSuccess(false)
    setCardError(null)
    trackEvent('billing_style_changed', { style })

    if (promoApplied && promoCode) {
      fetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoCode, billingStyle: style }),
      }).then(r => r.json()).then(data => {
        if (data.valid) setServerDiscountRate(data.discountRate)
      }).catch(() => {})
    }
  }

  const selectTab = (tab: 'gas' | 'electric' | 'diesel') => {
    if (tab === 'gas') {
      setAccountStyle('track')

      if (billingStyle === 'instant') changeBillingStyle('standard')
    } else if (tab === 'electric') {
      setAccountStyle('street')
      changeBillingStyle('standard')
    } else {
      setAccountStyle('street')
      changeBillingStyle('instant')
    }
    setCheckoutReady(false)
    setOrderId(null)
    setCardSuccess(false)
    setCardError(null)
    trackEvent('account_tab_changed', { tab })
  }

  return (
    <div className="min-h-screen py-8 px-4 bg-gradient-to-br from-slate-50 to-blue-50/30 dark:from-[#0a0a0b] dark:to-black">
      <div className="max-w-4xl mx-auto">
        <Link href="/dashboard" className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 text-sm mb-4 inline-block">
          &larr; Back to Dashboard
        </Link>

        {
 }
        <div className="relative mb-8 overflow-hidden rounded-2xl border border-slate-200 dark:border-[#DC143C]/25 bg-white dark:bg-gradient-to-br dark:from-[#15090c] dark:via-[#0c0c0e] dark:to-black p-6 sm:p-8">
          { }
          <div className="pointer-events-none absolute -top-24 -right-16 h-64 w-64 rounded-full bg-[#DC143C]/20 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-24 -left-16 h-56 w-56 rounded-full bg-[#DC143C]/10 blur-3xl" />
          <div className="relative">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#DC143C]/40 bg-[#DC143C]/10 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#DC143C]">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#DC143C] opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[#DC143C]" />
              </span>
              {billingStyle === 'instant' ? 'Instant Funded' : 'Get Funded'}
            </div>
            <h1 className="mt-4 text-4xl sm:text-5xl font-black tracking-tight text-slate-900 dark:text-white">
              <span className="bg-gradient-to-r from-[#DC143C] to-[#ff4d6d] bg-clip-text text-transparent drop-shadow-[0_0_25px_rgba(220,20,60,0.35)]">
                ${selected.size.toLocaleString()}
              </span>{' '}
              <span className="text-slate-700 dark:text-slate-200">buying power</span>
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm sm:text-base font-semibold text-slate-600 dark:text-slate-300">
              <span className="text-emerald-600 dark:text-emerald-400">Keep 90%</span>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <span>
                Up to{' '}
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  ${payoutPotentialNet(selected).toLocaleString()}
                </span>{' '}
                / cycle
              </span>
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                {billingStyle === 'instant' ? 'Start trading now' : 'Pass once, trade funded'}
              </span>
            </div>
          </div>
        </div>

        {MAINTENANCE_MODE && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/40 bg-amber-50 dark:bg-amber-950/30 p-6 mb-6">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-900/40 flex items-center justify-center flex-shrink-0">
                <svg className="w-5 h-5 text-amber-600 dark:text-amber-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11.42 15.17l-1.42 1.42a4.5 4.5 0 01-6.36-6.36l1.42-1.42M15.17 11.42l1.42-1.42a4.5 4.5 0 00-6.36-6.36l-1.42 1.42M8.5 15.5l7-7" />
                </svg>
              </div>
              <div className="flex-1">
                <p className="font-bold text-amber-700 dark:text-amber-400 text-lg">
                  {SALES_DISABLED ? 'New Purchases Unavailable' : 'Evaluations Temporarily Unavailable'}
                </p>
                <p className="text-slate-600 dark:text-slate-300 mt-1">
                  {SALES_DISABLED
                    ? 'Purchases are disabled in this environment. No payment can be submitted from this checkout.'
                    : "We are upgrading our payment system. Evaluation accounts will be available for purchase later today. Enter your email below and we'll notify you the moment checkout is live."}
                </p>
                {!SALES_DISABLED && (!notifySubmitted ? (
                  <div className="flex gap-2 mt-4">
                    <input
                      type="email"
                      value={notifyEmail}
                      onChange={(e) => {
                        setNotifyEmail(e.target.value)
                        setNotifyError(null)
                      }}
                      placeholder="your@example.com"
                      className="flex-1 px-4 py-2.5 border border-amber-200 dark:border-amber-900/40 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-transparent bg-white dark:bg-slate-900"
                    />
                    <button
                      onClick={async () => {
                        if (!notifyEmail || !notifyEmail.includes('@')) return
                        setNotifyLoading(true)
                        setNotifyError(null)
                        try {
                          const result = await joinCheckoutAvailabilityWaitlist(notifyEmail)
                          if (result.ok) {
                            setNotifySubmitted(true)
                          } else {
                            setNotifyError(result.error)
                          }
                        } finally {
                          setNotifyLoading(false)
                        }
                      }}
                      disabled={notifyLoading || !notifyEmail.includes('@')}
                      className="px-5 py-2.5 bg-amber-500 text-white font-semibold rounded-lg hover:bg-amber-600 transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {notifyLoading ? 'Submitting...' : 'Notify Me'}
                    </button>
                  </div>
                ) : (
                  <div className="mt-4 p-3 bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-900/40 rounded-lg">
                    <p className="text-green-700 dark:text-green-300 font-medium text-sm">You're on the list! We'll email you as soon as checkout is live.</p>
                  </div>
                ))}
                {!SALES_DISABLED && notifyError && !notifySubmitted && (
                  <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                    {notifyError}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {MAINTENANCE_MODE ? (
          <div className="text-center py-8 text-slate-400 dark:text-slate-500">
            <p className="text-sm">
              {SALES_DISABLED ? 'Checkout is closed.' : 'Checkout will be available shortly. Check back soon.'}
            </p>
          </div>
        ) : !checkoutReady || !providerAdmissionReady ? (
          <>
            {

 }
            <div className="flex flex-col sm:flex-row gap-2 mb-3">
              <button
                onClick={() => { if (!wcGiveawayPromo) selectTab('gas') }}
                disabled={wcGiveawayPromo}
                aria-disabled={wcGiveawayPromo}
                className={`flex-1 rounded-xl border px-4 py-3 font-semibold transition-all ${
                  activeTab === 'gas'
                    ? 'border-[#DC143C] bg-[#DC143C] text-white shadow-[0_4px_20px_-4px_rgba(220,20,60,0.5)]'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40'
                } ${wcGiveawayPromo ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                <div className="text-sm">Gas</div>
                <div className="text-xs opacity-70">Trailing drawdown · no daily loss limit · no consistency</div>
              </button>
              <button
                onClick={() => selectTab('electric')}
                className={`flex-1 rounded-xl border px-4 py-3 font-semibold transition-all ${
                  activeTab === 'electric'
                    ? 'border-[#DC143C] bg-[#DC143C] text-white shadow-[0_4px_20px_-4px_rgba(220,20,60,0.5)]'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40'
                }`}
              >
                <div className="text-sm">Electric</div>
                <div className="text-xs opacity-70">End-of-day drawdown, eval and funded · 30% consistency once funded</div>
              </button>
              <button
                onClick={() => { if (!wcGiveawayPromo) selectTab('diesel') }}
                disabled={wcGiveawayPromo}
                aria-disabled={wcGiveawayPromo}
                className={`relative flex-1 rounded-xl border px-4 py-3 font-semibold transition-all ${
                  activeTab === 'diesel'
                    ? 'border-[#DC143C] bg-[#DC143C] text-white shadow-[0_4px_20px_-4px_rgba(220,20,60,0.5)]'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40'
                } ${wcGiveawayPromo ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                <span className="absolute -top-2 -right-2 rounded-full border border-[#DC143C]/40 bg-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#DC143C] dark:bg-[#1a0a0e]">
                  New
                </span>
                <div className="text-sm">Diesel</div>
                <div className="text-xs opacity-70">Instant funded · Electric rules · no evaluation</div>
              </button>
            </div>

            {
 }
            {activeTab === 'gas' && (
            <div className="flex flex-col sm:flex-row gap-2 mb-6">
              <button
                onClick={() => changeBillingStyle('standard')}
                className={`flex-1 rounded-xl border px-4 py-3 font-semibold transition-all ${
                  billingStyle === 'standard'
                    ? 'border-[#DC143C] bg-[#DC143C] text-white shadow-[0_4px_20px_-4px_rgba(220,20,60,0.5)]'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40'
                }`}
              >
                <div className="text-sm">Standard</div>
                <div className="text-xs opacity-70">No activation fee</div>
              </button>
              <button
                onClick={() => { if (!wcGiveawayPromo) changeBillingStyle('activation') }}
                disabled={wcGiveawayPromo}
                aria-disabled={wcGiveawayPromo}
                className={`relative flex-1 rounded-xl border px-4 py-3 font-semibold transition-all ${
                  billingStyle === 'activation'
                    ? 'border-[#DC143C] bg-[#DC143C] text-white shadow-[0_4px_20px_-4px_rgba(220,20,60,0.5)]'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] text-slate-600 dark:text-slate-300 hover:border-[#DC143C]/40'
                } ${wcGiveawayPromo ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                <span className="absolute -top-2 -right-2 rounded-full bg-[#DC143C] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow-[0_0_12px_-2px_rgba(220,20,60,0.7)]">
                  Popular
                </span>
                <div className="text-sm">Activation</div>
                <div className="text-xs opacity-70">Lower price + $129 activation</div>
              </button>
            </div>
            )}

            {

 }
            {activeTab === 'electric' && (
              <div className="mb-6 flex items-start gap-3 rounded-xl border border-slate-200 dark:border-white/10 border-l-2 border-l-[#DC143C] bg-white dark:bg-white/[0.03] p-4 shadow-[0_4px_24px_-12px_rgba(0,0,0,0.12)]">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-[#DC143C]/10 text-[#DC143C]">
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" /></svg>
                </div>
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">Electric - End-of-Day Drawdown + 30% Consistency</p>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    An end-of-day trailing drawdown on the evaluation and once funded — the floor moves up only at session close, never intraday — no daily loss limit,
                    no consistency rule to pass the eval. Funded payouts enforce a {getAccountRules(50000, 'street').fundedConsistencyPct}% consistency
                    rule that <span className="font-semibold text-red-600 dark:text-red-400">auto-denies</span> a breaching request.
                    Funded contract limit tightens on the small sizes (25K &amp; 50K = 3 minis / 30 micros).
                    Same payout minimums: 8 trading days, 6 winning days ($130+ each), 90/10 profit split. Want it instant? Pick <strong>Diesel</strong>.
                  </p>
                </div>
              </div>
            )}

            { }
            {activeTab === 'gas' && billingStyle === 'activation' && (
              <div className="mb-6 flex items-start gap-3 rounded-xl border border-slate-200 dark:border-white/10 border-l-2 border-l-[#DC143C] bg-white dark:bg-white/[0.03] p-4 shadow-[0_4px_24px_-12px_rgba(0,0,0,0.12)]">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-[#DC143C]/10 text-[#DC143C]">
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                </div>
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">Lower Upfront Cost - Pay Activation Fee When You Pass</p>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    Save on your evaluation fee! When you pass, pay a one-time $129 activation fee to unlock your funded account.
                    Same great payout rules: 8 trading days, 6 winning days ($130+ each), 90/10 profit split.
                  </p>
                </div>
              </div>
            )}
            {activeTab === 'diesel' && (
              <div className="mb-6 flex items-start gap-3 rounded-xl border border-slate-200 dark:border-white/10 border-l-2 border-l-[#DC143C] bg-white dark:bg-white/[0.03] p-4 shadow-[0_4px_24px_-12px_rgba(0,0,0,0.12)]">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-[#DC143C]/10 text-[#DC143C]">
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" /></svg>
                </div>
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">Diesel - Instant Funded</p>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                    Skip the evaluation — get funded immediately. Diesel uses a <strong>trailing (intraday) drawdown</strong> — the same drawdown style as Gas, not end-of-day —
                    with {getAccountRules(50000, 'street').fundedConsistencyPct}% consistency on payouts, a 50% single-trade MAE limit, and no daily loss limit.
                    Funded contract limit is 3 minis / 30 micros on 25K &amp; 50K (5 / 50 on 100K &amp; 150K).
                    No profit target, no evaluation — same payout minimums: 8 trading days, 6 winning days ($130+ each), 90/10 profit split.
                  </p>
                </div>
              </div>
            )}

            {

 }
            {(WC_ENABLED || tradeseaComingSoon) && (
              <div className="mb-6">
                <p className="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-300">Trading platform</p>
                <div className="grid grid-cols-2 gap-3">
                  {providerTiles.map((p) => {
                    const selected =
                      p.id !== null && effectiveAccountProvider === p.id
                    const blockedTradeseaIntent =
                      p.id === null
                      && effectiveCustomerProviderIntent.kind === 'tradesea_coming_soon'

                    const giveawayLocked = wcGiveawayPromo && p.id !== 'wealthcharts'
                    const tileDisabled = p.comingSoon || giveawayLocked
                    return (
                      <button
                        key={p.name}
                        type="button"
                        ref={p.id === null ? tradeseaPlatformOptionRef : undefined}
                        onClick={() => {
                          const selectedProvider = p.id
                          if (!tileDisabled && selectedProvider) {
                            setCustomerProviderIntent({
                              kind: 'live',
                              provider: selectedProvider,
                            })
                            setAccountProvider((current) =>
                              resolveCheckoutProviderSelection(current, selectedProvider, 'explicit'),
                            )
                          }
                        }}
                        disabled={tileDisabled}
                        aria-disabled={tileDisabled}
                        title={p.comingSoon ? `${p.name} is coming soon` : giveawayLocked ? 'Giveaway codes redeem on WealthCharts only' : undefined}
                        className={`rounded-xl border p-3 text-left transition-colors ${selected
                          ? 'border-[#DC143C] bg-[#DC143C]/5 ring-1 ring-[#DC143C]'
                          : blockedTradeseaIntent
                          ? 'border-amber-400/60 bg-amber-500/5 ring-1 ring-amber-400/30'
                          : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] hover:border-slate-300'} ${tileDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900 dark:text-white">{p.name}</span>
                          {p.comingSoon && (
                            <span className="text-[9px] font-bold uppercase tracking-widest rounded-full px-2 py-0.5 bg-slate-100 dark:bg-white/10 text-slate-500 dark:text-white/70 border border-slate-200 dark:border-white/15">
                              Coming Soon
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">{p.sub}</div>
                      </button>
                    )
                  })}
                </div>
                {wcComingSoon && !wcGiveawayPromo && (
                  <p className="mt-2 text-xs text-slate-500 dark:text-white/50">WealthCharts is coming soon — available soon.</p>
                )}
                {tradeseaComingSoon && (
                  <p className="mt-2 text-xs text-slate-500 dark:text-white/50">
                    Tradesea is coming soon — {tradeseaPremiumNote()}.{' '}
                    <Link
                      href="/accounts/tradesea#waitlist"
                      className="underline font-semibold text-amber-600 dark:text-amber-400"
                      onClick={() => trackTradeseaComingSoonClick('dashboard_checkout', {
                        placement: 'platform_option',
                      })}
                    >
                      Notify Me
                    </Link>
                  </p>
                )}
                {wcGiveawayPromo
                    && effectiveCustomerProviderIntent.kind === 'tradesea_coming_soon' ? (
                  <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
                    Giveaway recognized. Your Tradesea request remains Coming Soon; choose WealthCharts explicitly to redeem it.
                  </p>
                ) : wcGiveawayPromo && effectiveAccountProvider === null ? (
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                    Giveaway recognized. Choose WealthCharts explicitly to redeem it.
                  </p>
                ) : wcGiveawayPromo && (
                  <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400">Giveaway code applied - your FREE 25K Electric evaluation on WealthCharts is locked in. No other options apply to this code.</p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-8 pt-3">
              {ACCOUNTS.map((acc) => {

                const sizeLocked = wcGiveawayPromo && acc.id !== '25k'
                return (
                <div
                  key={acc.id}
                  onClick={() => { if (!sizeLocked) changeSize(acc.id) }}
                  aria-disabled={sizeLocked}
                  className={`group relative rounded-2xl border p-5 transition-colors duration-150 ${sizeLocked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${
                    selectedSize === acc.id
                      ? 'border-[#DC143C] ring-2 ring-[#DC143C]/40 shadow-[0_8px_40px_-8px_rgba(220,20,60,0.5)] bg-white dark:bg-gradient-to-b dark:from-[#180a0e] dark:to-[#0a0507] z-10'
                      : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] shadow-[0_4px_24px_-12px_rgba(0,0,0,0.12)] hover:border-[#DC143C]/50 hover:shadow-[0_8px_28px_-10px_rgba(220,20,60,0.3)]'
                  }`}
                >
                  { }
                  {selectedSize === acc.id && (
                    <span className="pointer-events-none absolute left-5 right-5 top-0 h-[2px] rounded-full bg-gradient-to-r from-transparent via-[#DC143C] to-transparent" />
                  )}
                  {acc.popular && (
                    <div className="absolute -top-3 left-4 z-20">
                      <span className="bg-[#DC143C] text-white text-xs font-bold px-3 py-1 rounded-full shadow-[0_0_14px_-2px_rgba(220,20,60,0.7)]">Most Popular</span>
                    </div>
                  )}

                  <div className="flex items-start justify-between mb-4 pt-2">
                    <div>
                      <h3 className="text-xl font-bold">{acc.name}</h3>
                      <p className="text-slate-500 dark:text-slate-400 text-sm">Simulated Futures Account</p>
                    </div>
                    <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all ${
                      selectedSize === acc.id ? 'border-[#DC143C] bg-[#DC143C] shadow-[0_0_10px_-1px_rgba(220,20,60,0.7)]' : 'border-slate-300 dark:border-white/20'
                    }`}>
                      {selectedSize === acc.id && (
                        <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                      )}
                    </div>
                  </div>

                  <div className="flex items-baseline gap-2 mb-4">
                    {effectivePromoApplied ? (
                      <>
                        <span className="text-3xl font-bold text-emerald-600 dark:text-emerald-400">${getDiscountedPrice(acc.price)}</span>
                        <span className="text-lg text-slate-400 dark:text-slate-500 line-through">${acc.price}</span>
                        <span className="text-slate-500 dark:text-slate-400">one-time</span>
                      </>
                    ) : (
                      <>
                        <span className="text-3xl font-bold">${acc.price}</span>
                        <span className="text-slate-500 dark:text-slate-400">one-time</span>
                      </>
                    )}
                  </div>

                  {acc.activationFee > 0 && (
                    <div className="mb-3 rounded-lg border-l-2 border-slate-300 dark:border-white/15 bg-slate-50 dark:bg-white/[0.04] py-1.5 pl-2.5 pr-2 text-[11px] text-slate-600 dark:text-slate-300">
                      + ${acc.activationFee} activation fee <span className="text-slate-400 dark:text-slate-500">(paid after passing)</span>
                    </div>
                  )}

                  {
 }
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setRulesModalSizeId(acc.id) }}
                    className="mb-3 inline-flex items-center gap-1 rounded-full border border-[#DC143C]/30 bg-[#DC143C]/5 px-2.5 py-1 text-xs font-semibold text-[#DC143C] transition-colors hover:bg-[#DC143C]/10 hover:border-[#DC143C]/50"
                  >
                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" /></svg>
                    View rules
                  </button>

                  <div className="mb-4 flex items-center justify-between rounded-lg border-l-2 border-[#DC143C] bg-slate-50 dark:bg-white/[0.04] py-2 pl-3 pr-3">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Payout cap</span>
                    <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      ${payoutPotentialNet(acc).toLocaleString()}<span className="text-slate-400 dark:text-slate-500 font-medium">/cycle</span>
                    </span>
                  </div>

                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-slate-500 dark:text-slate-400">Account Size</span>
                      <span className="font-mono font-semibold">${acc.size.toLocaleString()}</span>
                    </div>
                    {billingStyle === 'instant' ? (
                      <div className="flex justify-between">
                        <span className="text-slate-500 dark:text-slate-400">Status</span>
                        <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">Funded</span>
                      </div>
                    ) : (
                      <div className="flex justify-between">
                        <span className="text-slate-500 dark:text-slate-400">Profit Target</span>
                        <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">${acc.profitTarget.toLocaleString()}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-slate-500 dark:text-slate-400">
                        {acc.drawdownType === 'eod' ? 'Max Drawdown (EOD)' : 'Max Drawdown'}
                      </span>
                      <span className="font-mono font-semibold text-red-600 dark:text-red-400">${acc.maxDrawdown.toLocaleString()}</span>
                    </div>
                    {acc.drawdownType === 'eod' && typeof acc.dailyLossLimit === 'number' && (
                      <div className="flex justify-between">
                        <span className="text-slate-500 dark:text-slate-400">Daily Loss Limit</span>
                        <span className="font-mono font-semibold text-red-600 dark:text-red-400">${acc.dailyLossLimit.toLocaleString()}</span>
                      </div>
                    )}
                    {'contractLimit' in acc && acc.contractLimit && (
                      <div className="flex justify-between">
                        <span className="text-slate-500 dark:text-slate-400">Contract Limit</span>
                        <span className="font-mono font-semibold text-amber-600 dark:text-amber-400">
                          {billingStyle === 'instant' || acc.contractLimit === acc.fundedContractLimit
                            ? `${acc.contractLimit} minis / ${acc.contractLimit * 10} micros`
                            : `${acc.contractLimit} eval / ${acc.fundedContractLimit} funded`}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400 space-y-1">
                    {billingStyle === 'instant' ? (
                      <>
                        <p>&#10003; Start trading immediately — no evaluation</p>
                        <p>&#10003; Trailing (intraday) drawdown · no daily loss limit</p>
                        {typeof acc.fundedConsistencyPct === 'number' && (
                          <p>&#10003; {acc.fundedConsistencyPct}% payout consistency · 50% single-trade MAE</p>
                        )}
                        <p>&#10003; {acc.fundedContractLimit} minis / {acc.fundedContractLimit * 10} micros per side</p>
                        <p>&#10003; 90/10 profit split</p>
                      </>
                    ) : (
                      <>
                        <p>&#10003; 8 trading days minimum</p>
                        <p>&#10003; 6 winning days ($130+ each)</p>
                        <p>&#10003; 90/10 profit split</p>
                        {acc.drawdownType === 'eod' ? (
                          <>
                            <p>&#10003; No consistency rule to pass the eval</p>
                            {typeof acc.fundedConsistencyPct === 'number' && (
                              <p>&#10003; {acc.fundedConsistencyPct}% consistency required on funded payouts</p>
                            )}
                          </>
                        ) : null}
                        {'contractLimit' in acc && acc.contractLimit && (
                          acc.contractLimit === acc.fundedContractLimit
                            ? <p>&#10003; {acc.contractLimit} minis / {acc.contractLimit * 10} micros per side</p>
                            : <p>&#10003; {acc.contractLimit} minis / {acc.contractLimit * 10} micros eval · {acc.fundedContractLimit} minis / {acc.fundedContractLimit * 10} micros funded</p>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )})}
            </div>

            {

 }
            {checkoutPowerups.length > 0 && (
              <div className="card mb-6 border-slate-200 dark:border-slate-700">
                <div className="mb-4 flex items-end justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold flex items-center gap-2">
                      <span className="text-[#DC143C]">⚡</span> Stack Your Edge
                    </h3>
                    <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                      Level up your account - each boost relaxes a rule and lifts your ceiling.
                    </p>
                  </div>
                  {selectedCheckoutPowerups.length > 0 && (
                    <span className="whitespace-nowrap rounded-full bg-[#DC143C]/10 px-3 py-1 text-xs font-bold text-[#DC143C]">
                      +${powerupsSubtotal.toLocaleString()} added
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                  {checkoutPowerups.map((p) => {
                    const selected = selectedPowerups.includes(p.type)
                    const meta = POWERUP_META[p.type] || POWERUP_META._default
                    const mostPicked = MOST_PICKED_POWERUPS.includes(p.type)
                    return (
                      <button
                        key={p.type}
                        type="button"
                        onClick={() => togglePowerup(p.type)}
                        aria-pressed={selected}
                        className={`group relative w-full text-left p-4 rounded-xl border transition-colors duration-150 flex items-start gap-3 cursor-pointer ${
                          selected
                            ? 'border-[#DC143C] ring-2 ring-[#DC143C]/40 bg-gradient-to-br from-[#DC143C]/[0.08] to-transparent dark:from-[#DC143C]/[0.12] dark:to-white/[0.02] shadow-[0_4px_24px_-8px_rgba(220,20,60,0.5)]'
                            : 'border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.03] hover:border-[#DC143C]/50 hover:shadow-[0_4px_18px_-10px_rgba(220,20,60,0.4)]'
                        }`}
                      >
                        {selected && (
                          <span className="pointer-events-none absolute left-5 right-5 top-0 h-[2px] rounded-full bg-gradient-to-r from-transparent via-[#DC143C] to-transparent" />
                        )}
                        {mostPicked && !selected && (
                          <span className="absolute -top-2 right-3 z-20 rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-black">
                            Most picked
                          </span>
                        )}
                        { }
                        <div className={`mt-0.5 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-lg transition-all ${
                          selected
                            ? 'bg-[#DC143C] text-white shadow-[0_0_12px_-2px_rgba(220,20,60,0.7)]'
                            : 'bg-slate-100 dark:bg-white/[0.06] border border-transparent dark:border-white/5 text-slate-500 dark:text-slate-300 group-hover:text-[#DC143C]'
                        }`}>
                          {meta.icon}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-sm">{p.label}</span>
                            <span className={`font-mono font-bold text-sm whitespace-nowrap ${
                              selected ? 'text-[#DC143C]' : 'text-slate-700 dark:text-slate-300'
                            }`}>
                              +${(p.usd ?? 0).toLocaleString()}
                            </span>
                          </div>
                          <p className="text-xs font-medium text-slate-600 dark:text-slate-300 mt-0.5">{meta.tagline}</p>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1 leading-snug">{p.description}</p>
                          <span className={`mt-2 inline-flex items-center gap-1 text-[11px] font-bold ${
                            selected ? 'text-[#DC143C]' : 'text-slate-400 dark:text-slate-500'
                          }`}>
                            {selected ? (
                              <>
                                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
                                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                </svg>
                                Added to your edge
                              </>
                            ) : (
                              <>+ Add boost</>
                            )}
                          </span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            { }
            <div className="card mb-6 border-slate-200 dark:border-slate-700">
              <h3 className="font-semibold mb-3">Trading Platform</h3>
              <div className="px-3 py-3 bg-primary/5 rounded-lg border border-primary/20">
                <div className="flex items-center gap-3">
                  <div className="w-2 h-2 bg-primary rounded-full" />
                  <div>
                    <div className="font-medium text-sm">DeepCharts</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Powered by Volumetrica Trading</div>
                  </div>
                </div>
                <div className="mt-2 ml-5 flex gap-3 text-xs text-slate-600 dark:text-slate-300">
                  <span>&#8226; VolSys</span>
                  <span>&#8226; VolBook</span>
                </div>
              </div>
            </div>

            { }
            <div className="card mb-6 border-slate-200 dark:border-slate-700">
              <h3 className="font-semibold mb-3 text-sm">Have a promo code?</h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={promoCode}
                  onChange={(e) => {
                    setPromoCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))
                    setPromoApplied(false)
                    setError(null)
                  }}
                  placeholder="Enter code"
                  className="flex-1 px-3 py-2 border border-slate-200 dark:border-slate-700 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                  maxLength={20}
                  disabled={promoApplied}
                />
                {promoApplied ? (
                  <button
                    onClick={() => { setPromoCode(''); setPromoApplied(false); setServerDiscountRate(0) }}
                    className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:bg-slate-700 transition-colors"
                  >
                    Clear
                  </button>
                ) : (
                  <button
                    onClick={() => { if (promoCode) validatePromoCode(promoCode) }}
                    disabled={!promoCode || promoValidating}
                    className="px-4 py-2 text-sm font-medium rounded-lg bg-[#DC143C] text-white hover:bg-[#B91C1C] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {promoValidating ? 'Checking...' : 'Apply'}
                  </button>
                )}
              </div>
              {promoApplied && promoCode && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-2 font-medium">
                  Code &quot;{promoCode}&quot; applied — {Math.round(discountRate * 100)}% off!
                </p>
              )}
            </div>

            {

 }
            {!isAuthenticated && (
              <div className="card mb-6 border-slate-200 dark:border-slate-700">
                <h3 className="font-semibold mb-3 text-sm">Your details</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-2">
                  <div>
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Email</label>
                    <input
                      type="email"
                      autoComplete="email"
                      className="input mt-1"
                      placeholder="you@example.com"
                      value={guestEmail}
                      onChange={e => { setGuestEmail(e.target.value); setEmailTaken(null); setShowInlineLogin(false) }}
                      required
                    />
                    <div className="text-[11px] text-slate-400 mt-1 min-h-[14px]">
                      {emailCheckBusy ? 'Checking…' : emailTaken === true ? 'Already registered — log in below.' : ''}
                    </div>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Full name</label>
                    <input
                      type="text"
                      autoComplete="name"
                      className="input mt-1"
                      placeholder="Alex Smith"
                      value={guestName}
                      onChange={e => setGuestName(e.target.value)}
                      required
                      minLength={2}
                    />
                    <div className="text-[11px] text-slate-400 mt-1">
                      We'll create your account when payment succeeds — set a password from the welcome email.
                    </div>
                  </div>
                </div>

                {showInlineLogin && (
                  <div className="mt-4 p-4 rounded-lg border border-amber-200 dark:border-amber-900/40 bg-amber-50 dark:bg-amber-950/30">
                    <div className="text-sm font-semibold mb-2">Looks like you already have an account.</div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mb-3">
                      Sign in with <strong>{guestEmail}</strong> to keep your existing accounts and checkout history.
                    </p>
                    {inlineLoginError && (
                      <div className="text-xs text-red-600 mb-2">{inlineLoginError}</div>
                    )}
                    {inlineMagicSent ? (
                      <div className="text-xs text-emerald-700">
                        Check your inbox — sign-in link sent (expires in 15 minutes).
                      </div>
                    ) : (
                      <>
                        <input
                          type="password"
                          autoComplete="current-password"
                          className="input mb-2"
                          placeholder="Your password"
                          value={inlineLoginPassword}
                          onChange={e => setInlineLoginPassword(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') inlineLogin() }}
                        />
                        <div className="flex gap-2">
                          <button
                            onClick={inlineLogin}
                            disabled={inlineLoginBusy || !inlineLoginPassword}
                            className="btn btn-primary flex-1 text-sm disabled:opacity-50"
                          >
                            {inlineLoginBusy ? <span className="spinner" /> : 'Sign in & continue'}
                          </button>
                          <button
                            onClick={sendInlineMagicLink}
                            disabled={inlineLoginBusy}
                            className="btn flex-1 text-sm border border-slate-300 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Email me a link
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {

 }
            <div className="mb-3 flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Quantity</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {wcGiveawayPromo ? 'Giveaway codes redeem exactly ONE free account.' : `Buy up to ${MAX_CART_SLOTS} of the same account in one charge.`}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setQuantity(q => Math.max(1, q - 1))}
                    disabled={quantity <= 1 || loading || wcGiveawayPromo}
                    aria-label="Decrease quantity"
                    className="w-9 h-9 rounded-md bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-bold text-lg leading-none hover:border-slate-400 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    −
                  </button>
                  <div className="w-10 text-center font-bold text-lg text-slate-900 dark:text-slate-100 tabular-nums">{quantity}</div>
                  <button
                    type="button"
                    onClick={() => setQuantity(q => Math.min(MAX_CART_SLOTS, q + 1))}
                    disabled={quantity >= MAX_CART_SLOTS || loading || wcGiveawayPromo}
                    aria-label="Increase quantity"
                    className="w-9 h-9 rounded-md bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-bold text-lg leading-none hover:border-slate-400 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    +
                  </button>
                </div>
              </div>

            <div className="card mb-4 border-amber-200 dark:border-amber-900/40 bg-amber-50/60 dark:bg-amber-950/20 p-4">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 mb-3">Before you continue</p>
              <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200 mb-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={riskAcknowledged}
                  onChange={(e) => {
                    setRiskAcknowledged(e.target.checked)
                    if (e.target.checked) trackEvent('risk_acknowledged')
                  }}
                  className="mt-0.5 h-4 w-4 flex-shrink-0 rounded border-slate-300 text-red-600 focus:ring-2 focus:ring-red-500"
                />
                <span>
                  I have read the{' '}
                  <Link href="/legal/risk-disclosure" target="_blank" className="text-red-600 hover:underline">Risk Disclosure</Link>
                  {' '}and I understand that futures trading involves substantial risk of loss.
                </span>
              </label>
              <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={simulatedAcknowledged}
                  onChange={(e) => {
                    setSimulatedAcknowledged(e.target.checked)
                    if (e.target.checked) trackEvent('simulated_acknowledged')
                  }}
                  className="mt-0.5 h-4 w-4 flex-shrink-0 rounded border-slate-300 text-red-600 focus:ring-2 focus:ring-red-500"
                />
                <span>
                  I understand that <strong>all trading on {BRAND.name} is simulated</strong>. Payouts are paid by {BRAND.name} from firm cash based on simulator performance under the 90/10 profit split - {BRAND.name} is the counterparty to every trade and is not a registered broker-dealer.
                </span>
              </label>
              <label className="mt-2.5 flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={noRefundAcknowledged}
                  onChange={(e) => {
                    setNoRefundAcknowledged(e.target.checked)
                    if (e.target.checked) trackEvent('no_refund_acknowledged')
                  }}
                  className="mt-0.5 h-4 w-4 flex-shrink-0 rounded border-slate-300 text-red-600 focus:ring-2 focus:ring-red-500"
                />
                <span>
                  I understand that <strong>all sales are final and this purchase is non-refundable</strong>, whether or not I place a trade, and I have read and agree to the{' '}
                  <Link href="/legal/refund-policy" target="_blank" className="text-red-600 hover:underline">Refund Policy</Link>.
                </span>
              </label>
            </div>

            {(() => {
              const guestFieldsValid =
                isAuthenticated ||
                (!!guestEmail.trim() &&
                  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail.trim()) &&
                  !!guestName.trim() && guestName.trim().length >= 2 &&
                  emailTaken !== true)
              const acknowledgmentsComplete = riskAcknowledged && simulatedAcknowledged && noRefundAcknowledged
              const ctaReady = guestFieldsValid && acknowledgmentsComplete && providerAdmissionReady
              const cartLabelSuffix = quantity > 1 ? ` (${quantity} accounts)` : ''
              return (
                <button
                  onClick={startCheckout}
                  disabled={loading || cardProcessing || !guestFieldsValid || !acknowledgmentsComplete || !providerAdmissionReady}
                  className={`relative w-full overflow-hidden text-lg py-4 font-bold rounded-xl text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                    ctaReady && !loading
                      ? 'bg-gradient-to-r from-[#DC143C] to-[#ff3355] shadow-[0_0_28px_-4px_rgba(220,20,60,0.6)] hover:shadow-[0_0_36px_-2px_rgba(220,20,60,0.8)] hover:-translate-y-0.5 animate-pulse'
                      : 'bg-[#DC143C]'
                  }`}
                >
                  {!providerQuerySynchronized ? 'Review updated platform selection' :
                    loading ? 'Preparing...' :
                    effectiveCustomerProviderIntent.kind === 'tradesea_coming_soon'
                      ? 'Tradesea is coming soon — Notify Me or choose a live platform' :
                    effectiveAccountProvider === null
                      ? 'Choose a supported live platform' :
                    !guestFieldsValid && !isAuthenticated ? 'Enter email & name above to continue' :
                    !acknowledgmentsComplete ? 'Acknowledge the risk + simulated-trading notices above' :
                    `Pay $${grandTotal.toLocaleString()}${cartLabelSuffix} - Get Funded`}
                </button>
              )
            })()}

            <p className="text-xs text-slate-400 dark:text-slate-500 text-center mt-3">
              Secure card payment powered by Authorize.net
            </p>

            {error && (
              <div className="mt-4 p-4 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 rounded-lg text-red-600 dark:text-red-400 text-sm">{error}</div>
            )}
          </>
        ) : (
          <>
            {hasAffiliateDiscount && (
              <div className="mb-6 flex items-start gap-3 rounded-xl border border-slate-200 dark:border-white/10 border-l-2 border-l-[#DC143C] bg-white dark:bg-white/[0.03] p-4 shadow-[0_4px_24px_-12px_rgba(0,0,0,0.12)]">
                <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-[#DC143C]/10 text-[#DC143C]">
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                </div>
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">Referral Discount Applied!</p>
                  <p className="text-sm text-slate-600 dark:text-slate-400">Your affiliate discount has been applied to the total.</p>
                </div>
              </div>
            )}

            <div className="card mb-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-semibold">Order Summary</h2>
                <button onClick={() => { setCheckoutReady(false); setOrderId(null); setCardSuccess(false) }} className="text-sm text-primary hover:underline">Change Plan</button>
              </div>
              <div className="flex justify-between items-center py-3 border-b border-slate-200 dark:border-slate-700">
                <div>
                  <div className="font-medium">{selected.name}{quantity > 1 ? ` × ${quantity}` : ''}</div>
                  <div className="text-sm text-slate-500 dark:text-slate-400">
                    One-time payment{quantity > 1 ? ` · $${perUnitDisplayPrice} each` : ''}
                  </div>
                </div>
                <div className="font-mono font-semibold">
                  {(effectivePromoApplied && discountRate > 0) || hasAffiliateDiscount ? (
                    <span className="flex items-baseline gap-2">
                      <span className="text-emerald-600 dark:text-emerald-400">${cartDisplayTotal}</span>
                      <span className="text-sm text-slate-400 dark:text-slate-500 line-through font-normal">${selected.price * quantity}.00</span>
                    </span>
                  ) : (
                    <>${selected.price * quantity}.00</>
                  )}
                </div>
              </div>
              {selected.activationFee > 0 && (
                <div className="mt-2 rounded-lg border-l-2 border-[#DC143C] bg-slate-50 dark:bg-white/[0.04] py-2.5 pl-3 pr-3 text-sm">
                  <p className="mb-1 font-semibold text-slate-900 dark:text-white">+ ${selected.activationFee} Activation Fee</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">One-time fee paid after passing evaluation</p>
                </div>
              )}
              {
 }
              {selectedCheckoutPowerups.map((p) => (
                <div key={p.type} className="flex justify-between items-center py-3 border-b border-slate-200 dark:border-slate-700">
                  <div className="flex items-center gap-2">
                    <span className="text-base">{(POWERUP_META[p.type] || POWERUP_META._default).icon}</span>
                    <div>
                      <div className="font-medium text-sm">{p.label}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Power-up</div>
                    </div>
                  </div>
                  <span className="font-mono font-semibold text-sm text-slate-700 dark:text-slate-300">
                    +${(p.usd ?? 0).toLocaleString()}
                  </span>
                </div>
              ))}
              {

 }
              <div className="py-3 border-b border-slate-200 dark:border-slate-700">
                <div className="font-medium text-sm">Are you a professional trader? <span className="text-[#DC143C]">*</span></div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-2">Are you series-licensed, or currently or previously employed as a professional trader? Professional traders are charged pro data (${PRO_DATA_FEE.toLocaleString()}/mo per platform).</div>
                <div className="flex gap-2">
                  {(['yes', 'no'] as const).map((ans) => (
                    <button
                      key={ans}
                      type="button"
                      onClick={() => setProAnswer(ans)}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${proAnswer === ans ? 'bg-[#DC143C] border-[#DC143C] text-white' : 'bg-transparent border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:border-[#DC143C]'}`}
                    >
                      {ans === 'yes' ? `Yes  (+$${PRO_DATA_FEE.toLocaleString()})` : 'No'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex justify-between items-center py-3 border-b border-slate-200 dark:border-slate-700">
                <span className="text-sm text-slate-500 dark:text-slate-400">Account</span>
                <span className="text-sm font-medium">{userEmail}</span>
              </div>
              <div className="flex justify-between items-center py-3 border-b border-slate-200 dark:border-slate-700">
                <span className="text-sm text-slate-500 dark:text-slate-400">Payment</span>
                <span className="text-sm font-medium">Credit / Debit Card</span>
              </div>

              { }
              <div className="flex justify-between items-center pt-4">
                <span className="text-base font-bold text-slate-900 dark:text-white">Total due today</span>
                <span className="font-mono text-2xl font-black text-[#DC143C] drop-shadow-[0_0_18px_rgba(220,20,60,0.3)]">
                  ${grandTotal.toLocaleString()}
                </span>
              </div>
            </div>

            { }
            <div className="card p-4 sm:p-6 rounded-xl border border-slate-200 dark:border-slate-700">
                {cardSuccess ? (
                  <div className="text-center">
                    <div className="w-14 h-14 mx-auto mb-3 rounded-full bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center">
                      <svg className="w-7 h-7 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    </div>
                    <h3 className="text-lg font-semibold text-emerald-600 dark:text-emerald-400 mb-1">Payment Successful!</h3>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Your account is being set up. Redirecting...</p>
                  </div>
                ) : (
                  <>
                    <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-200 mb-4 text-center">Enter Card Details</h3>
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Name on card (optional)</label>
                        <input
                          type="text"
                          value={cardName}
                          onChange={(e) => { setCardName(e.target.value); setCardError(null) }}
                          placeholder="Name as it appears on the card"
                          className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                          disabled={cardProcessing}
                          autoComplete="cc-name"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Card Number</label>
                        <input
                          type="text"
                          value={cardNumber}
                          onFocus={() => trackEvent('card_form_focused')}
                          onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 16); setCardNumber(v.replace(/(.{4})/g, '$1 ').trim()); setCardError(null) }}
                          placeholder="4111 1111 1111 1111"
                          className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                          disabled={cardProcessing}
                          inputMode="numeric"
                          autoComplete="cc-number"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Expiry</label>
                          <input
                            type="text"
                            value={cardExpiry}
                            onChange={(e) => { let v = e.target.value.replace(/[^\d/]/g, '').slice(0, 5); if (v.length === 2 && !v.includes('/') && cardExpiry.length < 3) v += '/'; setCardExpiry(v); setCardError(null) }}
                            placeholder="MM/YY"
                            className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                            disabled={cardProcessing}
                            inputMode="numeric"
                            autoComplete="cc-exp"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">CVV</label>
                          <input
                            type="text"
                            value={cardCvv}
                            onChange={(e) => { setCardCvv(e.target.value.replace(/\D/g, '').slice(0, 4)); setCardError(null) }}
                            placeholder="123"
                            className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                            disabled={cardProcessing}
                            inputMode="numeric"
                            autoComplete="cc-csc"
                          />
                        </div>
                      </div>
                      {

 }
                      <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-700">
                        <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">Billing address</div>
                        <div className="mb-3">
                          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Street address</label>
                          <input
                            type="text"
                            value={billingStreet}
                            onChange={(e) => { setBillingStreet(e.target.value.slice(0, 60)); setCardError(null) }}
                            placeholder="123 Main St, Apt 4B"
                            className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                            disabled={cardProcessing}
                            autoComplete="billing street-address"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-3 mb-3">
                          <div>
                            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">City</label>
                            <input
                              type="text"
                              value={billingCity}
                              onChange={(e) => { setBillingCity(e.target.value.slice(0, 40)); setCardError(null) }}
                              placeholder="Beverly Hills"
                              className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                              disabled={cardProcessing}
                              autoComplete="billing address-level2"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">State / Province</label>
                            <input
                              type="text"
                              value={billingState}
                              onChange={(e) => { setBillingState(e.target.value.slice(0, 40)); setCardError(null) }}
                              placeholder="CA"
                              className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                              disabled={cardProcessing}
                              autoComplete="billing address-level1"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">ZIP / Postal code</label>
                            <input
                              type="text"
                              value={billingZip}
                              onChange={(e) => { setBillingZip(e.target.value.replace(/[^A-Za-z0-9 -]/g, '').slice(0, 20)); setCardError(null) }}
                              placeholder="90210"
                              className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                              disabled={cardProcessing}
                              autoComplete="billing postal-code"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Country</label>
                            <select
                              value={billingCountry}
                              onChange={(e) => { setBillingCountry(e.target.value); setCardError(null) }}
                              className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-700 rounded-lg text-base bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                              disabled={cardProcessing}
                              autoComplete="billing country"
                            >
                              <option value="">Select country</option>
                              {ALLOWED_COUNTRY_OPTIONS.map((c) => (
                                <option key={c.code} value={c.code}>{c.name}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                        Enter the address on your card&apos;s billing statement — it helps your bank approve the payment.
                      </p>
                    </div>

                    {cardError && (
                      <div className="mt-3 p-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 rounded-lg text-sm text-red-700 dark:text-red-300">{cardError}</div>
                    )}

                    {

 }
                    <div className="mt-3 flex justify-center">
                      <TurnstileWidget ref={turnstileRef} onToken={setTurnstileToken} />
                    </div>

                    <button
                      onClick={submitCardPayment}
                      disabled={
                        cardProcessing || !providerAdmissionReady || !cardNumber || !cardExpiry || !cardCvv ||
                        (!isAuthenticated && (
                          !guestEmail.trim() ||
                          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail.trim()) ||
                          !guestName.trim() || guestName.trim().length < 2 ||
                          emailTaken === true
                        ))
                      }
                      className="w-full mt-4 py-4 text-lg font-bold rounded-xl bg-gradient-to-r from-[#DC143C] to-[#ff3355] text-white transition-all shadow-[0_0_28px_-4px_rgba(220,20,60,0.6)] hover:shadow-[0_0_36px_-2px_rgba(220,20,60,0.85)] hover:-translate-y-0.5 disabled:opacity-50 disabled:cursor-not-allowed disabled:translate-y-0 disabled:shadow-none flex items-center justify-center gap-2"
                    >
                      {cardProcessing ? (
                        <><div className="spinner w-5 h-5" /> Processing...</>
                      ) : (
                        <>
                          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" /></svg>
                          Pay ${grandTotal.toLocaleString()}{quantity > 1 ? ` (${quantity} accounts)` : ''} - Get Funded
                        </>
                      )}
                    </button>

                    <div className="mt-3 flex items-center justify-center gap-4 text-xs text-slate-400 dark:text-slate-500">
                      <span className="flex items-center gap-1">
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" /></svg>
                        PCI Compliant
                      </span>
                      <span>Visa / Mastercard / Amex / Discover</span>
                    </div>
                  </>
                )}
              </div>

            <div className="mt-6 text-center text-sm text-slate-400 dark:text-slate-500 flex items-center justify-center gap-1.5">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" /></svg>
              Secure payment powered by Authorize.net
            </div>
          </>
        )}
      </div>

      {

 }
      {rulesModalSizeId && (() => {
        const acc = ACCOUNTS.find((a) => a.id === rulesModalSizeId)
        const rulesKey = SIZE_ID_TO_RULES_KEY[rulesModalSizeId]

        const r = rulesKey != null ? getAccountRules(rulesKey, accountStyle) : undefined
        if (!acc || !r) return null
        const isStreet = r.drawdownType === 'eod'
        const sizeLabel = `$${acc.size.toLocaleString()}`

        const grossCap = accountMaxPayoutGross(acc.size)
        const traderSharePct = 90
        const netCap = Math.round(grossCap * 0.9)
        const isInstant = billingStyle === 'instant'

        const isEod = isStreet && !isInstant
        const Row = ({ label, value, accent }: { label: string; value: string; accent?: 'red' | 'green' | 'amber' }) => (
          <div className="flex items-center justify-between gap-4 py-2.5 border-b border-slate-200/70 dark:border-white/10 last:border-0">
            <span className="text-sm text-slate-500 dark:text-slate-400">{label}</span>
            <span className={`font-mono text-sm font-bold ${
              accent === 'red' ? 'text-red-600 dark:text-red-400'
              : accent === 'green' ? 'text-emerald-600 dark:text-emerald-400'
              : accent === 'amber' ? 'text-amber-600 dark:text-amber-400'
              : 'text-slate-900 dark:text-white'
            }`}>{value}</span>
          </div>
        )
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${sizeLabel} Account rules`}
            onClick={() => setRulesModalSizeId(null)}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-[#DC143C]/30 bg-white dark:bg-gradient-to-br dark:from-[#15090c] dark:via-[#0c0c0e] dark:to-black shadow-[0_24px_80px_-12px_rgba(0,0,0,0.5)]"
            >
              { }
              <div className="pointer-events-none absolute -top-20 -right-12 h-48 w-48 rounded-full bg-[#DC143C]/20 blur-3xl" />

              { }
              <div className="relative flex items-start justify-between gap-4 border-b border-slate-200 dark:border-white/10 p-5 sm:p-6">
                <div>
                  <div className="inline-flex items-center gap-2 rounded-full border border-[#DC143C]/40 bg-[#DC143C]/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#DC143C]">
                    {isInstant ? 'Instant Funded' : 'Evaluation'}
                  </div>
                  <h2 className="mt-2 text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                    {sizeLabel} Account <span className="text-[#DC143C]">— Rules</span>
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setRulesModalSizeId(null)}
                  aria-label="Close"
                  className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.06] hover:text-slate-900 dark:hover:text-white transition-colors"
                >
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>

              <div className="relative p-5 sm:p-6 space-y-6">
                { }
                <section>
                  <h3 className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">Account targets</h3>
                  <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50/60 dark:bg-white/[0.03] px-4">
                    {!isInstant && (
                      <Row label="Profit target" value={`$${r.profitTarget.toLocaleString()}`} accent="green" />
                    )}
                    <Row
                      label={isEod ? 'End-of-day drawdown' : 'Trailing drawdown'}
                      value={`$${r.maxDrawdown.toLocaleString()}`}
                      accent="red"
                    />
                    {isEod && typeof r.dailyLossLimit === 'number' && (
                      <Row label="Daily loss limit" value={`$${r.dailyLossLimit.toLocaleString()}`} accent="red" />
                    )}
                    <Row label="Contract limit" value={contractLimitSummary(rulesKey, accountStyle, isInstant)} accent="amber" />
                    <Row label="Min winning-day P&L" value={`$${r.minWinningDayPnl.toLocaleString()}`} />
                    {isStreet && typeof r.fundedConsistencyPct === 'number' && (
                      <Row label="Funded consistency (auto-deny)" value={`${r.fundedConsistencyPct}%`} accent="red" />
                    )}
                  </div>
                </section>

                { }
                <section>
                  <h3 className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    Payout rules <span className="font-medium normal-case text-slate-400 dark:text-slate-500">(new accounts)</span>
                  </h3>
                  <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50/60 dark:bg-white/[0.03] px-4">
                    <Row label="Min trading days" value={`${PAYOUT_RULES.MIN_TRADING_DAYS}`} />
                    <Row label="Min winning days" value={`${PAYOUT_RULES.MIN_WINNING_DAYS}`} />
                    <Row label="Min payout" value={`$${PAYOUT_RULES.MIN_PAYOUT.toLocaleString()}`} />
                    <Row label="Max payout (gross)" value={`$${grossCap.toLocaleString()}`} />
                    <Row label="Profit split" value={`${traderSharePct}/${100 - traderSharePct}`} accent="green" />
                    <Row label="Max payout (net to you)" value={`$${netCap.toLocaleString()}`} accent="green" />
                  </div>
                </section>

                { }
                <section>
                  <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">Good to know</h3>
                  <ul className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
                    {[
                      isEod
                        ? `End-of-day trailing drawdown (floor moves up only at session close) — no daily loss limit, no consistency rule to pass the eval, ${r.fundedConsistencyPct}% consistency on funded payouts.`
                        : isInstant
                          ? `Trailing (intraday) drawdown, the same drawdown style as Gas — no daily loss limit, ${r.fundedConsistencyPct}% consistency on funded payouts.`
                          : 'No daily loss limit — only the trailing drawdown applies.',
                      'No overnight or weekend holds — positions must be flat by session close.',
                      `Up to ${MAX_PAYABLE_FUNDED_ACCOUNTS} active funded accounts per trader (same verified identity, no hedging).`,
                    ].map((line) => (
                      <li key={line} className="flex items-start gap-2">
                        <svg className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#DC143C]" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </section>

                <p className="text-xs text-slate-400 dark:text-slate-500">
                  Full rules:{' '}
                  <a href={`${BRAND.siteUrl}/rules`} target="_blank" rel="noopener noreferrer" className="text-[#DC143C] hover:underline">
                    {BRAND.domain}/rules
                  </a>
                </p>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}

export default function CheckoutPage() {
  return (
    <>
      <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />
      <Suspense fallback={
        <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30 dark:from-slate-950 dark:to-slate-900">
          <div className="spinner w-8 h-8" />
        </div>
      }>
        <CheckoutContent />
      </Suspense>
    </>
  )
}
