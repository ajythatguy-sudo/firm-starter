'use client'

import { useEffect, useState } from 'react'
import Script from 'next/script'

export const AUTHNET_ACCEPT_JS_URL = process.env.NEXT_PUBLIC_AUTHNET_SANDBOX === 'false'
  ? 'https://js.authorize.net/v1/Accept.js'
  : 'https://jstest.authorize.net/v1/Accept.js'

export interface Powerup {
  type: string
  label: string
  description: string
  usd?: number
  ruleKey: string | null
  scope: string
  pricePer100Usd?: number
  enabled?: boolean

  consumable?: boolean
}

export function PowerupPurchaseModal({
  powerup,
  accountId,
  boostAmountUsd,
  onClose,
  onSuccess,
  onFailure,
  onReclamp,
}: {
  powerup: Powerup
  accountId: string

  boostAmountUsd: number | null
  onClose: () => void
  onSuccess: () => void
  onFailure: (message: string) => void

  onReclamp: (allowedMaxUsd: number) => void
}) {

  const isBoost = powerup.type === 'balance_boost' && typeof boostAmountUsd === 'number'

  const chargeUsd = isBoost
    ? Math.round(((boostAmountUsd as number) / 100) * (powerup.pricePer100Usd ?? 0))
    : powerup.usd ?? 0

  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !processing) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, processing])

  const submit = async () => {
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
          await new Promise((r) => setTimeout(r, 250))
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

      const res = await fetch('/api/powerups/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({

          ...(powerup.type.startsWith('session_boost_') || !accountId ? {} : { accountId }),
          powerupType: powerup.type,

          ...(isBoost ? { amountUsd: boostAmountUsd } : {}),
          dataDescriptor: opaqueData.dataDescriptor,
          dataValue: opaqueData.dataValue,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {

        if (isBoost && res.status === 400 && typeof data.allowedMaxUsd === 'number') {
          onReclamp(data.allowedMaxUsd)
        }
        throw new Error(data.error || 'Payment failed')
      }

      setCardNumber(''); setCardExpiry(''); setCardCvv('')
      onSuccess()
    } catch (err: any) {

      const message = err?.message || 'Payment failed'
      setError(message)
      onFailure(message)
    } finally {
      setProcessing(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-start sm:items-center justify-center p-4 overflow-y-auto"
      onClick={() => { if (!processing) onClose() }}
    >
      <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />

      <div
        className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-lg my-8 relative border border-slate-100 dark:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={() => { if (!processing) onClose() }}
          disabled={processing}
          className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400 transition-colors disabled:opacity-40"
          aria-label="Close"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        <div className="p-6 sm:p-8">
          <div className="mb-6">
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">{powerup.label}</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{powerup.description}</p>
          </div>

          <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-4 mb-5 border border-slate-100 dark:border-slate-800">
            {isBoost && (
              <div className="flex justify-between items-center mb-2 pb-2 border-b border-slate-200 dark:border-slate-700">
                <span className="text-slate-600 dark:text-slate-300 text-sm font-semibold">Added to your balance</span>
                <span className="font-mono font-bold text-lg text-slate-900 dark:text-slate-100">+${(boostAmountUsd as number).toLocaleString()}</span>
              </div>
            )}
            <div className="flex justify-between items-center">
              <span className="text-slate-600 dark:text-slate-300 text-sm font-semibold">{isBoost ? 'You pay' : 'One-time charge'}</span>
              <span className="font-mono font-bold text-2xl text-slate-900 dark:text-slate-100">${chargeUsd.toLocaleString()}</span>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Card number</label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="cc-number"
                placeholder="1234 5678 9012 3456"
                value={cardNumber}
                onChange={(e) => { setCardNumber(e.target.value); setError(null) }}
                disabled={processing}
                className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500 disabled:opacity-60"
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
                  onChange={(e) => { setCardExpiry(e.target.value); setError(null) }}
                  disabled={processing}
                  className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500 disabled:opacity-60"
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
                  onChange={(e) => { setCardCvv(e.target.value); setError(null) }}
                  disabled={processing}
                  className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500 disabled:opacity-60"
                />
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 text-sm text-red-800 dark:text-red-300">
                {error}
                <span className="block mt-1 text-xs text-red-600 dark:text-red-400">
                  Re-enter your card and try again — the previous attempt was not charged.
                </span>
              </div>
            )}

            <button
              onClick={submit}
              disabled={processing || !cardNumber || !cardExpiry || !cardCvv}
              className="w-full py-3.5 bg-red-500 hover:bg-red-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold rounded-xl min-h-[48px]"
            >
              {processing ? 'Processing…' : `Pay $${chargeUsd.toLocaleString()}`}
            </button>
            <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
              Your card is tokenized client-side and stored at Authorize.net, not on our servers. PCI scope: SAQ-A.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
