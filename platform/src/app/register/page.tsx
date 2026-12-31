'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect, useMemo, useRef, Suspense } from 'react'
import Link from 'next/link'
import Script from 'next/script'
import { useSearchParams } from 'next/navigation'
import { ALLOWED_COUNTRY_OPTIONS } from '@/lib/countries'
import { getMetaPixelParams } from '@/lib/meta-pixel-client'
import { PRODUCTS } from '@/lib/stripe'
import {
  resolvePublicCheckoutProviderIntent,
  TRADESEA_WAITLIST_HREF,
} from '@/lib/tradesea-public-intent'
import {
  checkoutProviderQueryFingerprint,
  checkoutProviderQueryRequiresReset,
  isCheckoutProviderQuerySynchronized,
  isCheckoutProviderSubmissionCurrent,
} from '@/lib/checkout-provider-query-sync'
import { buildCustomerCheckoutHandoffUrl } from '@/lib/checkout-handoff-url'
import { SALES_DISABLED } from '@/lib/sales-shutdown'
import '../login/auth-skin.css'

const STREET_PRODUCT_BY_SIZE_ID: Record<string, { name: string; priceMonthly: number }> = {
  '25k': PRODUCTS.STREET_25K,
  '50k': PRODUCTS.STREET_50K,
  '100k': PRODUCTS.STREET_100K,
  '150k': PRODUCTS.STREET_150K,
}

const AUTHNET_ACCEPT_JS_URL = process.env.NEXT_PUBLIC_AUTHNET_SANDBOX === 'false'
  ? 'https://js.authorize.net/v1/Accept.js'
  : 'https://jstest.authorize.net/v1/Accept.js'

