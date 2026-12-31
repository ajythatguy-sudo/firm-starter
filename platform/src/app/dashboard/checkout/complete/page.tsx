'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect, Suspense } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import Link from 'next/link'

function CheckoutCompleteContent() {
  const searchParams = useSearchParams()
  const router = useRouter()

  const statusParam = searchParams.get('status')
  const [status, setStatus] = useState<'loading' | 'success' | 'processing' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)

  const orderId = searchParams.get('orderId')

  useEffect(() => {

    if (statusParam === 'success' && (window as any).fbq) {
      let alreadyFired = false
      try { alreadyFired = sessionStorage.getItem('purchase_pixel_fired') === '1'; sessionStorage.removeItem('purchase_pixel_fired') } catch {}
      if (!alreadyFired) {
        const amount = searchParams.get('amount')
        const product = searchParams.get('product')

        ;(window as any).fbq('track', 'Purchase', {
          value: amount ? parseFloat(amount) : 0,
          currency: 'USD',
          content_ids: product ? [product] : [`${BRAND.name} Evaluation`],
          content_type: 'product',
          content_name: product || `${BRAND.name} Evaluation`,
        }, orderId ? { eventID: orderId } : undefined)
      }
    }

    if (statusParam === 'success' && BRAND.xPurchase && (window as any).twq) {
      const dedupKey = `purchase_x_fired:${orderId || 'no_order'}`
      let xAlreadyFired = false
      try { xAlreadyFired = sessionStorage.getItem(dedupKey) === '1' } catch {}
      if (!xAlreadyFired) {
        ;(window as any).twq('event', BRAND.xPurchase, {})
        try { sessionStorage.setItem(dedupKey, '1') } catch {}
      }
    }

    if (statusParam === 'success' && BRAND.googlePurchase && typeof (window as any).gtag === 'function') {
      const dedupKey = `purchase_google_fired:${orderId || 'no_order'}`
      let gAlreadyFired = false
      try { gAlreadyFired = sessionStorage.getItem(dedupKey) === '1' } catch {}
      if (!gAlreadyFired) {
        const amountParam = searchParams.get('amount')
        const amountNum = amountParam ? parseFloat(amountParam) : NaN
        ;(window as any).gtag('event', 'conversion', {
          send_to: BRAND.googlePurchase,
          value: Number.isFinite(amountNum) && amountNum > 0 ? amountNum : 1.0,
          currency: 'USD',
          transaction_id: orderId || '',
        })
        try { sessionStorage.setItem(dedupKey, '1') } catch {}
      }
    }

    if (statusParam === 'success') {

      if (orderId) {
        setStatus('processing')
        let attempts = 0
        const poll = setInterval(async () => {
          attempts++
          try {
            const res = await fetch(`/api/checkout/status?orderId=${encodeURIComponent(orderId)}`)
            const data = await res.json()
            if (data.status === 'completed') {
              clearInterval(poll)
              setStatus('success')
              setTimeout(() => router.push('/dashboard'), 3000)
            } else if (attempts >= 40) {
              clearInterval(poll)
              setStatus('success')
              setTimeout(() => router.push('/dashboard'), 3000)
            }
          } catch {

          }
        }, 3000)
        return () => clearInterval(poll)
      } else {
        setStatus('success')
        setTimeout(() => router.push('/dashboard'), 3000)
      }
    } else if (statusParam === 'cancelled') {
      setStatus('error')
      setError('Checkout was cancelled')
    } else {
      setStatus('error')
      setError('Something went wrong with your payment.')
    }
  }, [statusParam, router, searchParams, orderId])

  if (status === 'loading') {
    return (
      <div className="text-center">
        <div className="spinner w-12 h-12 mx-auto mb-4" />
        <h1 className="text-xl font-bold mb-2">Verifying Payment...</h1>
        <p className="text-slate-500 dark:text-slate-400">Please wait while we confirm your payment.</p>
      </div>
    )
  }

  if (status === 'success') {
    return (
      <div className="text-center">
        <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center">
          <svg className="w-8 h-8 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        </div>
        <h1 className="text-2xl font-bold mb-2 text-emerald-600 dark:text-emerald-400">Payment Successful!</h1>
        <p className="text-slate-500 dark:text-slate-400 mb-6">
          Your account is being set up.<br />
          You'll receive an email with your account details shortly.
        </p>
        <p className="text-sm text-slate-400 dark:text-slate-500 mb-6">Redirecting to dashboard...</p>
        <Link href="/dashboard" className="btn btn-primary">
          Go to Dashboard Now
        </Link>
      </div>
    )
  }

  if (status === 'processing') {
    return (
      <div className="text-center">
        <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-amber-100 dark:bg-amber-900/40 flex items-center justify-center">
          <svg className="w-8 h-8 text-amber-600 dark:text-amber-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
        </div>
        <h1 className="text-xl font-bold mb-2 text-amber-700 dark:text-amber-400">Payment Processing</h1>
        <p className="text-slate-500 dark:text-slate-400 mb-6">
          Your payment is being processed. This may take a moment.
        </p>
        <Link href="/dashboard" className="btn btn-secondary">
          Go to Dashboard
        </Link>
      </div>
    )
  }

  return (
    <div className="text-center">
      <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-red-100 dark:bg-red-900/40 flex items-center justify-center">
        <svg className="w-8 h-8 text-red-600 dark:text-red-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
      </div>
      <h1 className="text-xl font-bold mb-2 text-red-600 dark:text-red-400">Payment Issue</h1>
      <p className="text-slate-500 dark:text-slate-400 mb-6">{error || 'Something went wrong with your payment.'}</p>
      <div className="flex gap-4 justify-center">
        <Link href="/dashboard/checkout" className="btn btn-primary">
          Try Again
        </Link>
        <Link href="/dashboard/billing" className="btn btn-secondary">
          Go to Billing
        </Link>
      </div>
    </div>
  )
}

export default function CheckoutCompletePage() {
  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="card max-w-lg w-full">
        <Suspense fallback={
          <div className="text-center">
            <div className="spinner w-12 h-12 mx-auto mb-4" />
            <p className="text-slate-500 dark:text-slate-400">Loading...</p>
          </div>
        }>
          <CheckoutCompleteContent />
        </Suspense>
      </div>
    </div>
  )
}
