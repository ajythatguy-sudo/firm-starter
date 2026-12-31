'use client'

import { BRAND } from '@/config/brand'

import { useCallback, useEffect, useRef, useState } from 'react'
import Script from 'next/script'
import { TurnstileWidget, type TurnstileHandle } from '@/components/TurnstileWidget'
import { ACTIVATION_FEE } from '@/lib/stripe'
import { ALLOWED_COUNTRY_OPTIONS } from '@/lib/countries'
import {
  createCheckoutSubmissionLifecycle,
  type CheckoutSubmissionLifecycle,
} from '@/lib/checkout-submission-lifecycle'

const ACTIVATION_FEE_USD = ACTIVATION_FEE / 100

const CHECKOUT_LIVE = true

const AUTHNET_ACCEPT_JS_URL =
  process.env.NEXT_PUBLIC_AUTHNET_SANDBOX === 'false'
    ? 'https://js.authorize.net/v1/Accept.js'
    : 'https://jstest.authorize.net/v1/Accept.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type BillingStyle = 'standard' | 'activation' | 'instant'

export interface PaymentModalProps {
  open: boolean
  onClose: () => void

  accountTypeLabel: string
  sizeLabel: string
  size: '25k' | '50k' | '100k' | '150k'
  billing: BillingStyle

  accountStyle: 'track' | 'street'
  platformLabel: string

  accountProvider: 'volumetrica' | 'wealthcharts'
  qty: number

  appliedCode: string | null
  appliedCodeType: string | null
  discountRate: number
  bundleActive: boolean
  orderTotal: number

  powerupsUsd: number

  professional: boolean

  selectedPowerups: string[]

  referralCode: string | null
}