function RegisterForm() {
  const searchParams = useSearchParams()
  const searchParamsKey = searchParams.toString()
  const providerQueryFingerprint = useMemo(
    () => checkoutProviderQueryFingerprint(new URLSearchParams(searchParamsKey)),
    [searchParamsKey],
  )
  const routeProviderIntent = useMemo(
    () => resolvePublicCheckoutProviderIntent(new URLSearchParams(searchParamsKey), {
      wealthchartsEnabled:
        process.env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED === 'true'
        && process.env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED === 'true',
    }),
    [searchParamsKey],
  )
  const [synchronizedProviderIntent, setSynchronizedProviderIntent] =
    useState(routeProviderIntent)
  const synchronizedProviderQueryFingerprintRef = useRef(providerQueryFingerprint)
  const currentProviderQueryFingerprintRef = useRef(providerQueryFingerprint)
  const activeRegistrationSubmissionRef = useRef<object | null>(null)
  currentProviderQueryFingerprintRef.current = providerQueryFingerprint
  const providerQuerySynchronized = isCheckoutProviderQuerySynchronized(
    synchronizedProviderQueryFingerprintRef.current,
    providerQueryFingerprint,
  )
  const checkoutProviderIntent =
    providerQuerySynchronized ? synchronizedProviderIntent : routeProviderIntent
  const tradeseaRegistrationIntent =
    checkoutProviderIntent.kind === 'tradesea_coming_soon'
  const accountProvider = checkoutProviderIntent.provider
  const providerIntentBlocked = accountProvider === null
  const providerAdmissionReady =
    providerQuerySynchronized && !providerIntentBlocked
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [referralCode, setReferralCode] = useState('')
  const [accountSize, setAccountSize] = useState('50k')
  const [billingStyle, setBillingStyle] = useState<'standard' | 'activation' | 'instant'>('standard')

  const [accountStyle, setAccountStyle] = useState<'track' | 'street'>('track')
  const [wantAffiliate, setWantAffiliate] = useState(false)
  const [affiliateCode, setAffiliateCode] = useState('')
  const [affiliateCodeError, setAffiliateCodeError] = useState('')
  const [traderAgreementAccepted, setTraderAgreementAccepted] = useState(false)

  const [noRefundAccepted, setNoRefundAccepted] = useState(false)
  const [form, setForm] = useState({
    email: '',
    password: '',
    confirmPassword: '',
    name: '',
    surname: '',
    phone: '',
    country: 'US',
    address: '',
    city: '',
    state: '',
    postalCode: '',
  })

  const [payNow, setPayNow] = useState(false)
  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')

  const [cardName, setCardName] = useState('')

  const [promoCode, setPromoCode] = useState('')

  const [discountPreview, setDiscountPreview] = useState<{
    basePrice: number
    discountedPrice: number
    discountRate: number
    codeType: 'none' | 'invalid' | 'affiliate' | 'coupon'
    codeApplied: string | null
  } | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)

  useEffect(() => {
    if (!checkoutProviderQueryRequiresReset(
      synchronizedProviderQueryFingerprintRef.current,
      providerQueryFingerprint,
    )) return

    synchronizedProviderQueryFingerprintRef.current = providerQueryFingerprint
    setSynchronizedProviderIntent(routeProviderIntent)

    setError('')
    setPayNow(false)
    setCardNumber('')
    setCardExpiry('')
    setCardCvv('')
    setCardName('')
    setDiscountPreview(null)
    setPreviewLoading(false)
    setTraderAgreementAccepted(false)
  }, [
    providerQueryFingerprint,
    routeProviderIntent.kind,
    routeProviderIntent.provider,
  ])

  useEffect(() => {

    if (!providerAdmissionReady) return
    if (typeof window !== 'undefined' && (window as any).fbq) {
      (window as any).fbq('track', 'InitiateCheckout')
    }
  }, [providerAdmissionReady])

  useEffect(() => {

    if (providerIntentBlocked) {
      setPayNow(false)
      return
    }

    const urlRef = searchParams.get('ref')
    let ref: string | null = urlRef
    if (!ref) {
      try { ref = sessionStorage.getItem('ref_code') } catch { ref = null }
    } else {
      try { sessionStorage.setItem('ref_code', urlRef!) } catch {}
    }
    const size = searchParams.get('size')
    const style = searchParams.get('style')
    const accountStyleParam = searchParams.get('accountStyle')
    if (ref) {
      const upper = ref.toUpperCase()
      setReferralCode(upper)

      setPromoCode(upper)
    }
    if (size === '25k' || size === '50k' || size === '100k' || size === '150k') {
      setAccountSize(size)
    }

    const isStreet = accountStyleParam === 'street'
    if (style === 'instant') {
      setAccountStyle('street')
      setBillingStyle('instant')
    } else if (isStreet) {
      setAccountStyle('street')
      setBillingStyle('standard')
    } else if (style === 'standard' || style === 'activation') {
      setBillingStyle(style)
    }

    const sizeChosen = size === '25k' || size === '50k' || size === '100k' || size === '150k'
    const billingChosen = style === 'standard' || style === 'activation' || style === 'instant'
    if (sizeChosen && (billingChosen || isStreet)) {
      setPayNow(true)
    }

    const utmSource = searchParams.get('utm_source')
    const utmMedium = searchParams.get('utm_medium')
    const utmCampaign = searchParams.get('utm_campaign')
    const utmContent = searchParams.get('utm_content')
    const utmTerm = searchParams.get('utm_term')
    if (utmSource) {
      sessionStorage.setItem('utm_source', utmSource)
      sessionStorage.setItem('utm_medium', utmMedium || '')
      sessionStorage.setItem('utm_campaign', utmCampaign || '')
      sessionStorage.setItem('utm_content', utmContent || '')
      sessionStorage.setItem('utm_term', utmTerm || '')
    }
  }, [searchParams, providerIntentBlocked])

  useEffect(() => {
    if (!payNow || !providerAdmissionReady) return
    const code = promoCode.trim().toUpperCase()
    if (!code) {
      setDiscountPreview(null)
      return
    }
    setPreviewLoading(true)
    const controller = new AbortController()
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/checkout/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },

          body: JSON.stringify({
            accountSize,
            billingStyle,
            accountStyle,
            accountProvider,
            promoCode: code,
          }),
          signal: controller.signal,
        })
        if (!res.ok) {
          setDiscountPreview(null)
          return
        }
        const data = await res.json()
        setDiscountPreview(data)
      } catch (err: any) {
        if (err?.name !== 'AbortError') setDiscountPreview(null)
      } finally {
        setPreviewLoading(false)
      }
    }, 400)
    return () => {
      clearTimeout(t)
      controller.abort()
    }
  }, [
    promoCode,
    accountSize,
    billingStyle,
    accountStyle,
    accountProvider,
    payNow,
    providerAdmissionReady,
  ])

  const validateAffiliateCode = (code: string): boolean => {
    const regex = /^[A-Za-z0-9_]{3,20}$/
    if (!regex.test(code)) {
      setAffiliateCodeError('Code must be 3-20 characters (letters, numbers, underscores only)')
      return false
    }
    setAffiliateCodeError('')
    return true
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setAffiliateCodeError('')

    if (!providerAdmissionReady || accountProvider === null) {
      setError(
        !providerQuerySynchronized
          ? 'Your platform selection changed. Review it before continuing.'
          : tradeseaRegistrationIntent
          ? 'Tradesea is coming soon. Join the waitlist to be notified when it opens.'
          : 'Choose a platform that is currently available before continuing.',
      )
      return
    }

    if (activeRegistrationSubmissionRef.current) return
    const registrationSubmission = {}
    activeRegistrationSubmissionRef.current = registrationSubmission
    const finishRegistrationSubmission = () => {
      if (activeRegistrationSubmissionRef.current !== registrationSubmission) return
      activeRegistrationSubmissionRef.current = null
      setLoading(false)
    }

    const selectedCheckoutProvider = accountProvider
    const admittedProviderQueryFingerprint = providerQueryFingerprint
    const providerAdmissionIsCurrent = () =>
      isCheckoutProviderSubmissionCurrent(
        activeRegistrationSubmissionRef.current,
        registrationSubmission,
        currentProviderQueryFingerprintRef.current,
        admittedProviderQueryFingerprint,
      )

    setLoading(true)

    if (form.password !== form.confirmPassword) {
      setError('Passwords do not match')
      finishRegistrationSubmission()
      return
    }

    if (form.password.length < 8) {
      setError('Password must be at least 8 characters')
      finishRegistrationSubmission()
      return
    }

    if (!traderAgreementAccepted) {
      setError('You must accept the Trader Agreement to create an account')
      finishRegistrationSubmission()
      return
    }

    if (payNow && !noRefundAccepted) {
      setError('You must acknowledge that all sales are final to continue')
      finishRegistrationSubmission()
      return
    }

    if (wantAffiliate && affiliateCode && !validateAffiliateCode(affiliateCode)) {
      finishRegistrationSubmission()
      return
    }

    if (payNow) {
      if (!cardNumber || !cardExpiry || !cardCvv) {
        setError('Enter card number, expiry (MM/YY), and CVV to complete checkout')
        finishRegistrationSubmission()
        return
      }
      const [mm, yy] = cardExpiry.replace(/\s/g, '').split('/')
      if (!mm || !yy) {
        setError('Card expiry must be MM/YY')
        finishRegistrationSubmission()
        return
      }
    }

    const resolvedCode = (promoCode || referralCode || '').trim().toUpperCase() || undefined

    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: form.email,
          password: form.password,
          name: form.name,
          surname: form.surname,
          phone: form.phone,
          country: form.country,
          address: form.address,
          city: form.city,
          state: form.state,
          postalCode: form.postalCode,
          referralCode: resolvedCode,
          wantAffiliate: wantAffiliate,
          affiliateCode: wantAffiliate && affiliateCode ? affiliateCode.toUpperCase() : undefined,
          traderAgreementAccepted: traderAgreementAccepted,
          utmSource: sessionStorage.getItem('utm_source') || undefined,
          utmMedium: sessionStorage.getItem('utm_medium') || undefined,
          utmCampaign: sessionStorage.getItem('utm_campaign') || undefined,
          utmContent: sessionStorage.getItem('utm_content') || undefined,
          utmTerm: sessionStorage.getItem('utm_term') || undefined,
        }),
      })

      const data = await res.json()

      if (!res.ok) {
        throw new Error(data.error || 'Registration failed')
      }

      if (!providerAdmissionIsCurrent()) return

      if (!payNow) {
        window.location.href = buildCustomerCheckoutHandoffUrl(
          '/dashboard/checkout',
          {
            size: accountSize,
            billingStyle,
            accountStyle,
            accountProvider: selectedCheckoutProvider,
          },
        )
        return
      }

      const [mm, yy] = cardExpiry.replace(/\s/g, '').split('/')
      const authData = {
        clientKey: process.env.NEXT_PUBLIC_AUTHNET_CLIENT_KEY || '',
        apiLoginID: process.env.NEXT_PUBLIC_AUTHNET_LOGIN_ID || '',
      }
      const cardData = {
        cardNumber: cardNumber.replace(/\s/g, ''),
        month: mm.padStart(2, '0'),
        year: yy.length === 2 ? `20${yy}` : yy,
        cardCode: cardCvv,
      }

      const waitForAccept = async () => {
        for (let i = 0; i < 20; i++) {
          if ((window as any).Accept) return (window as any).Accept
          await new Promise(r => setTimeout(r, 250))
        }
        return null
      }
      const Accept = await waitForAccept()
      if (!providerAdmissionIsCurrent()) return
      if (!Accept) {

        window.location.href = buildCustomerCheckoutHandoffUrl(
          '/dashboard/checkout',
          {
            size: accountSize,
            billingStyle,
            accountStyle,
            accountProvider: selectedCheckoutProvider,
            error: 'accept_load',
          },
        )
        return
      }

      const opaqueData = await new Promise<{ dataDescriptor: string; dataValue: string }>((resolve, reject) => {
        Accept.dispatchData({ authData, cardData }, (response: any) => {
          if (response.messages.resultCode === 'Error') {
            const errMsg = response.messages.message.map((m: any) => m.text).join('. ')
            reject(new Error(errMsg))
          } else {
            resolve(response.opaqueData)
          }
        })
      })
      if (!providerAdmissionIsCurrent()) return

      const { fbp: metaFbp, fbc: metaFbc } = getMetaPixelParams()
      if (!providerAdmissionIsCurrent()) return
      const chargeRes = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountSize,
          billingStyle,

          accountStyle,
          accountProvider: selectedCheckoutProvider,
          platform: 0,
          paymentMethod: 'card',
          dataDescriptor: opaqueData.dataDescriptor,
          dataValue: opaqueData.dataValue,
          cardholderName: cardName.trim() || undefined,

          promoCode: resolvedCode,
          fbp: metaFbp || undefined,
          fbc: metaFbc || undefined,

          acknowledgedRisk: traderAgreementAccepted,
          acknowledgedSimulated: traderAgreementAccepted,
          acknowledgedNoRefund: noRefundAccepted,
        }),
        credentials: 'same-origin',
      })
      const admissionCurrentAfterChargeFetch = providerAdmissionIsCurrent()
      const chargeData = await chargeRes.json()
      if (!admissionCurrentAfterChargeFetch || !providerAdmissionIsCurrent()) return

      if (!chargeRes.ok) {

        window.location.href = buildCustomerCheckoutHandoffUrl(
          '/dashboard/checkout',
          {
            size: accountSize,
            billingStyle,
            accountStyle,
            accountProvider: selectedCheckoutProvider,
            error: chargeData.error || 'card_declined',
          },
        )
        return
      }

      const productSku = `${BRAND.name} ${accountSize.toUpperCase()} ${billingStyle === 'instant' ? 'Instant Funded' : 'Evaluation'}`
      const completeParams = new URLSearchParams({
        status: 'success',
        orderId: chargeData.orderId,
        amount: String(chargeData.amountUsd ?? ''),
        product: productSku,
      })
      window.location.href = `/dashboard/checkout/complete?${completeParams.toString()}`
    } catch (err: any) {
      if (providerAdmissionIsCurrent()) setError(err.message)
    } finally {
      finishRegistrationSubmission()
    }
  }

  if (tradeseaRegistrationIntent) {
    return (
      <div className="pf-auth-shell pf-auth-shell--wide">
        <Link href="/" className="pf-auth-brand" aria-label={`${BRAND.name} home`}>
          <img src="/pilot-logo-white.png" alt={BRAND.name} className="pf-auth-brand-logo" />
        </Link>

        <div className="pf-auth-card" style={{ textAlign: 'center' }}>
          <span className="pf-auth-eyebrow">Coming Soon</span>
          <h1 className="pf-auth-title">Tradesea is not open for purchase yet</h1>
          <p className="pf-auth-subtitle">
            Your TradeSea selection was preserved. No other trading provider was
            substituted and no checkout was started.
          </p>

          <div className="pf-auth-notice" role="status" style={{ marginBottom: 20 }}>
            TradeSea pricing is live for preview, and the waitlist is open.
          </div>

          <Link href={TRADESEA_WAITLIST_HREF} className="pf-auth-cta">
            Notify me when Tradesea opens
          </Link>

          <p className="pf-auth-foot">
            Want one of the platforms available today?{' '}
            <Link href="/accounts" className="pf-auth-link">
              Browse live accounts
            </Link>
          </p>
        </div>
      </div>
    )
  }

  if (providerIntentBlocked) {
    return (
      <div className="pf-auth-shell pf-auth-shell--wide">
        <Link href="/" className="pf-auth-brand" aria-label={`${BRAND.name} home`}>
          <img src="/pilot-logo-white.png" alt={BRAND.name} className="pf-auth-brand-logo" />
        </Link>

        <div className="pf-auth-card" style={{ textAlign: 'center' }}>
          <span className="pf-auth-eyebrow">Selection Required</span>
          <h1 className="pf-auth-title">That platform is not available for checkout</h1>
          <p className="pf-auth-subtitle">
            No replacement platform was selected and no checkout was started.
            Choose one of the platforms currently open for purchase.
          </p>

          <div className="pf-auth-notice" role="alert" style={{ marginBottom: 20 }}>
            {checkoutProviderIntent.kind === 'provider_unavailable'
              ? 'The requested platform is not open for purchasing yet.'
              : 'The provider in this link is not recognized.'}
          </div>

          <Link href="/accounts" className="pf-auth-cta">
            Choose a live platform
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="pf-auth-shell pf-auth-shell--wide">
      <Link href="/" className="pf-auth-brand" aria-label={`${BRAND.name} home`}>
        <img src="/pilot-logo-white.png" alt={BRAND.name} className="pf-auth-brand-logo" />
      </Link>

      <div className="pf-auth-card">
        <span className="pf-auth-eyebrow">Get Funded</span>
        <h1 className="pf-auth-title">Create your account</h1>
        <p className="pf-auth-subtitle">Start your trading evaluation with {BRAND.name}.</p>

        { }
        <div className="pf-auth-panel pf-auth-panel--summary" style={{ marginBottom: 20 }}>
          <p className="pf-auth-summary-eyebrow">Selected Account</p>
          <p className="pf-auth-summary-name">
            {billingStyle === 'instant'
              ? `${accountSize === '150k' ? '$150K' : accountSize === '100k' ? '$100K' : accountSize === '25k' ? '$25K' : '$50K'} Diesel (Instant Funded)`
              : accountStyle === 'street'
              ? (STREET_PRODUCT_BY_SIZE_ID[accountSize] ?? STREET_PRODUCT_BY_SIZE_ID['50k']).name
              : `${accountSize === '150k' ? '$150K' : accountSize === '100k' ? '$100K' : accountSize === '25k' ? '$25K' : '$50K'} ${billingStyle === 'activation' ? 'Gas Activation' : 'Gas Standard'}`}
          </p>
          <p className="pf-auth-summary-price">
            {billingStyle === 'instant'
              ? accountSize === '150k' ? '$527 one-time' : accountSize === '100k' ? '$427 one-time' : accountSize === '25k' ? '$197 one-time' : '$327 one-time'
              : accountStyle === 'street'
              ? `$${(STREET_PRODUCT_BY_SIZE_ID[accountSize] ?? STREET_PRODUCT_BY_SIZE_ID['50k']).priceMonthly / 100} one-time`
              : billingStyle === 'activation'
              ? accountSize === '150k' ? '$137 one-time + $129 activation' : accountSize === '100k' ? '$97 one-time + $129 activation' : '$47 one-time + $129 activation'
              : accountSize === '150k' ? '$298 one-time' : accountSize === '100k' ? '$238 one-time' : accountSize === '25k' ? '$99 one-time' : '$119 one-time'
            }
          </p>
          <div className="pf-auth-summary-divider">
            <Link
              href={buildCustomerCheckoutHandoffUrl('/accounts', {
                size: accountSize,
                billingStyle,
                accountStyle,
                accountProvider,
                referralCode,
              })}
              className="pf-auth-link"
            >
              Change account selection
            </Link>
          </div>
        </div>

        {referralCode && (
          <div className="pf-auth-notice pf-auth-notice--success" style={{ marginBottom: 20 }}>
            <span aria-hidden="true" className="pf-auth-notice-dot" />
            Referral code <strong>{referralCode}</strong> applied
          </div>
        )}

        {error && (
          <div className="pf-auth-notice pf-auth-notice--error" role="alert" style={{ marginBottom: 20 }}>
            <span aria-hidden="true" className="pf-auth-notice-dot" />
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="pf-auth-form">
          <div className="pf-auth-row">
            <div className="pf-auth-field">
              <label className="pf-auth-label">First Name</label>
              <input
                type="text"
                className="pf-auth-input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="John"
                required
              />
            </div>
            <div className="pf-auth-field">
              <label className="pf-auth-label">Last Name</label>
              <input
                type="text"
                className="pf-auth-input"
                value={form.surname}
                onChange={(e) => setForm({ ...form, surname: e.target.value })}
                placeholder="Doe"
                required
              />
            </div>
          </div>

          <div className="pf-auth-field">
            <label className="pf-auth-label">Email</label>
            <input
              type="email"
              className="pf-auth-input"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="you@example.com"
              required
            />
          </div>

          <div className="pf-auth-field">
            <label className="pf-auth-label">Password</label>
            <input
              type="password"
              className="pf-auth-input"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="Min 8 characters"
              required
            />
          </div>

          <div className="pf-auth-field">
            <label className="pf-auth-label">Confirm Password</label>
            <input
              type="password"
              className="pf-auth-input"
              value={form.confirmPassword}
              onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
              placeholder="Re-enter your password"
              required
            />
          </div>

          {

 }
          <div className="pf-auth-section">
            <div className="pf-auth-section-head">
              <p className="pf-auth-section-title">Address & contact</p>
              <p className="pf-auth-section-note">Required for brokerage account setup. Must match the address on your government-issued ID. We re-verify before payouts.</p>
            </div>

            <div className="pf-auth-field">
              <label className="pf-auth-label">Phone</label>
              <input
                type="tel"
                autoComplete="tel"
                className="pf-auth-input"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+1 555 123 4567"
                maxLength={30}
                required
              />
            </div>

            <div className="pf-auth-field">
              <label className="pf-auth-label">Country</label>
              <select
                className="pf-auth-select"
                value={form.country}
                onChange={(e) => setForm({ ...form, country: e.target.value, state: '' })}
                required
              >
                {ALLOWED_COUNTRY_OPTIONS.map(({ code, name }) => (
                  <option key={code} value={code}>{name}</option>
                ))}
              </select>
            </div>

            <div className="pf-auth-field">
              <label className="pf-auth-label">Street address</label>
              <input
                type="text"
                autoComplete="street-address"
                className="pf-auth-input"
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                placeholder="123 Main Street"
                maxLength={250}
                required
              />
            </div>

            <div className="pf-auth-row">
              <div className="pf-auth-field">
                <label className="pf-auth-label">City</label>
                <input
                  type="text"
                  autoComplete="address-level2"
                  className="pf-auth-input"
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                  placeholder="Los Angeles"
                  maxLength={100}
                  required
                />
              </div>
              <div className="pf-auth-field">
                <label className="pf-auth-label">
                  <span>
                    State / Province
                    {(form.country === 'US' || form.country === 'CA') && (
                      <span className="pf-auth-req"> *</span>
                    )}
                  </span>
                </label>
                <input
                  type="text"
                  autoComplete="address-level1"
                  className="pf-auth-input"
                  value={form.state}
                  onChange={(e) => setForm({ ...form, state: e.target.value })}
                  placeholder={form.country === 'US' ? 'California' : form.country === 'CA' ? 'Ontario' : 'Region'}
                  maxLength={100}
                  required={form.country === 'US' || form.country === 'CA'}
                />
              </div>
            </div>

            <div className="pf-auth-field">
              <label className="pf-auth-label">Postal / ZIP code</label>
              <input
                type="text"
                autoComplete="postal-code"
                className="pf-auth-input"
                value={form.postalCode}
                onChange={(e) => setForm({ ...form, postalCode: e.target.value })}
                placeholder="90001"
                maxLength={20}
                required
              />
            </div>
          </div>

          { }
          <div className="pf-auth-panel pf-auth-panel--affiliate">
            <div className="pf-auth-check-row">
              <input
                type="checkbox"
                id="wantAffiliate"
                checked={wantAffiliate}
                onChange={(e) => {
                  setWantAffiliate(e.target.checked)
                  if (!e.target.checked) {
                    setAffiliateCode('')
                    setAffiliateCodeError('')
                  }
                }}
                className="pf-auth-cb"
              />
              <div className="pf-auth-check-body">
                <label htmlFor="wantAffiliate" className="pf-auth-check-label">
                  Become an Affiliate. Earn 10% commission on referrals
                </label>
                <p className="pf-auth-check-help">Get your unique referral link and start earning today</p>
              </div>
            </div>

            {wantAffiliate && (
              <div className="pf-auth-field" style={{ marginTop: 14 }}>
                <label className="pf-auth-label">
                  <span>Choose Your Affiliate Code <span className="pf-auth-req">*</span></span>
                </label>
                <input
                  type="text"
                  className="pf-auth-input pf-auth-input--mono"
                  value={affiliateCode}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/[^A-Za-z0-9_]/g, '').toUpperCase()
                    setAffiliateCode(raw)
                    if (affiliateCodeError) setAffiliateCodeError('')
                  }}
                  onBlur={() => {
                    if (affiliateCode && !affiliateCode.match(/^[A-Z0-9_]{3,20}$/)) {
                      setAffiliateCodeError('Code must be 3-20 characters (letters, numbers, underscores only)')
                    }
                  }}
                  placeholder="YOUR_CODE"
                  required={wantAffiliate}
                  maxLength={20}
                />
                <p className="pf-auth-hint">
                  3-20 characters. Letters, numbers, and underscores only. Cannot be changed later.
                </p>
                {affiliateCodeError && (
                  <p className="pf-auth-field-error">{affiliateCodeError}</p>
                )}
              </div>
            )}
          </div>

          { }
          {payNow && providerAdmissionReady && (
            <div className="pf-auth-panel pf-auth-panel--card pf-auth-form">
              <div className="pf-auth-section-head">
                <p className="pf-auth-section-title">Pay with card</p>
                <p className="pf-auth-section-note">Account creation and payment happen in one click. PCI-compliant tokenization via Authorize.net Accept.js. Your card never touches our server.</p>
              </div>
              <div className="pf-auth-field">
                <label className="pf-auth-label">
                  <span>Name on card <span className="pf-auth-optional">(optional)</span></span>
                </label>
                <input
                  type="text"
                  autoComplete="cc-name"
                  className="pf-auth-input"
                  value={cardName}
                  onChange={(e) => setCardName(e.target.value)}
                  placeholder="Name as it appears on the card"
                />
              </div>
              <div className="pf-auth-field">
                <label className="pf-auth-label">Card Number</label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="cc-number"
                  className="pf-auth-input pf-auth-input--mono"
                  value={cardNumber}
                  onChange={(e) => setCardNumber(e.target.value.replace(/[^\d ]/g, '').slice(0, 19))}
                  placeholder="1234 5678 9012 3456"
                  required={payNow && providerAdmissionReady}
                />
              </div>
              <div className="pf-auth-row">
                <div className="pf-auth-field">
                  <label className="pf-auth-label">Expiry (MM/YY)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="cc-exp"
                    className="pf-auth-input pf-auth-input--mono"
                    value={cardExpiry}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^\d]/g, '').slice(0, 4)
                      const formatted = raw.length > 2 ? `${raw.slice(0, 2)}/${raw.slice(2)}` : raw
                      setCardExpiry(formatted)
                    }}
                    placeholder="MM/YY"
                    required={payNow && providerAdmissionReady}
                  />
                </div>
                <div className="pf-auth-field">
                  <label className="pf-auth-label">CVV</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="cc-csc"
                    className="pf-auth-input pf-auth-input--mono"
                    value={cardCvv}
                    onChange={(e) => setCardCvv(e.target.value.replace(/[^\d]/g, '').slice(0, 4))}
                    placeholder="123"
                    required={payNow && providerAdmissionReady}
                  />
                </div>
              </div>
              {

 }
              <div className="pf-auth-field">
                <label className="pf-auth-label">
                  <span>Promo / affiliate code <span className="pf-auth-optional">(optional)</span></span>
                </label>
                <input
                  type="text"
                  className="pf-auth-input pf-auth-input--mono"
                  value={promoCode}
                  onChange={(e) => setPromoCode(e.target.value.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase().slice(0, 32))}
                  placeholder="Promo or affiliate code"
                  autoComplete="off"
                />
                {

 }
                {previewLoading && (
                  <p className="pf-auth-hint">Checking code...</p>
                )}
                {!previewLoading && discountPreview && discountPreview.codeType !== 'none' && discountPreview.codeType !== 'invalid' && (
                  <div className="pf-auth-discount">
                    <div className="pf-auth-discount-row">
                      <span>Base price</span>
                      <span className="pf-auth-discount-strike">${discountPreview.basePrice.toFixed(2)}</span>
                    </div>
                    <div className="pf-auth-discount-row pf-auth-discount-row--pay">
                      <span>You pay ({Math.round(discountPreview.discountRate * 100)}% off)</span>
                      <span className="pf-auth-discount-pay">${discountPreview.discountedPrice.toFixed(2)}</span>
                    </div>
                    <div className="pf-auth-discount-tag">
                      {discountPreview.codeType === 'affiliate' ? 'Affiliate' : 'Coupon'} · {discountPreview.codeApplied}
                    </div>
                  </div>
                )}
                {!previewLoading && discountPreview?.codeType === 'invalid' && (
                  <p className="pf-auth-hint pf-auth-hint--warn">
                    Code <span style={{ fontWeight: 700 }}>{discountPreview.codeApplied}</span> not recognized. Submit anyway and we'll charge full price, or clear the field.
                  </p>
                )}
                {!previewLoading && !promoCode && referralCode && (
                  <p className="pf-auth-hint">
                    Referred by <span style={{ fontWeight: 700 }}>{referralCode}</span>. Replace with a coupon code if you have one.
                  </p>
                )}
              </div>
            </div>
          )}

          { }
          <div className="pf-auth-panel pf-auth-panel--agreement">
            <div className="pf-auth-check-row">
              <input
                type="checkbox"
                id="traderAgreement"
                checked={traderAgreementAccepted}
                onChange={(e) => setTraderAgreementAccepted(e.target.checked)}
                className="pf-auth-cb"
                required
              />
              <div className="pf-auth-check-body">
                <label htmlFor="traderAgreement" className="pf-auth-check-label">
                  <span className="pf-auth-req">*</span> I have read and agree to the{' '}
                  <Link
                    href="/legal/trader-agreement"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pf-auth-link"
                  >
                    Trader Agreement
                  </Link>
                </label>
                <p className="pf-auth-check-help">
                  Required: By checking this box, you acknowledge that you have read, understood, and agree to comply with all trading rules, risk disclosures, and terms outlined in the Trader Agreement.
                </p>
              </div>
            </div>
          </div>

          {

 }
          {payNow && (
            <div className="pf-auth-panel pf-auth-panel--agreement">
              <div className="pf-auth-check-row">
                <input
                  type="checkbox"
                  id="noRefundAck"
                  checked={noRefundAccepted}
                  onChange={(e) => setNoRefundAccepted(e.target.checked)}
                  className="pf-auth-cb"
                  required
                />
                <div className="pf-auth-check-body">
                  <label htmlFor="noRefundAck" className="pf-auth-check-label">
                    <span className="pf-auth-req">*</span> I understand that <strong>all sales are final
                    and this purchase is non-refundable</strong>, whether or not I place a trade, and I
                    have read and agree to the{' '}
                    <Link
                      href="/legal/refund-policy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="pf-auth-link"
                    >
                      Refund Policy
                    </Link>
                  </label>
                  <p className="pf-auth-check-help">
                    Required: evaluations, instant funded accounts, activation fees, resets and powerups
                    are non-refundable. Please be certain before you buy.
                  </p>
                </div>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !traderAgreementAccepted || (payNow && !noRefundAccepted) || !providerAdmissionReady}
            className="pf-auth-cta"
          >
            {loading
              ? <span className="pf-auth-spinner" aria-hidden="true" />
              : payNow && providerAdmissionReady ? 'Create Account & Pay' : 'Create Account'}
          </button>
        </form>
        {payNow && providerAdmissionReady && (
          <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />
        )}

        <p className="pf-auth-foot">
          Already have an account?{' '}
          <Link href="/login" className="pf-auth-link">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  )
}

