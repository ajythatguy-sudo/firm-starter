'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import DashboardShell from '@/components/DashboardShell'

interface User {
  subscriptionStatus?: string
  isAdmin?: boolean
}

interface Payment {
  id: string
  amount: number
  currency: string
  status: string
  productType?: string
  createdAt: string
}

interface SubscriptionInfo {
  hasSubscription: boolean
  status?: string
  cancelAtPeriodEnd?: boolean
  currentPeriodEnd?: string
  currentPeriodEndFormatted?: string
}

interface L2Status {
  active: boolean
  expiresAt: string | null
  canceledAt: string | null
  priceUsd?: number
}

export default function BillingPage() {
  const router = useRouter()
  const [user, setUser] = useState<User | null>(null)
  const [payments, setPayments] = useState<Payment[]>([])
  const [subscriptionInfo, setSubscriptionInfo] = useState<SubscriptionInfo | null>(null)
  const [l2Status, setL2Status] = useState<L2Status | null>(null)
  const [loading, setLoading] = useState(true)
  const [cancelling, setCancelling] = useState(false)
  const [reactivating, setReactivating] = useState(false)
  const [showCancelConfirm, setShowCancelConfirm] = useState(false)

  useEffect(() => {
    fetchData()
  }, [])

  const fetchData = async () => {
    try {
      const userRes = await fetch('/api/auth/me')
      if (!userRes.ok) {
        router.push('/login')
        return
      }
      const userData = await userRes.json()
      setUser(userData.user)

      const [payRes, subRes, l2Res] = await Promise.all([
        fetch('/api/billing/payments'),
        fetch('/api/billing/cancel'),
        fetch('/api/upgrades/l2/status', { cache: 'no-store' }),
      ])

      if (payRes.ok) {
        const payData = await payRes.json()
        setPayments(payData.payments || [])
      }

      if (subRes.ok) {
        const subData = await subRes.json()
        setSubscriptionInfo(subData)
      }

      if (l2Res.ok) {
        const l2Data = await l2Res.json()
        setL2Status(l2Data)
      }
    } catch {
      router.push('/login')
    } finally {
      setLoading(false)
    }
  }

  const openBillingPortal = async () => {
    const res = await fetch('/api/billing/portal', { method: 'POST' })
    const data = await res.json()
    if (data.url) window.location.href = data.url
  }

  const handleCancelSubscription = async () => {
    setCancelling(true)
    try {
      const res = await fetch('/api/billing/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel' }),
      })
      if (res.ok) {
        await fetchData()
        setShowCancelConfirm(false)
      }
    } catch (err) {
      console.error('Cancel error:', err)
    } finally {
      setCancelling(false)
    }
  }

  const handleReactivateSubscription = async () => {
    setReactivating(true)
    try {
      const res = await fetch('/api/billing/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reactivate' }),
      })
      if (res.ok) {
        await fetchData()
      }
    } catch (err) {
      console.error('Reactivate error:', err)
    } finally {
      setReactivating(false)
    }
  }

  const getProductName = (productType?: string) => {
    switch (productType) {
      case 'standard_50k': return '$50K Standard Evaluation'
      case 'standard_100k': return '$100K Standard Evaluation'
      case 'standard_150k': return '$150K Standard Evaluation'
      case 'activation_50k': return '$50K Activation Evaluation'
      case 'activation_100k': return '$100K Activation Evaluation'
      case 'activation_150k': return '$150K Activation Evaluation'
      case 'instant_funded_50k': return '$50K Instant Funded'
      case 'instant_funded_100k': return '$100K Instant Funded'
      case 'instant_funded_150k': return '$150K Instant Funded'
      case 'activation_fee': return 'Activation Fee'
      case 'l2_market_data': return 'L2 Market Data (monthly)'
      case 'evaluation_renewal':
      case 'subscription_renewal': return 'Renewal'
      default: return productType || 'Account Purchase'
    }
  }

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30">
        <div className="spinner w-8 h-8" />
      </div>
    )
  }

  const hasL2 = !!l2Status?.active
  const hasLegacySub =
    !!subscriptionInfo?.hasSubscription &&
    (user?.subscriptionStatus === 'active' || user?.subscriptionStatus === 'cancelling')
  const hasAnySubscription = hasL2 || hasLegacySub

  const l2Cancelling = !!l2Status?.canceledAt
  const legacyCancelling = !!subscriptionInfo?.cancelAtPeriodEnd

  const formatDate = (iso?: string | null) =>
    iso ? new Date(iso).toLocaleDateString() : '—'

  return (
    <DashboardShell isAdmin={user?.isAdmin}>
      <div className="mb-8">
        <h1 className="text-2xl sm:text-3xl font-bold">Billing &amp; Payment History</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1">
          Your account purchases are one-time payments. Everything you&apos;ve paid for appears below.
        </p>
      </div>

      { }
      <div className="pf-panel mb-8">
        <div className="pf-panel-header">
          <div>
            <h2 className="pf-panel-title text-base sm:text-lg">Payment History</h2>
            <p className="pf-panel-sub">One-time account purchases and any add-ons</p>
          </div>
        </div>

        {payments.length === 0 ? (
          <div className="text-center py-10">
            <div className="w-12 h-12 mx-auto mb-4 bg-slate-100 dark:bg-white/5 rounded-full flex items-center justify-center">
              <svg className="w-6 h-6 text-slate-400 dark:text-slate-500" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z" />
              </svg>
            </div>
            <h3 className="text-lg font-semibold mb-1">No payments yet</h3>
            <p className="text-slate-600 dark:text-slate-300 mb-6">
              Your account purchases will appear here.
            </p>
            <Link href="/dashboard/checkout" className="btn btn-primary">
              Browse Evaluations
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/10">
                  <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Date</th>
                  <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Item</th>
                  <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Amount</th>
                  <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Status</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((pay) => (
                  <tr key={pay.id} className="border-b border-slate-100 dark:border-white/5">
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {new Date(pay.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-4">{getProductName(pay.productType)}</td>
                    <td className="py-3 px-4 font-mono whitespace-nowrap">
                      ${(pay.amount / 100).toFixed(2)}
                    </td>
                    <td className="py-3 px-4">
                      <span className={`badge ${pay.status === 'succeeded' ? 'badge-success' : 'badge-warning'}`}>
                        {pay.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      { }
      {hasAnySubscription && (
        <div className="pf-panel mb-8">
          <div className="pf-panel-header">
            <div>
              <h2 className="pf-panel-title text-base sm:text-lg">Active Subscriptions</h2>
              <p className="pf-panel-sub">Recurring items billed automatically</p>
            </div>
          </div>

          { }
          {hasL2 && (
            <div className="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-xl p-4 mb-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <div className="flex items-center gap-3 mb-1">
                    <span className="font-semibold">L2 Market Data</span>
                    {l2Cancelling ? (
                      <span className="badge badge-warning">Cancelling</span>
                    ) : (
                      <span className="badge badge-success">Active</span>
                    )}
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    {l2Cancelling ? (
                      <>Access ends {formatDate(l2Status?.expiresAt)} · your card will not be charged again</>
                    ) : (
                      <>Renews {formatDate(l2Status?.expiresAt)}{l2Status?.priceUsd ? ` · $${l2Status.priceUsd}/month` : ''}</>
                    )}
                  </p>
                </div>
                <Link href="/dashboard/upgrades" className="btn btn-secondary w-full sm:w-auto">
                  Manage
                </Link>
              </div>
            </div>
          )}

          { }
          {hasLegacySub && (
            <div className="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-xl p-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
                <div>
                  <div className="flex items-center gap-3 mb-1">
                    <span className="font-semibold">Subscription Plan</span>
                    {legacyCancelling ? (
                      <span className="badge badge-warning">Cancelling</span>
                    ) : (
                      <span className="badge badge-success">Active</span>
                    )}
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    {legacyCancelling ? (
                      <>Access ends {subscriptionInfo?.currentPeriodEndFormatted || '—'}</>
                    ) : (
                      <>Next billing date: {subscriptionInfo?.currentPeriodEndFormatted || 'N/A'}</>
                    )}
                  </p>
                </div>
                <button onClick={openBillingPortal} className="btn btn-secondary w-full sm:w-auto">
                  Update Payment Method
                </button>
              </div>

              { }
              {legacyCancelling ? (
                <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-lg p-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                      Your subscription is scheduled to end. Want to keep it?
                    </p>
                    <button
                      onClick={handleReactivateSubscription}
                      disabled={reactivating}
                      className="btn btn-primary w-full sm:w-auto"
                    >
                      {reactivating ? 'Reactivating...' : 'Keep Subscription'}
                    </button>
                  </div>
                </div>
              ) : (

                <div className="border-t border-slate-200 dark:border-white/10 pt-4">
                  {!showCancelConfirm ? (
                    <button
                      onClick={() => setShowCancelConfirm(true)}
                      className="text-red-600 hover:text-red-700 dark:text-red-300 text-sm underline"
                    >
                      Cancel this subscription
                    </button>
                  ) : (
                    <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 rounded-lg p-4">
                      <p className="text-sm mb-4">
                        Are you sure? You&apos;ll keep access until {subscriptionInfo?.currentPeriodEndFormatted || 'the end of your billing period'} and won&apos;t be charged again.
                      </p>
                      <div className="flex gap-3">
                        <button
                          onClick={handleCancelSubscription}
                          disabled={cancelling}
                          className="btn bg-red-600 hover:bg-red-700 text-white"
                        >
                          {cancelling ? 'Cancelling...' : 'Yes, Cancel'}
                        </button>
                        <button
                          onClick={() => setShowCancelConfirm(false)}
                          className="btn btn-secondary"
                        >
                          Never Mind
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </DashboardShell>
  )
}