const usd = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`

declare global {
  interface Window {
    Accept?: {
      dispatchData: (
        data: { authData: { clientKey: string; apiLoginID: string }; cardData: Record<string, string> },
        cb: (response: {
          messages: { resultCode: string; message: { text: string }[] }
          opaqueData?: { dataDescriptor: string; dataValue: string }
        }) => void,
      ) => void
    }
  }
}

export default function PaymentModal(props: PaymentModalProps) {
  const {
    open,
    onClose,
    accountTypeLabel,
    sizeLabel,
    size,
    billing,
    accountStyle,
    platformLabel,
    accountProvider,
    qty,
    appliedCode,
    appliedCodeType,
    discountRate,
    bundleActive,
    orderTotal,
    powerupsUsd,
    professional,
    selectedPowerups,
    referralCode,
  } = props

  const isFree = orderTotal <= 0

  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [authChecked, setAuthChecked] = useState(false)
  const [guestEmail, setGuestEmail] = useState('')
  const [guestName, setGuestName] = useState('')
  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')
  const [cardName, setCardName] = useState('')

  const [billingStreet, setBillingStreet] = useState('')
  const [billingCity, setBillingCity] = useState('')
  const [billingState, setBillingState] = useState('')
  const [billingZip, setBillingZip] = useState('')
  const [billingCountry, setBillingCountry] = useState('')
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<null | { dryRun: boolean; orderId?: string }>(null)

  const [accepted, setAccepted] = useState(false)

  const [noRefundAccepted, setNoRefundAccepted] = useState(false)

  const turnstileRef = useRef<TurnstileHandle>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const submissionLifecycleRef = useRef<CheckoutSubmissionLifecycle | null>(null)

  useEffect(() => {

    const lifecycle = createCheckoutSubmissionLifecycle()
    submissionLifecycleRef.current = lifecycle
    return () => {
      lifecycle.invalidate()
      if (submissionLifecycleRef.current === lifecycle) {
        submissionLifecycleRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    fetch('/api/auth/me')
      .then((res) => {
        if (cancelled) return
        if (res.ok) setIsAuthenticated(true)
        else setIsAuthenticated(false)
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAuthChecked(true)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    if (open) {
      setError(null)
      setDone(null)
      setProcessing(false)
      setAccepted(false)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !processing) onClose()
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    closeBtnRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, processing, onClose])

  const onKeyDownTrap = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !dialogRef.current) return
    const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
    )
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }, [])

  const formatCard = (v: string) =>
    v
      .replace(/\D/g, '')
      .slice(0, 19)
      .replace(/(.{4})/g, '$1 ')
      .trim()
  const formatExpiry = (v: string) => {
    const digits = v.replace(/\D/g, '').slice(0, 4)
    return digits.length >= 3 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits
  }

  async function waitForAccept(): Promise<Window['Accept'] | null> {
    for (let i = 0; i < 20; i++) {
      if (window.Accept) return window.Accept
      await new Promise((r) => setTimeout(r, 250))
    }
    return null
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    if (!accepted) {
      setError('Please accept the Risk Disclosure and Terms to continue.')
      return
    }
    if (!noRefundAccepted) {
      setError('Please acknowledge that all sales are final to continue.')
      return
    }

    if (!isAuthenticated) {
      const email = guestEmail.trim().toLowerCase()
      const name = guestName.trim()
      if (!EMAIL_RE.test(email) || email.length > 255) {
        setError('Enter a valid email address.')
        return
      }
      if (name.length < 2 || name.length > 100) {
        setError('Enter your full name (2 to 100 characters).')
        return
      }
    }
    const submission = submissionLifecycleRef.current?.begin()
    if (!submission) return
    setProcessing(true)
    try {

      let opaqueData: { dataDescriptor: string; dataValue: string } | null = null
      if (!isFree) {
        const [expMonth, expYear] = cardExpiry.replace(/\s/g, '').split('/')
        if (!cardNumber.replace(/\s/g, '') || !expMonth || !expYear || !cardCvv) {
          setError('Fill in all card fields. Use MM/YY for expiry.')
          return
        }
        const authData = {
          clientKey: process.env.NEXT_PUBLIC_AUTHNET_CLIENT_KEY || '',
          apiLoginID: process.env.NEXT_PUBLIC_AUTHNET_LOGIN_ID || '',
        }
        const cardData = {
          cardNumber: cardNumber.replace(/\s/g, ''),
          month: expMonth.padStart(2, '0'),
          year: expYear.length === 2 ? `20${expYear}` : expYear,
          cardCode: cardCvv.trim(),
        }
        const Accept = await waitForAccept()
        if (!submission.isActive()) return
        opaqueData = await new Promise<{ dataDescriptor: string; dataValue: string }>(
          (resolve, reject) => {
            if (!Accept) {
              reject(new Error('Payment system not loaded. Refresh and try again.'))
              return
            }
            Accept.dispatchData({ authData, cardData }, (response) => {
              if (response.messages.resultCode === 'Error') {
                reject(new Error(response.messages.message.map((m) => m.text).join('. ')))
              } else if (response.opaqueData) {
                resolve(response.opaqueData)
              } else {
                reject(new Error('Tokenization returned no data.'))
              }
            })
          },
        )
        if (!submission.isActive()) return
      }

      const freshTurnstile =
        (await turnstileRef.current?.getToken().catch(() => null)) || null
      if (!submission.isActive()) return

      const cartBody =
        qty > 1
          ? { items: [{ accountSize: size, billingStyle: billing, qty }], accountStyle }
          : { accountSize: size, billingStyle: billing, accountStyle }
      const guestPayload = !isAuthenticated
        ? {
            guestEmail: guestEmail.trim().toLowerCase(),
            guestName: guestName.trim(),
            referralCode: referralCode || undefined,
          }
        : {}

      const idemKey = `pf-idem:${size}:${billing}:${accountStyle}:${qty}:${orderTotal}`
      let idempotencyToken: string
      try {
        const stored = sessionStorage.getItem(idemKey)
        if (stored) {
          idempotencyToken = stored
        } else {
          idempotencyToken = crypto.randomUUID()
          sessionStorage.setItem(idemKey, idempotencyToken)
        }
      } catch {

        idempotencyToken = crypto.randomUUID()
      }

      const payload: Record<string, unknown> = {
        ...cartBody,
        paymentMethod: 'card',
        platform: 0,
        idempotencyToken,

        accountProvider,
        promoCode: appliedCode || undefined,

        selectedPowerups: selectedPowerups.length ? selectedPowerups : undefined,
        professional,

        dataDescriptor: opaqueData?.dataDescriptor,
        dataValue: opaqueData?.dataValue,
        cardholderName: cardName.trim() || undefined,

        billingStreet: billingStreet.trim() || undefined,
        billingCity: billingCity.trim() || undefined,
        billingState: billingState.trim() || undefined,
        billingZip: billingZip.trim() || undefined,
        billingCountry: billingCountry || undefined,
        turnstileToken: freshTurnstile || undefined,

        acknowledgedRisk: accepted,
        acknowledgedSimulated: accepted,
        acknowledgedNoRefund: noRefundAccepted,
        ...guestPayload,
      }

      if (!CHECKOUT_LIVE) {
        setDone({ dryRun: true })
        return
      }

      if (!submission.isActive()) return
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: submission.signal,
      })
      if (!submission.isActive()) return
      const data = await res.json()
      if (!submission.isActive()) return
      if (res.status === 409 && data.requiresLogin) {

        setError(
          data.requiresPasswordSetup
            ? (data.error || 'This email needs a password set. Check your email for a link, then log in to finish.')
            : 'That email is already registered. Log in to continue.',
        )
        return
      }
      if (!res.ok) throw new Error(data.error || 'Payment failed')

      const w = window as unknown as { fbq?: (...a: unknown[]) => void }
      if (w.fbq) {
        w.fbq('track', 'Purchase', {
          value: orderTotal,
          currency: 'USD',
          num_items: qty,
          content_name: `${BRAND.name} ${size.toUpperCase()} ${accountTypeLabel}`,
        })
      }

      try { sessionStorage.removeItem(idemKey) } catch {}
      setDone({ dryRun: false, orderId: data.orderId })
      setTimeout(() => {
        if (submission.isActive()) {
          window.location.href = `/dashboard/checkout/complete?status=success&orderId=${data.orderId}`
        }
      }, 1800)
    } catch (err) {
      if (!submission.isActive() || (err instanceof Error && err.name === 'AbortError')) return
      setError(err instanceof Error ? err.message : 'Payment failed')
    } finally {
      if (submission.isActive()) setProcessing(false)
    }
  }

  if (!open) return null

  return (
    <div
      className="pm4-backdrop"
      onMouseDown={(e) => {

        if (e.target === e.currentTarget && !processing) onClose()
      }}
    >
      { }
      <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />

      <div
        className="pm4-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pm4-title"
        ref={dialogRef}
        onKeyDown={onKeyDownTrap}
      >
        <div className="pm4-head">
          <div>
            <span className="pm4-eyebrow">Secure payment</span>
            <h2 className="pm4-title" id="pm4-title">
              Complete your <em>order</em>
            </h2>
          </div>
          <button
            type="button"
            className="pm4-close"
            aria-label="Close"
            ref={closeBtnRef}
            disabled={processing}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        { }
        {!CHECKOUT_LIVE && (
          <div className="pm4-drynote" role="status">
            <span className="pm4-drydot" /> <strong>Preview mode</strong>. Use test details only. No payment will be submitted.
          </div>
        )}

        {done ? (
          <div className="pm4-success">
            <div className="pm4-success-mark" aria-hidden>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            </div>
            {done.dryRun ? (
              <>
                <p className="pm4-success-title">Preview complete.</p>
                <p className="pm4-success-sub">
                  This is a preview. No payment was submitted.
                </p>
              </>
            ) : (
              <>
                <p className="pm4-success-title">Payment complete.</p>
                <p className="pm4-success-sub">Order {done.orderId} confirmed. Redirecting…</p>
              </>
            )}
            <button type="button" className="pm4-secondary" onClick={onClose}>
              Back to configurator
            </button>
          </div>
        ) : (
          <form className="pm4-body" onSubmit={handleSubmit}>
            { }
            <section className="pm4-recap">
              <div className="pm4-recap-head">Order summary</div>
              <div className="pm4-recap-row">
                <span>Account</span>
                <span>
                  {accountTypeLabel} · {sizeLabel}
                </span>
              </div>
              <div className="pm4-recap-row">
                <span>Quantity</span>
                <span>{qty}</span>
              </div>
              <div className="pm4-recap-row">
                <span>Platform</span>
                <span>{platformLabel}</span>
              </div>
              {appliedCode && (
                <div className="pm4-recap-row">
                  <span>Discount</span>
                  <span className="pm4-recap-disc">
                    {appliedCode}
                    {appliedCodeType ? ` (${appliedCodeType})` : ''} · −
                    {Math.round(discountRate * 100)}%
                  </span>
                </div>
              )}
              {bundleActive && (
                <div className="pm4-recap-row">
                  <span>Bundle</span>
                  <span className="pm4-recap-disc">Buy 5, save 5%</span>
                </div>
              )}
              {selectedPowerups.length > 0 && (
                <div className="pm4-recap-row">
                  <span>
                    Power-ups ({selectedPowerups.length})
                  </span>
                  <span>{usd(powerupsUsd)}</span>
                </div>
              )}
              <div className="pm4-recap-total">
                <span>Total today</span>
                <span className="pm4-recap-total-num">{usd(orderTotal)}</span>
              </div>
              <p className="pm4-recap-note">
                {isFree ? 'No charge — this account is free.' : 'One-time charge. No subscription.'}{' '}
                <a href="/legal/refund-policy" target="_blank" rel="noopener noreferrer">
                  Refund Policy
                </a>
                .
                {billing === 'activation' && (
                  <>
                    {' '}You pay {usd(orderTotal)} now. The {usd(ACTIVATION_FEE_USD)} activation fee is
                    a separate charge billed only after you pass the evaluation — it is not added to
                    today&apos;s total.
                  </>
                )}
              </p>
            </section>

            { }
            <div className="pm4-next">
              <span className="pm4-next-icon" aria-hidden>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <path d="m3 7 9 6 9-6" />
                </svg>
              </span>
              <span>
                Account credentials are emailed right after purchase.{' '}
                {billing === 'instant'
                  ? 'Instant Funded accounts are funded immediately.'
                  : 'Your evaluation starts as soon as you log in.'}
              </span>
            </div>

            { }
            {authChecked && !isAuthenticated && (
              <section className="pm4-section">
                <div className="pm4-section-head">
                  <span>Your details</span>
                  <a className="pm4-login-link" href="/login">
                    Log in
                  </a>
                </div>
                <div className="pm4-field">
                  <label htmlFor="pm4-email">Email</label>
                  <input
                    id="pm4-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                    required
                  />
                </div>
                <div className="pm4-field">
                  <label htmlFor="pm4-name">Full name</label>
                  <input
                    id="pm4-name"
                    type="text"
                    autoComplete="name"
                    placeholder="First Last"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    required
                  />
                </div>
              </section>
            )}

            { }
            {isFree ? (
              <div className="pm4-next" role="status">
                <span className="pm4-next-icon" aria-hidden>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 6 9 17l-5-5" />
                  </svg>
                </span>
                <span>No card required — this account is <strong>free</strong>. Just confirm below to claim it.</span>
              </div>
            ) : (
            <section className="pm4-section">
              <div className="pm4-section-head">
                <span>Card</span>
                <span className="pm4-pci">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <rect x="3" y="11" width="18" height="11" rx="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                  Encrypted · card never touches our server
                </span>
              </div>
              <div className="pm4-field">
                <label htmlFor="pm4-cardname">Name on card</label>
                <input
                  id="pm4-cardname"
                  autoComplete="cc-name"
                  placeholder="Name as it appears on the card"
                  value={cardName}
                  onChange={(e) => setCardName(e.target.value)}
                />
              </div>
              <div className="pm4-field">
                <label htmlFor="pm4-card">Card number</label>
                <input
                  id="pm4-card"
                  inputMode="numeric"
                  autoComplete="cc-number"
                  placeholder="1234 5678 9012 3456"
                  value={cardNumber}
                  onChange={(e) => setCardNumber(formatCard(e.target.value))}
                  required
                />
              </div>
              <div className="pm4-field-row">
                <div className="pm4-field">
                  <label htmlFor="pm4-exp">Expiry</label>
                  <input
                    id="pm4-exp"
                    inputMode="numeric"
                    autoComplete="cc-exp"
                    placeholder="MM/YY"
                    value={cardExpiry}
                    onChange={(e) => setCardExpiry(formatExpiry(e.target.value))}
                    required
                  />
                </div>
                <div className="pm4-field">
                  <label htmlFor="pm4-cvv">CVV</label>
                  <input
                    id="pm4-cvv"
                    inputMode="numeric"
                    autoComplete="cc-csc"
                    placeholder="123"
                    value={cardCvv}
                    onChange={(e) => setCardCvv(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    required
                  />
                </div>
              </div>
              {

 }
              <div className="pm4-section-head" style={{ marginTop: 18 }}>Billing address</div>
              <div className="pm4-field">
                <label htmlFor="pm4-billing-street">Street address</label>
                <input
                  id="pm4-billing-street"
                  autoComplete="billing street-address"
                  placeholder="123 Main St, Apt 4B"
                  value={billingStreet}
                  onChange={(e) => setBillingStreet(e.target.value.slice(0, 60))}
                />
              </div>
              <div className="pm4-field-row">
                <div className="pm4-field">
                  <label htmlFor="pm4-billing-city">City</label>
                  <input
                    id="pm4-billing-city"
                    autoComplete="billing address-level2"
                    placeholder="Beverly Hills"
                    value={billingCity}
                    onChange={(e) => setBillingCity(e.target.value.slice(0, 40))}
                  />
                </div>
                <div className="pm4-field">
                  <label htmlFor="pm4-billing-state">State / Province</label>
                  <input
                    id="pm4-billing-state"
                    autoComplete="billing address-level1"
                    placeholder="CA"
                    value={billingState}
                    onChange={(e) => setBillingState(e.target.value.slice(0, 40))}
                  />
                </div>
              </div>
              <div className="pm4-field-row">
                <div className="pm4-field">
                  <label htmlFor="pm4-billing-zip">ZIP / Postal code</label>
                  <input
                    id="pm4-billing-zip"
                    autoComplete="billing postal-code"
                    placeholder="90210"
                    value={billingZip}
                    onChange={(e) => setBillingZip(e.target.value.replace(/[^A-Za-z0-9 -]/g, '').slice(0, 20))}
                  />
                </div>
                <div className="pm4-field">
                  <label htmlFor="pm4-billing-country">Country</label>
                  <select
                    id="pm4-billing-country"
                    autoComplete="billing country"
                    value={billingCountry}
                    onChange={(e) => setBillingCountry(e.target.value)}
                  >
                    <option value="">Select country</option>
                    {ALLOWED_COUNTRY_OPTIONS.map((c) => (
                      <option key={c.code} value={c.code}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="pm4-fineprint">
                Enter the address on your card&apos;s billing statement — it helps your bank approve the payment.
              </p>
            </section>
            )}

            {

 }
            <label className="pm4-accept">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => {
                  setAccepted(e.target.checked)
                  if (e.target.checked) setError(null)
                }}
              />
              <span>
                I have read the{' '}
                <a href="/legal/risk-disclosure" target="_blank" rel="noopener noreferrer">
                  Risk Disclosure
                </a>{' '}
                and understand all trading on {BRAND.name} is simulated. {BRAND.name} is an evaluation provider
                and the counterparty to every trade, not a registered broker-dealer. I agree to the{' '}
                <a href="/legal/terms" target="_blank" rel="noopener noreferrer">
                  Terms
                </a>{' '}
                and{' '}
                <a href="/legal/trader-agreement" target="_blank" rel="noopener noreferrer">
                  Trader Agreement
                </a>
                .
              </span>
            </label>

            {

 }
            <label className="pm4-accept">
              <input
                type="checkbox"
                checked={noRefundAccepted}
                onChange={(e) => {
                  setNoRefundAccepted(e.target.checked)
                  if (e.target.checked) setError(null)
                }}
              />
              <span>
                I understand that <strong>all sales are final and this purchase is non-refundable</strong>,
                whether or not I place a trade, and I have read and agree to the{' '}
                <a href="/legal/refund-policy" target="_blank" rel="noopener noreferrer">
                  Refund Policy
                </a>
                .
              </span>
            </label>

            {

 }
            <TurnstileWidget ref={turnstileRef} />

            {error && <div className="pm4-error" role="alert">{error}</div>}

            <button type="submit" className="pm4-pay" disabled={processing || !accepted || !noRefundAccepted}>
              {processing
                ? (isFree ? 'Claiming…' : 'Processing…')
                : isFree
                  ? 'Claim free account'
                  : CHECKOUT_LIVE
                    ? `Pay ${usd(orderTotal)}`
                    : `Validate ${usd(orderTotal)} order (dry run)`}
            </button>
            <p className="pm4-fineprint">
              <span className="pm4-trust">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <rect x="3" y="11" width="18" height="11" rx="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                Secured by Authorize.Net · Visa, Mastercard, Amex
              </span>
              <br />
              Pricing is confirmed server-side at checkout.
            </p>
          </form>
        )}
      </div>
    </div>
  )
}
