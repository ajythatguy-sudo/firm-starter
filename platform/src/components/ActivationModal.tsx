'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect } from 'react'
import Script from 'next/script'
import { Z_LAYERS } from '@/components/dashboard-v4/z-layers'
import { useOverlaySlot } from '@/components/dashboard-v4/overlay-coordinator'

const AUTHNET_ACCEPT_JS_URL = process.env.NEXT_PUBLIC_AUTHNET_SANDBOX === 'false'
  ? 'https://js.authorize.net/v1/Accept.js'
  : 'https://jstest.authorize.net/v1/Accept.js'

const ACTIVATION_FEE = 129

type Account = {
  id: string
  accountSize: number
}

type Props = {
  account: Account
  onClose: () => void
  onSuccess: () => void
}

export default function ActivationModal({ account, onClose, onSuccess }: Props) {

  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')
  const [cardProcessing, setCardProcessing] = useState(false)
  const [cardError, setCardError] = useState<string | null>(null)
  const [cardSuccess, setCardSuccess] = useState(false)

  const sizeLabel = account.accountSize >= 150000 ? '$150K' : account.accountSize >= 100000 ? '$100K' : account.accountSize >= 50000 ? '$50K' : '$25K'

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const mayRender = useOverlaySlot('ACTIVATION', true)

  const submitCardPayment = async () => {
    if (!cardNumber || !cardExpiry || !cardCvv) {
      setCardError('Please fill in all card fields')
      return
    }
    setCardProcessing(true)
    setCardError(null)

    const [expMonth, expYear] = cardExpiry.replace(/\s/g, '').split('/')
    if (!expMonth || !expYear) {
      setCardError('Invalid expiry format. Use MM/YY')
      setCardProcessing(false)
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

      const res = await fetch('/api/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod: 'card',
          evalAccountId: account.id,
          dataDescriptor: opaqueData.dataDescriptor,
          dataValue: opaqueData.dataValue,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Payment failed')

      setCardSuccess(true)
      if ((window as any).fbq) {
        (window as any).fbq('track', 'Purchase', {
          value: ACTIVATION_FEE,
          currency: 'USD',
          content_name: `${BRAND.name} ${sizeLabel} Activation Fee`,
        })
      }
      setTimeout(() => onSuccess(), 1500)
    } catch (err: any) {
      setCardError(err.message || 'Payment failed')
    } finally {
      setCardProcessing(false)
    }
  }

  if (!mayRender) return null

  return (
    <div

      className="fixed inset-0 bg-black/60 flex items-start sm:items-center justify-center p-4 overflow-y-auto"
      style={{ zIndex: Z_LAYERS.ACTIVATION }}
      onClick={onClose}
    >
      <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />

      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg my-8 relative"
        onClick={(e) => e.stopPropagation()}
      >
        { }
        <button
          onClick={onClose}
          className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500 transition-colors"
          aria-label="Close"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        <div className="p-6 sm:p-8">
          { }
          <div className="text-center mb-6">
            <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-emerald-100 flex items-center justify-center">
              <svg className="w-6 h-6 text-emerald-600" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h2 className="text-2xl font-bold text-slate-900 mb-1">Activate Your Funded Account</h2>
            <p className="text-slate-500 text-sm">You passed your {sizeLabel} evaluation! Pay the one-time activation fee to start trading funded.</p>
          </div>

          { }
          <div className="bg-slate-50 rounded-xl p-4 mb-5 border border-slate-100">
            <div className="flex justify-between items-center py-1.5">
              <span className="text-slate-500 text-sm">Account Size</span>
              <span className="font-mono font-semibold text-slate-900">{sizeLabel}</span>
            </div>
            <div className="flex justify-between items-center py-1.5">
              <span className="text-slate-500 text-sm">Profit Split</span>
              <span className="font-semibold text-emerald-600">90% You / 10% Firm</span>
            </div>
            <div className="flex justify-between items-center py-1.5 border-t border-slate-200 mt-1 pt-3">
              <span className="text-slate-700 font-semibold">Activation Fee</span>
              <span className="font-mono font-bold text-2xl text-slate-900">${ACTIVATION_FEE}</span>
            </div>
          </div>

          { }
          <div>
            {cardSuccess ? (
              <div className="text-center py-6">
                <div className="w-14 h-14 mx-auto mb-3 rounded-full bg-emerald-100 flex items-center justify-center">
                  <svg className="w-7 h-7 text-emerald-600" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <h3 className="text-lg font-semibold text-emerald-600 mb-1">Payment Successful!</h3>
                <p className="text-sm text-slate-500">Your funded account is being created…</p>
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">Card Number</label>
                    <input
                      type="text"
                      value={cardNumber}
                      onChange={(e) => {
                        const v = e.target.value.replace(/\D/g, '').slice(0, 16)
                        setCardNumber(v.replace(/(.{4})/g, '$1 ').trim())
                        setCardError(null)
                      }}
                      placeholder="4111 1111 1111 1111"
                      className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                      disabled={cardProcessing}
                      inputMode="numeric"
                      autoComplete="cc-number"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-500 mb-1">Expiry</label>
                      <input
                        type="text"
                        value={cardExpiry}
                        onChange={(e) => {
                          let v = e.target.value.replace(/[^\d/]/g, '').slice(0, 5)
                          if (v.length === 2 && !v.includes('/') && cardExpiry.length < 3) v += '/'
                          setCardExpiry(v)
                          setCardError(null)
                        }}
                        placeholder="MM/YY"
                        className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                        disabled={cardProcessing}
                        inputMode="numeric"
                        autoComplete="cc-exp"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-500 mb-1">CVV</label>
                      <input
                        type="text"
                        value={cardCvv}
                        onChange={(e) => {
                          setCardCvv(e.target.value.replace(/\D/g, '').slice(0, 4))
                          setCardError(null)
                        }}
                        placeholder="123"
                        className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-base font-mono focus:outline-none focus:ring-2 focus:ring-[#DC143C] focus:border-transparent"
                        disabled={cardProcessing}
                        inputMode="numeric"
                        autoComplete="cc-csc"
                      />
                    </div>
                  </div>
                </div>

                {cardError && (
                  <div className="mt-3 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{cardError}</div>
                )}

                <button
                  onClick={submitCardPayment}
                  disabled={cardProcessing || !cardNumber || !cardExpiry || !cardCvv}
                  className="w-full mt-4 py-4 text-lg font-semibold rounded-lg bg-[#DC143C] hover:bg-[#b01030] text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {cardProcessing ? (
                    <>
                      <div className="spinner w-5 h-5" /> Processing…
                    </>
                  ) : (
                    <>Pay ${ACTIVATION_FEE}</>
                  )}
                </button>
                <p className="mt-3 text-xs text-slate-400 text-center">Secure payment powered by Authorize.net</p>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
