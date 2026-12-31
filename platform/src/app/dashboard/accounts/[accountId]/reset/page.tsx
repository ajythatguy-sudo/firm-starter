'use client'

import { useCallback, useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import Script from 'next/script'

const AUTHNET_ACCEPT_JS_URL = process.env.NEXT_PUBLIC_AUTHNET_SANDBOX === 'false'
  ? 'https://js.authorize.net/v1/Accept.js'
  : 'https://jstest.authorize.net/v1/Accept.js'

interface Quote {
  eligible: boolean
  reason?: string

  provider?: 'volumetrica' | 'wealthcharts' | 'tradesea'
  accountId?: string
  accountType?: string
  accountSize?: number
  billingStyle?: string
  priceUsd?: number
  expiresAt?: string
  secondsRemaining?: number
}

interface ResetResult {
  refId?: string
  transId?: string
  amountUsd?: number

  accountStatus?: string
}

const ACCOUNTS_TAB_HREF = '/dashboard?tab=accounts'

function hardNavigateToAccounts() {
  window.location.assign(ACCOUNTS_TAB_HREF)
}

export default function ResetEvalPage() {
  const params = useParams<{ accountId: string }>()
  const router = useRouter()
  const accountId = params?.accountId

  const [quote, setQuote] = useState<Quote | null>(null)
  const [loading, setLoading] = useState(true)
  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ResetResult | null>(null)
  const [now, setNow] = useState<number>(() => Date.now())

  const fetchQuote = useCallback(async () => {
    if (!accountId) return
    try {
      const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/reset/quote`, { cache: 'no-store' })
      const data = await res.json()
      if (res.status === 401) {
        router.push('/login')
        return
      }
      setQuote(data)
    } catch (err: any) {
      setError(err?.message || 'Failed to load reset offer')
    } finally {
      setLoading(false)
    }
  }, [accountId, router])

  useEffect(() => { fetchQuote() }, [fetchQuote])

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const submitPayment = async () => {
    if (!quote?.eligible || !accountId) return
    if (!cardNumber || !cardExpiry || !cardCvv) {
      setError('Fill in all card fields')
      return
    }
    const [expMonth, expYear] = cardExpiry.replace(/\s/g, '').split('/')
    if (!expMonth || !expYear) {
      setError('Invalid expiry format. Use MM/YY')
      return
    }

    setProcessing(true)
    setError(null)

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
      if (!Accept) throw new Error('Payment system not loaded. Please refresh.')

      const opaqueData = await new Promise<{ dataDescriptor: string; dataValue: string }>((resolve, reject) => {
        Accept.dispatchData({ authData, cardData }, (response: any) => {
          if (response.messages.resultCode === 'Error') {
            reject(new Error(response.messages.message.map((m: any) => m.text).join('. ')))
          } else {
            resolve(response.opaqueData)
          }
        })
      })

      const res = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/reset/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataDescriptor: opaqueData.dataDescriptor,
          dataValue: opaqueData.dataValue,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Reset failed')

      setResult({
        refId: data.refId,
        transId: data.transId,
        amountUsd: typeof data.amountUsd === 'number' ? data.amountUsd : undefined,
        accountStatus: data.account?.status,
      })
    } catch (err: any) {
      setError(err?.message || 'Payment failed')
    } finally {
      setProcessing(false)
    }
  }

  const secondsLeft = quote?.expiresAt
    ? Math.max(0, Math.floor((new Date(quote.expiresAt).getTime() - now) / 1000))
    : 0
  const hours = Math.floor(secondsLeft / 3600)
  const mins = Math.floor((secondsLeft % 3600) / 60)
  const secs = secondsLeft % 60

  const backLabel = (
    <>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M11 17l-5-5m0 0l5-5m-5 5h12" />
      </svg>
      Back to accounts
    </>
  )

  return (
    <main className="relative min-h-screen bg-[#08070a] text-[#f5f5f5]">
      <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />

      { }
      <div
        aria-hidden
        className="pointer-events-none fixed inset-x-0 top-0 h-72"
        style={{ background: 'radial-gradient(60% 100% at 50% 0%, rgba(220,20,60,0.15), transparent 70%)' }}
      />

      <div className="relative mx-auto w-full max-w-lg px-5 py-12 lg:py-20">
        {
 }
        {result ? (
          <button
            type="button"
            onClick={hardNavigateToAccounts}
            className="inline-flex items-center gap-1.5 text-[13px] text-[#a9a7b0] transition-colors hover:text-white"
          >
            {backLabel}
          </button>
        ) : (
          <Link
            href={ACCOUNTS_TAB_HREF}
            className="inline-flex items-center gap-1.5 text-[13px] text-[#a9a7b0] transition-colors hover:text-white"
          >
            {backLabel}
          </Link>
        )}

        <header className="mt-5">
          <h1 className="text-2xl lg:text-[28px] font-bold tracking-[-0.02em]">
            {result
              ? 'Reset complete'
              : quote?.accountType === 'funded' ? 'Reset funded account' : 'Reset evaluation'}
          </h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-[#a9a7b0]">
            {result
              ? 'Your trading days, winning days, balance, and drawdown are back at the start. A receipt is on its way to your email.'
              : 'One shot to skip buying a new account. Your trading days, winning days, balance, and drawdown all reset to the start.'}
          </p>
        </header>

        {result && (
          <div className="mt-7 rounded-[18px] border border-[#34d399]/25 bg-[#34d399]/[0.06] p-6">
            <div className="flex items-start gap-3">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#34d399" strokeWidth={2.6} className="mt-0.5 shrink-0">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-white">
                  {result.accountStatus === 'awaiting_agreement'
                    ? 'Reset applied — one step left'
                    : 'Your account is active again'}
                </h2>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#a9a7b0]">
                  {result.amountUsd != null
                    ? `We charged $${result.amountUsd.toFixed(2)} and reset the account. `
                    : 'The reset has been applied. '}
                  {result.accountStatus === 'awaiting_agreement'
                    ? 'Sign the account agreement from your accounts page to start trading again.'
                    : 'Log back in on the same platform credentials — nothing to set up.'}
                </p>
                {result.refId && (
                  <p className="mt-3 text-[12px] text-[#6f6d77]">
                    Reference <span className="font-mono text-[#cbc9d2]">{result.refId}</span>
                    {result.transId ? (
                      <>
                        {' · '}transaction <span className="font-mono text-[#cbc9d2]">{result.transId}</span>
                      </>
                    ) : null}
                    {' — quote it if you contact support.'}
                  </p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={hardNavigateToAccounts}
              className="mt-5 min-h-[44px] w-full rounded-xl bg-white/[0.06] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-white/[0.1]"
            >
              Back to my accounts
            </button>
          </div>
        )}

        {!result && loading && (
          <div className="mt-7 space-y-3">
            <div className="h-[176px] rounded-[18px] border border-white/[0.06] bg-white/[0.02] animate-pulse" />
            <div className="h-[248px] rounded-[18px] border border-white/[0.06] bg-white/[0.02] animate-pulse" />
          </div>
        )}

        {!result && !loading && quote && !quote.eligible && (
          <div className="mt-7 rounded-[18px] border border-white/10 bg-white/[0.035] p-6">
            <h2 className="text-base font-semibold text-white">Reset not available</h2>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[#a9a7b0]">
              {quote.reason || 'This account is not eligible for a reset.'}
            </p>
            {

 }
            <Link
              href={
                quote.provider === 'wealthcharts'
                  ? '/dashboard/checkout?accountProvider=wealthcharts'
                  : '/dashboard/checkout'
              }
              className="mt-4 inline-flex items-center rounded-xl bg-[#dc143c] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#c41e1e]"
            >
              Start a new evaluation
            </Link>
          </div>
        )}

        {!result && !loading && quote?.eligible && (
          <div className="mt-7 space-y-4">
            { }
            <div
              className="rounded-[18px] border border-[#dc143c]/25 p-6"
              style={{ background: 'linear-gradient(180deg, rgba(220,20,60,0.08), rgba(220,20,60,0.02))' }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#ff1f4b]">
                    {quote.accountType === 'funded' ? 'Funded reset - limited window' : '40% off - limited window'}
                  </div>
                  <h2 className="mt-1.5 text-lg font-bold text-white">
                    {quote.accountType === 'funded'
                      ? `$${(quote.accountSize! / 1000).toFixed(0)}K Funded reset`
                      : `$${(quote.accountSize! / 1000).toFixed(0)}K ${quote.billingStyle === 'activation' ? 'Activation' : 'Standard'} reset`}
                  </h2>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[#6f6d77]">Pay now</div>
                  <div className="mt-1 text-[26px] font-extrabold leading-none tabular-nums text-white">
                    ${quote.priceUsd?.toFixed(2)}
                  </div>
                </div>
              </div>

              {secondsLeft > 0 ? (
                <div className="mt-4 flex items-center gap-2 text-[13px]">
                  <span className="text-[#a9a7b0]">Offer expires in</span>
                  <span className="font-mono font-bold tabular-nums text-[#ff1f4b]">
                    {hours.toString().padStart(2, '0')}h {mins.toString().padStart(2, '0')}m {secs.toString().padStart(2, '0')}s
                  </span>
                </div>
              ) : (
                <div className="mt-4 text-[13px] font-medium text-[#ff1f4b]">
                  Offer just expired. Refresh to see the latest status.
                </div>
              )}

              <ul className="mt-5 space-y-2 text-[13px] leading-snug text-[#cbc9d2]">
                {[
                  'Same account, fresh start. Trading days, winning days, and balance reset',
                  'Drawdown floor returns to its starting value',
                  'No new account to set up, same login credentials',
                  'Standard evaluation rules apply from cycle start',
                ].map((line) => (
                  <li key={line} className="flex gap-2.5">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#34d399" strokeWidth={2.6} className="mt-0.5 shrink-0">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>

            { }
            <div className="rounded-[18px] border border-white/10 bg-white/[0.035] p-6">
              <h3 className="mb-3 text-sm font-semibold text-white">Card details</h3>
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#a9a7b0]">Card number</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="cc-number"
                    placeholder="1234 5678 9012 3456"
                    value={cardNumber}
                    onChange={e => setCardNumber(e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-white placeholder-white/25 outline-none transition focus:border-[#dc143c] focus:ring-2 focus:ring-[#dc143c]/35"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#a9a7b0]">Expiry (MM/YY)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="cc-exp"
                      placeholder="MM/YY"
                      value={cardExpiry}
                      onChange={e => setCardExpiry(e.target.value)}
                      className="min-h-[44px] w-full rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-white placeholder-white/25 outline-none transition focus:border-[#dc143c] focus:ring-2 focus:ring-[#dc143c]/35"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[#a9a7b0]">CVV</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="cc-csc"
                      placeholder="123"
                      value={cardCvv}
                      onChange={e => setCardCvv(e.target.value)}
                      className="min-h-[44px] w-full rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-white placeholder-white/25 outline-none transition focus:border-[#dc143c] focus:ring-2 focus:ring-[#dc143c]/35"
                    />
                  </div>
                </div>

                {error && (
                  <div className="rounded-lg border border-[#dc143c]/35 bg-[#dc143c]/10 p-3 text-[13px] text-[#ff8fa3]">
                    {error}
                  </div>
                )}

                <button
                  onClick={submitPayment}
                  disabled={processing || secondsLeft <= 0}
                  className="min-h-[48px] w-full rounded-xl py-3.5 font-semibold text-white shadow-[0_6px_18px_rgba(220,20,60,0.28)] transition hover:brightness-110 disabled:cursor-default disabled:opacity-50 disabled:shadow-none"
                  style={{ background: 'linear-gradient(180deg, #dc143c, #c41e1e)' }}
                >
                  {processing ? 'Processing...' : `Pay $${quote.priceUsd?.toFixed(2)} & Reset`}
                </button>

                <p className="text-center text-[11px] text-[#6f6d77]">
                  Card tokenized client-side at Authorize.net. PCI scope: SAQ-A.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