export default function RegisterPage() {
  if (SALES_DISABLED) {
    return (
      <div className="pf-auth">
        <div className="pf-auth-shell pf-auth-shell--wide">
          <Link href="/" className="pf-auth-brand" aria-label={`${BRAND.name} home`}>
            <img src="/pilot-logo-white.png" alt={BRAND.name} className="pf-auth-brand-logo" />
          </Link>

          <div className="pf-auth-card" style={{ textAlign: 'center' }}>
            <span className="pf-auth-eyebrow">Purchases Closed</span>
            <h1 className="pf-auth-title">New Purchases Unavailable</h1>
            <p className="pf-auth-subtitle">
              Purchases are disabled in this environment. No payment has been processed.
            </p>

            <div className="pf-auth-notice" role="status" style={{ marginBottom: 20 }}>
              Existing customers can continue to access their accounts.
            </div>

            <Link href="/login" className="pf-auth-cta">
              Existing Customer Login
            </Link>

            <p className="pf-auth-foot">
              <Link href="/" className="pf-auth-link">
                Return home
              </Link>
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="pf-auth">
      <Suspense fallback={
        <div className="pf-auth-shell pf-auth-shell--wide">
          <div className="pf-auth-card" style={{ textAlign: 'center', padding: '48px 32px' }}>
            <span className="pf-auth-spinner" aria-hidden="true" style={{ margin: '0 auto', width: 28, height: 28 }} />
          </div>
        </div>
      }>
        <RegisterForm />
      </Suspense>
    </div>
  )
}
