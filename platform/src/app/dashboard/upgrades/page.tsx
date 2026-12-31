'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Script from 'next/script'
import DashboardShell from '@/components/DashboardShell'

const AUTHNET_ACCEPT_JS_URL = process.env.NEXT_PUBLIC_AUTHNET_SANDBOX === 'false'
  ? 'https://js.authorize.net/v1/Accept.js'
  : 'https://jstest.authorize.net/v1/Accept.js'

type Status = {
  active: boolean
  expiresAt: string | null
  canceledAt: string | null
  dxAgreementSigned: boolean | null
  agreementUrl: string | null
  priceUsd: number
  periodDays: number
} | null

export default function UpgradesPage() {
  const router = useRouter()
  const [status, setStatus] = useState<Status>(null)
  const [loading, setLoading] = useState(true)

  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/upgrades/l2/status', { cache: 'no-store' })
      if (res.status === 401) {
        router.push('/login')
        return
      }
      const data = await res.json()
      setStatus(data)
    } catch (err) {

    } finally {
      setLoading(false)
    }
  }, [router])

  useEffect(() => { fetchStatus() }, [fetchStatus])

  useEffect(() => {
    if (!status?.active) return
    if (status.dxAgreementSigned !== false) return
    const id = setInterval(fetchStatus, 15_000)
    return () => clearInterval(id)
  }, [status?.active, status?.dxAgreementSigned, fetchStatus])

  const submitPayment = async () => {
    if (!cardNumber || !cardExpiry || !cardCvv) {
      setError('Please fill in all card fields')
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

      const res = await fetch('/api/upgrades/l2/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataDescriptor: opaqueData.dataDescriptor,
          dataValue: opaqueData.dataValue,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || 'Payment failed')
      }

      setCardNumber(''); setCardExpiry(''); setCardCvv('')
      await fetchStatus()
    } catch (err: any) {
      setError(err?.message || 'Payment failed')
    } finally {
      setProcessing(false)
    }
  }

  const cancelSubscription = async () => {
    try {
      setProcessing(true)
      const res = await fetch('/api/upgrades/l2/cancel', { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to cancel')
      await fetchStatus()
      setConfirmCancel(false)
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel')
    } finally {
      setProcessing(false)
    }
  }

  return (
    <DashboardShell>
      <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />
      <div className="max-w-3xl mx-auto">
        <header className="mb-6">
          <h1 className="text-xl lg:text-2xl font-bold text-slate-900 dark:text-slate-100">Upgrades</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">Optional add-ons for your trading account.</p>
        </header>

        { }
        {loading && (
          <div className="space-y-3">
            <div className="skeleton h-[180px] rounded-2xl" />
            <div className="skeleton h-[240px] rounded-2xl" />
          </div>
        )}

        { }
        {!loading && status && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm overflow-hidden mb-5">
            { }
            <div className="p-5 lg:p-6 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Level 2 Market Data</h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                    Powered by Deepdom® · CME futures · Real-time order book depth
                  </p>
                </div>
                {status.active ? (
                  <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300 whitespace-nowrap">
                    {status.canceledAt ? 'Cancelling' : 'Active'}
                  </span>
                ) : (
                  <span className="flex-shrink-0 text-xs font-medium px-2.5 py-1.5 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 whitespace-nowrap">
                    Not active
                  </span>
                )}
              </div>

              { }
              {status.active && (
                <div className="mt-4 space-y-3">
                  <div className="text-sm text-slate-600 dark:text-slate-300">
                    {status.canceledAt ? (
                      <>Access ends <span className="font-medium text-slate-900 dark:text-slate-100">{status.expiresAt ? new Date(status.expiresAt).toLocaleDateString() : '—'}</span>. Your card will not be charged again.</>
                    ) : (
                      <>Renews <span className="font-medium text-slate-900 dark:text-slate-100">{status.expiresAt ? new Date(status.expiresAt).toLocaleDateString() : '—'}</span> · ${status.priceUsd}/month</>
                    )}
                  </div>

                  {status.dxAgreementSigned === false && status.agreementUrl && (
                    <a
                      href={status.agreementUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-4 py-3 bg-amber-500 hover:bg-amber-600 text-white font-medium rounded-xl text-sm min-h-[44px]"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                      Sign the dxFeed market-data agreement
                    </a>
                  )}
                  {status.dxAgreementSigned === false && !status.agreementUrl && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">Waiting for the dxFeed agreement link — refresh in a moment.</p>
                  )}

                  {!status.canceledAt && !confirmCancel && (
                    <button
                      onClick={() => setConfirmCancel(true)}
                      className="text-sm text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 font-medium"
                    >
                      Cancel subscription
                    </button>
                  )}
                  {confirmCancel && (
                    <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40">
                      <p className="text-sm text-red-800 dark:text-red-300 mb-3">
                        Cancel L2? Access continues through <span className="font-medium">{status.expiresAt ? new Date(status.expiresAt).toLocaleDateString() : '—'}</span>. No refund for the remaining period.
                      </p>
                      <div className="flex gap-2">
                        <button onClick={cancelSubscription} disabled={processing} className="px-4 py-2 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white text-sm font-medium rounded-lg">
                          {processing ? 'Canceling…' : 'Yes, cancel'}
                        </button>
                        <button onClick={() => setConfirmCancel(false)} className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100">
                          Never mind
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              { }
              {!status.active && (
                <div className="mt-4">
                  <p className="text-2xl font-bold text-slate-900 dark:text-slate-100">
                    ${status.priceUsd}<span className="text-sm font-medium text-slate-500 dark:text-slate-400"> / month</span>
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Cancel anytime · Card billed every 30 days</p>
                </div>
              )}
            </div>

            { }
            <div className="p-5 lg:p-6 bg-slate-50 dark:bg-slate-900/40">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">What you get</h3>
              <ul className="text-sm text-slate-600 dark:text-slate-300 space-y-1.5 mb-5">
                <li className="flex gap-2"><span className="text-green-600 dark:text-green-400">✓</span> Full order book depth — every bid and ask at every price level</li>
                <li className="flex gap-2"><span className="text-green-600 dark:text-green-400">✓</span> Real-time DOM ladder for tape reading and order flow</li>
                <li className="flex gap-2"><span className="text-green-600 dark:text-green-400">✓</span> All CME futures {BRAND.name} supports (ES, NQ, RTY, YM, CL, GC + micros)</li>
              </ul>

              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">How to use after purchase</h3>
              <ol className="text-sm text-slate-600 dark:text-slate-300 space-y-1.5 mb-5 list-decimal list-inside">
                <li>Open DeepCharts (you'll be on the Deepdom® L2 layout automatically)</li>
                <li>Load a futures chart</li>
                <li>Click the DOM / Order Book widget icon on the right toolbar</li>
                <li>The ladder appears — price levels with bid/ask size at each tick</li>
              </ol>

              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 text-xs text-amber-800 dark:text-amber-300">
                <strong className="font-semibold">One-time:</strong> CME requires every L2 user to sign a market-data agreement (regardless of prop firm). After purchase you'll get a link — it's a 30-second form. L2 data does NOT flow until this is signed.
              </div>
            </div>

            { }
            {!status.active && (
              <div className="p-5 lg:p-6 border-t border-slate-100 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">Upgrade now</h3>
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Card number</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="cc-number"
                      placeholder="1234 5678 9012 3456"
                      value={cardNumber}
                      onChange={(e) => setCardNumber(e.target.value)}
                      className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Expiry (MM/YY)</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="cc-exp"
                        placeholder="MM/YY"
                        value={cardExpiry}
                        onChange={(e) => setCardExpiry(e.target.value)}
                        className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">CVV</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="cc-csc"
                        placeholder="123"
                        value={cardCvv}
                        onChange={(e) => setCardCvv(e.target.value)}
                        className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500"
                      />
                    </div>
                  </div>

                  {error && (
                    <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 text-sm text-red-800 dark:text-red-300">
                      {error}
                    </div>
                  )}

                  <button
                    onClick={submitPayment}
                    disabled={processing}
                    className="w-full py-3.5 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white font-semibold rounded-xl min-h-[48px]"
                  >
                    {processing ? 'Processing…' : `Upgrade to L2 — $${status.priceUsd}/month`}
                  </button>
                  <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
                    Your card is tokenized client-side and stored at Authorize.net, not on our servers. PCI scope: SAQ-A.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </DashboardShell>
  )
}
