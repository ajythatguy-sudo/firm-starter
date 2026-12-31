'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import DashboardShell from '@/components/DashboardShell'

interface Commission {
  id: string
  amount: number
  status: 'pending' | 'approved' | 'paid'
  createdAt: string
  paidAt?: string
  referredUserName?: string
  paymentType?: string
  paymentAmount?: number
}

interface ReferredUser {
  id: string
  name: string
  email: string
  signedUp: string
  hasPurchased: boolean
  purchases: number
  allProducts?: string[]
  commissionAmount?: number
  revenueGenerated?: number
}

interface AffiliatePayout {
  id: string
  amount: number
  status: string
  payoutMethod?: string
  payoutEmail?: string
  createdAt: string
  processedAt?: string
}

interface SaleTypeBreakdownRow {
  type: string
  label: string
  count: number
  revenue: number
}

interface CreditEligibleSku {
  accountSize: string
  billingStyle: 'standard' | 'activation'
  priceUsd: number
  priceCents: number

  fullPriceUsd?: number
  promoRate?: number
  affordable: boolean

  deferredActivationFeeUsd?: number
}

interface AffiliateData {
  isAffiliate: boolean
  affiliateCode?: string
  commissionRate?: number
  referralLink?: string
  trackingLink?: string
  payoutEmail?: string
  availableBalance?: number

  creditSpendableBalanceCents?: number
  creditEligibleSkus?: CreditEligibleSku[]
  stats: {
    totalReferrals: number
    activeReferrals: number
    totalRevenue: number
    totalCut: number
    pendingEarnings: number
    paidEarnings: number
    clicksRecent?: number
    clicksTotal?: number
    totalSales?: number
    conversionRate?: number
  }
  salesTypeBreakdown?: SaleTypeBreakdownRow[]
  commissions: Commission[]
  referredUsers: ReferredUser[]
  payoutHistory: AffiliatePayout[]

  partnerProgramEnabled?: boolean
  partner?: {
    enabled: boolean
    overrideRate: number
    recruitmentLink: string
    overrideEarningsPending: number
    overrideEarningsPaid: number

    subAffiliates: Array<{ key: string; name: string; joinedAt: string }>
  }
}

export default function AffiliatePage() {
  const router = useRouter()
  const [data, setData] = useState<AffiliateData | null>(null)
  const [loading, setLoading] = useState(true)
  const [applying, setApplying] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [activeTab, setActiveTab] = useState<'overview' | 'tracking' | 'referrals' | 'commissions' | 'payouts' | 'partner'>('overview')
  const [recruitCopied, setRecruitCopied] = useState(false)
  const [trackingLinkCopied, setTrackingLinkCopied] = useState(false)
  const [customCode, setCustomCode] = useState('')
  const [codeError, setCodeError] = useState('')
  const [message] = useState('')

  const [selectedSku, setSelectedSku] = useState<CreditEligibleSku | null>(null)
  const [redeeming, setRedeeming] = useState(false)

  const [redeemToken, setRedeemToken] = useState<string | null>(null)
  const [redeemError, setRedeemError] = useState('')
  const [redeemSuccess, setRedeemSuccess] = useState<{ accountSize: string; billingStyle: string } | null>(null)

  useEffect(() => {
    fetchData()
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sp = new URLSearchParams(window.location.search).get('sponsor')
    if (sp && sp.trim()) {
      try { localStorage.setItem('pilot_sponsor', sp.trim()) } catch {   }
    }
  }, [])

  useEffect(() => {
    if (activeTab === 'partner' && data && !data.partnerProgramEnabled) {
      setActiveTab('overview')
    }
  }, [data, activeTab])

  const fetchData = async () => {
    try {
      const userRes = await fetch('/api/auth/me')
      if (!userRes.ok) {
        router.push('/login')
        return
      }
      const userData = await userRes.json()
      setIsAdmin(userData.user?.isAdmin)

      const affRes = await fetch('/api/affiliate')
      if (affRes.ok) {
        const affData = await affRes.json()
        setData(affData)
      }
    } catch {
      router.push('/login')
    } finally {
      setLoading(false)
    }
  }

  const validateCode = (code: string): boolean => {
    const regex = /^[A-Za-z0-9_]{3,20}$/
    if (!regex.test(code)) {
      setCodeError('Code must be 3-20 characters (letters, numbers, underscores only)')
      return false
    }
    setCodeError('')
    return true
  }

  const applyForAffiliate = async () => {
    if (customCode && !validateCode(customCode)) {
      return
    }

    setApplying(true)
    setCodeError('')

    try {

      let sponsorCode: string | undefined
      try { sponsorCode = localStorage.getItem('pilot_sponsor') || undefined } catch {   }
      const res = await fetch('/api/affiliate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customCode: customCode.toUpperCase() || undefined, sponsorCode })
      })

      if (res.ok) {
        try { localStorage.removeItem('pilot_sponsor') } catch {   }
        await fetchData()
      } else {
        const error = await res.json()
        setCodeError(error.error || 'Failed to create affiliate account')
      }
    } catch (err) {
      console.error('Failed to apply:', err)
      setCodeError('Failed to create affiliate account')
    } finally {
      setApplying(false)
    }
  }

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const usd = (cents: number) =>
    (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

  const sizeLabel = (size: string) => size.toUpperCase()
  const styleLabel = (style: string) =>
    style === 'activation' ? 'Activation' : 'Standard'

  const openRedeemConfirm = (sku: CreditEligibleSku) => {
    if (!sku.affordable) return
    setRedeemError('')
    setRedeemToken(crypto.randomUUID())
    setSelectedSku(sku)
  }

  const closeRedeemConfirm = () => {
    if (redeeming) return
    setSelectedSku(null)
    setRedeemError('')
    setRedeemToken(null)
  }

  const confirmRedeem = async () => {
    if (!selectedSku || redeeming) return

    const idempotencyToken = redeemToken || crypto.randomUUID()
    if (!redeemToken) setRedeemToken(idempotencyToken)

    setRedeeming(true)
    setRedeemError('')

    try {
      const res = await fetch('/api/affiliate/redeem-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountSize: selectedSku.accountSize,
          billingStyle: selectedSku.billingStyle,
          idempotencyToken,
        }),
      })

      let payload: any = {}
      try {
        payload = await res.json()
      } catch {
        payload = {}
      }

      if (res.ok && payload?.ok) {

        setRedeemSuccess({
          accountSize: payload.accountSize || selectedSku.accountSize,
          billingStyle: payload.billingStyle || selectedSku.billingStyle,
        })
        setSelectedSku(null)
        setRedeemToken(null)
        await fetchData()
        return
      }

      if (res.status >= 500) {
        if (payload?.error && payload?.payoutId) {

          setRedeemError(`${payload.error} (Ref: ${payload.payoutId})`)
        } else {
          setRedeemError('Something went wrong, support has been notified.')
        }
      } else if (res.status === 202) {

        setRedeemError(
          payload?.error ||
            'A redemption is already being processed — please wait a moment and refresh.',
        )
      } else if (res.status === 409 && payload?.inProgress) {
        setRedeemError(
          payload?.error ||
            'A redemption is already being processed — please wait a moment and refresh.',
        )
      } else if (res.status === 409) {

        setRedeemError(
          payload?.error ||
            'This redemption could not continue — please start a new redemption.',
        )
        setRedeemToken(null)
      } else {
        setRedeemError(payload?.error || 'Redemption failed. Please try again.')
      }

      await fetchData()
    } catch (err) {
      console.error('Redeem failed:', err)
      setRedeemError('Something went wrong, support has been notified.')
    } finally {
      setRedeeming(false)
    }
  }

  const availableBalance = data?.availableBalance || 0
  const creditSpendableCents = data?.creditSpendableBalanceCents || 0
  const creditEligibleSkus = data?.creditEligibleSkus || []

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30">
        <div className="spinner w-8 h-8" />
      </div>
    )
  }

  return (
    <DashboardShell isAdmin={isAdmin}>
        <div className="mb-8">
          <h1 className="text-3xl font-bold">Affiliate Dashboard</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Earn 10% commission on every referral's first purchase</p>
        </div>

        {message && (
          <div className={`mb-6 px-4 py-3 rounded-lg ${
            message.includes('success') || message.includes('updated') || message.includes('submitted')
              ? 'alert alert-success'
              : 'alert alert-error'
          }`}>
            {message}
          </div>
        )}

        {!data?.isAffiliate ? (
          <div className="max-w-2xl">
            <div className="glass-strong p-6 rounded-2xl text-center py-12">
              <div className="w-16 h-16 mx-auto mb-6 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center">
                <svg className="w-8 h-8 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
              </div>
              <h2 className="text-2xl font-bold mb-3">Become an Affiliate</h2>
              <p className="text-slate-600 dark:text-slate-300 mb-8 max-w-md mx-auto">
                Earn 10% commission on every sale you refer. Get your unique referral link and start earning today.
              </p>

              <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-xl p-6 mb-8 text-left max-w-md mx-auto">
                <h3 className="font-semibold mb-4">How It Works</h3>
                <div className="space-y-4 text-sm">
                  <div className="flex gap-3">
                    <div className="w-6 h-6 bg-primary/20 text-primary rounded-full flex items-center justify-center text-xs font-bold">1</div>
                    <div>
                      <div className="font-medium">Get your unique link</div>
                      <div className="text-slate-600 dark:text-slate-300">Share with your audience</div>
                    </div>
                  </div>
                  <div className="flex gap-3">
                    <div className="w-6 h-6 bg-primary/20 text-primary rounded-full flex items-center justify-center text-xs font-bold">2</div>
                    <div>
                      <div className="font-medium">They sign up & purchase</div>
                      <div className="text-slate-600 dark:text-slate-300">Your code is automatically tracked</div>
                    </div>
                  </div>
                  <div className="flex gap-3">
                    <div className="w-6 h-6 bg-primary/20 text-primary rounded-full flex items-center justify-center text-xs font-bold">3</div>
                    <div>
                      <div className="font-medium">Earn 10% commission</div>
                      <div className="text-slate-600 dark:text-slate-300">Based on actual payment amount</div>
                    </div>
                  </div>
                </div>
              </div>

              { }
              <div className="max-w-md mx-auto mb-6">
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-2 text-left">
                  Choose Your Affiliate Code (Optional)
                </label>
                <input
                  type="text"
                  value={customCode}
                  onChange={(e) => {
                    setCustomCode(e.target.value.toUpperCase())
                    setCodeError('')
                  }}
                  placeholder="e.g., TRADER123, MYCODE"
                  className="input w-full font-mono uppercase"
                  maxLength={20}
                />
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 text-left">
                  3-20 characters. Letters, numbers, and underscores only. Leave blank for auto-generated code.
                </p>
                {codeError && (
                  <p className="text-xs text-red-600 dark:text-red-400 mt-1 text-left">{codeError}</p>
                )}
              </div>

              <button onClick={applyForAffiliate} disabled={applying} className="btn btn-primary">
                {applying ? 'Creating...' : 'Become an Affiliate'}
              </button>

              <p className="text-xs text-slate-500 dark:text-slate-400 mt-4">
                By becoming an affiliate, you agree to our <a href="/legal/affiliate" className="text-primary hover:underline">Affiliate Agreement</a>
              </p>
            </div>
          </div>
        ) : (
          <>
            { }
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mb-8">
              <div className="glass-strong p-6 rounded-2xl">
                <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Sign-ups</div>
                <div className="text-2xl font-bold">{data.stats?.totalReferrals || 0}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">used your code</div>
              </div>
              <div className="glass-strong p-6 rounded-2xl">
                <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Sales</div>
                <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{data.stats?.activeReferrals || 0}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">purchased</div>
              </div>
              <div className="glass-strong p-6 rounded-2xl">
                <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Revenue Sold</div>
                <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">${((data.stats?.totalRevenue || 0) / 100).toFixed(2)}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">total sales</div>
              </div>
              <div className="glass-strong p-6 rounded-2xl">
                <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Your {((data.commissionRate || 0.15) * 100).toFixed(0)}% Cut</div>
                <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">${((data.stats?.totalCut || 0) / 100).toFixed(2)}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">all time</div>
              </div>
              <div className="glass-strong p-6 rounded-2xl">
                <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Pending</div>
                <div className="text-2xl font-bold text-amber-600 dark:text-amber-400">${((data.stats?.pendingEarnings || 0) / 100).toFixed(2)}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">awaiting approval</div>
              </div>
              <div className="glass-strong p-6 rounded-2xl">
                <div className="text-slate-600 dark:text-slate-300 text-sm mb-1">Paid Out</div>
                <div className="text-2xl font-bold">${((data.stats?.paidEarnings || 0) / 100).toFixed(2)}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">received</div>
              </div>
            </div>

            { }
            <div className="glass-strong p-6 rounded-2xl mb-6 border-primary/30">
              <h3 className="font-semibold mb-4">Your Referral Link</h3>
              <div className="flex gap-2 mb-4">
                <input type="text" value={data.referralLink || ''} readOnly className="input flex-1 font-mono text-base sm:text-sm" />
                <button onClick={() => copyToClipboard(data.referralLink || '')} className="btn btn-primary">
                  {copied ? 'Copied!' : 'Copy'}
                </button>
              </div>
              <div className="flex flex-wrap gap-4 text-sm">
                <div><span className="text-slate-600 dark:text-slate-300">Code: </span><span className="font-mono font-bold text-primary">{data.affiliateCode}</span></div>
                <div><span className="text-slate-600 dark:text-slate-300">Commission: </span><span className="font-bold text-emerald-600 dark:text-emerald-400">{((data.commissionRate || 0.15) * 100).toFixed(0)}%</span></div>
                <div><span className="text-slate-600 dark:text-slate-300">Conversion: </span><span className="font-bold">{(data.stats?.totalReferrals || 0) > 0 ? (((data.stats?.activeReferrals || 0) / data.stats.totalReferrals) * 100).toFixed(1) : 0}%</span></div>
              </div>
            </div>

            { }
            <div className="glass-strong p-6 rounded-2xl mb-8">
              <div className="mb-6">
                <div className="text-sm text-slate-600 dark:text-slate-300 mb-1">Available Balance</div>
                <div className="text-3xl font-bold text-emerald-600 dark:text-emerald-400 mb-2">${(availableBalance / 100).toFixed(2)}</div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Earned commissions (pending or approved) minus any pending/approved/completed payouts. $300 minimum.</p>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-700/50 pt-6">
                <h3 className="text-xl font-bold mb-3">Payouts are now automatic</h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-5 max-w-2xl">
                  We pay affiliate commissions out on the 1st of each month via ACH or wire to the banking details you have on file. No need to request — as long as your payout info is saved and you're owed at least $300, your payout goes out automatically.
                </p>
                <a href="/dashboard/payment-info" className="btn btn-primary inline-flex">
                  Add or update payout banking info
                </a>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-4">
                  Questions about a payout? Email <a href={`mailto:${BRAND.support}`} className="text-primary hover:underline">{BRAND.support}</a>
                </p>
              </div>
            </div>

            { }
            <div className="glass-strong p-6 rounded-2xl mb-8 border-primary/30">
              <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2 mb-1">
                <h3 className="text-xl font-bold">Apply your commission to an account</h3>
                <div className="text-sm text-slate-600 dark:text-slate-300">
                  Spendable balance:{' '}
                  <span className="font-bold text-emerald-600 dark:text-emerald-400">{usd(creditSpendableCents)}</span>
                </div>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-5 max-w-2xl">
                Use your earned (and aged) commission to spin up a new evaluation account with no card charge.
                This spends real owed commission — exactly like a cash payout — so it is final once confirmed.
              </p>

              {redeemSuccess && (
                <div className="alert alert-success mb-5 flex items-start justify-between gap-3">
                  <div>
                    Your {sizeLabel(redeemSuccess.accountSize)} {styleLabel(redeemSuccess.billingStyle)} eval account has been created.{' '}
                    <a href="/dashboard/accounts" className="font-semibold underline">View your accounts</a>.
                  </div>
                  <button
                    onClick={() => setRedeemSuccess(null)}
                    className="text-current opacity-70 hover:opacity-100 flex-shrink-0"
                    aria-label="Dismiss"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                  </button>
                </div>
              )}

              {creditEligibleSkus.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  No eval accounts are available to redeem right now.
                </p>
              ) : (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {creditEligibleSkus.map((sku) => {
                    const key = `${sku.accountSize}_${sku.billingStyle}`
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={!sku.affordable}
                        onClick={() => openRedeemConfirm(sku)}
                        className={`text-left rounded-xl border p-4 transition ${
                          sku.affordable
                            ? 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 hover:border-primary/60 hover:bg-primary/5 cursor-pointer'
                            : 'bg-slate-100/60 dark:bg-slate-800/20 border-slate-200/60 dark:border-slate-800 opacity-60 cursor-not-allowed'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="font-bold text-lg">{sizeLabel(sku.accountSize)}</div>
                          <div className="text-sm font-mono font-semibold text-slate-700 dark:text-slate-200">
                            {sku.promoRate && sku.fullPriceUsd && sku.fullPriceUsd > sku.priceUsd ? (
                              <>
                                <span className="line-through opacity-50 mr-1.5 text-xs">{usd(Math.round(sku.fullPriceUsd * 100))}</span>
                                {usd(sku.priceCents)}
                              </>
                            ) : (
                              usd(sku.priceCents)
                            )}
                          </div>
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {styleLabel(sku.billingStyle)} evaluation
                          {sku.promoRate && sku.fullPriceUsd && sku.fullPriceUsd > sku.priceUsd
                            ? ` · ${Math.round(sku.promoRate * 100)}% off`
                            : ''}
                        </div>
                        {sku.deferredActivationFeeUsd ? (
                          <div className="text-[11px] text-amber-600 dark:text-amber-400 mt-2">
                            + ${sku.deferredActivationFeeUsd} activation fee due later (paid by card)
                          </div>
                        ) : null}
                        {!sku.affordable && (
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-2">Not enough balance</div>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}

              <p className="text-xs text-slate-500 dark:text-slate-400 mt-4">
                Only commission that has aged and is owed to you can be applied. A signed W-9 / W-8BEN may be required before redeeming.
              </p>
            </div>

            { }
            {selectedSku && (
              <div
                className="fixed inset-0 z-50 bg-black/60 flex items-start sm:items-center justify-center p-4 overflow-y-auto"
                onClick={closeRedeemConfirm}
              >
                <div
                  className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm rounded-2xl shadow-2xl w-full max-w-md my-8 relative border border-slate-200/70 dark:border-[#DC143C]/20"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="p-6 sm:p-8">
                    <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">Confirm redemption</h2>
                    <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">
                      This will use <span className="font-semibold text-slate-900 dark:text-slate-100">{usd(selectedSku.priceCents)}</span> of your commission to create a{' '}
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{sizeLabel(selectedSku.accountSize)} {styleLabel(selectedSku.billingStyle)}</span> evaluation account. This cannot be undone.
                    </p>
                    {selectedSku.deferredActivationFeeUsd ? (
                      <p className="mt-3 text-xs text-amber-600 dark:text-amber-400">
                        Note: a ${selectedSku.deferredActivationFeeUsd} activation fee will be due later, paid by card after your evaluation passes.
                      </p>
                    ) : null}

                    {redeemError && (
                      <div className="alert alert-error mt-4 text-sm">{redeemError}</div>
                    )}

                    <div className="mt-6 flex gap-3">
                      <button
                        onClick={closeRedeemConfirm}
                        disabled={redeeming}
                        className="flex-1 py-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold min-h-[44px] hover:bg-slate-50 dark:hover:bg-slate-800/40 transition disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={confirmRedeem}
                        disabled={redeeming}
                        className="flex-1 py-3 rounded-xl bg-[#DC143C] hover:bg-[#b91030] text-white font-semibold min-h-[44px] transition disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {redeeming ? 'Processing…' : 'Confirm'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            { }
            <div className="flex gap-2 mb-6 flex-wrap">
              {(['overview', 'tracking', 'referrals', 'commissions', 'payouts',

                 ...(data.partnerProgramEnabled ? ['partner' as const] : [])] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition ${activeTab === tab ? 'bg-primary text-slate-900 dark:text-slate-100' : 'bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-[#DC143C]'} ${tab === 'partner' ? 'ring-1 ring-violet-400/40' : ''}`}
                >
                  {tab === 'overview' ? 'Marketing Tips'
                    : tab === 'tracking' ? `Tracking & Sales (${data.stats?.totalSales || 0})`
                    : tab === 'referrals' ? `Referrals (${data.stats?.totalReferrals || 0})`
                    : tab === 'commissions' ? `Commissions (${data.commissions?.length || 0})`
                    : tab === 'partner' ? `Partner (${data.partner?.subAffiliates?.length || 0})`
                    : `Payouts (${data.payoutHistory?.length || 0})`}
                </button>
              ))}
            </div>

            {activeTab === 'overview' && (
              <>
              <a
                href={BRAND.drive}
                target="_blank"
                rel="noopener noreferrer"
                className="glass-strong p-6 rounded-2xl mb-6 border border-primary/30 flex items-center gap-4 hover:border-primary/60 transition-colors group block"
              >
                <div className="w-12 h-12 bg-red-50 dark:bg-red-950/30 rounded-xl flex items-center justify-center flex-shrink-0">
                  <svg className="w-6 h-6 text-red-600 dark:text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                </div>
                <div>
                  <h3 className="font-semibold group-hover:text-red-600 dark:text-red-400 transition-colors">Promotional Materials</h3>
                  <p className="text-slate-600 dark:text-slate-300 text-sm">Access banners, promotional videos, and images to help you promote {BRAND.name}.</p>
                </div>
                <svg className="w-5 h-5 text-slate-400 dark:text-slate-500 flex-shrink-0 ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
              </a>
              <div className="grid md:grid-cols-2 gap-6">
                <div className="glass-strong p-6 rounded-2xl">
                  <h3 className="font-semibold mb-4 flex items-center gap-2"><svg className="w-5 h-5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg> Social Media</h3>
                  <p className="text-slate-600 dark:text-slate-300 text-sm mb-3">Share your experience and results. Authentic content converts best!</p>
                  <ul className="text-sm text-slate-700 dark:text-slate-200 space-y-2">
                    <li>- Post your trading journey updates</li>
                    <li>- Share evaluation progress screenshots</li>
                    <li>- Create comparison content with other firms</li>
                  </ul>
                </div>
                <div className="glass-strong p-6 rounded-2xl">
                  <h3 className="font-semibold mb-4 flex items-center gap-2"><svg className="w-5 h-5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg> YouTube / TikTok</h3>
                  <p className="text-slate-600 dark:text-slate-300 text-sm mb-3">Video content has the highest conversion rates.</p>
                  <ul className="text-sm text-slate-700 dark:text-slate-200 space-y-2">
                    <li>- Review videos perform extremely well</li>
                    <li>- Show the dashboard and trading platform</li>
                    <li>- Document your evaluation journey</li>
                  </ul>
                </div>
                <div className="glass-strong p-6 rounded-2xl">
                  <h3 className="font-semibold mb-4 flex items-center gap-2"><svg className="w-5 h-5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg> Discord / Communities</h3>
                  <p className="text-slate-600 dark:text-slate-300 text-sm mb-3">Trading communities are perfect for referrals.</p>
                  <ul className="text-sm text-slate-700 dark:text-slate-200 space-y-2">
                    <li>- Share in relevant trading servers</li>
                    <li>- Help answer questions about prop firms</li>
                    <li>- Don't spam - provide genuine value</li>
                  </ul>
                </div>
                <div className="glass-strong p-6 rounded-2xl">
                  <h3 className="font-semibold mb-4 flex items-center gap-2"><svg className="w-5 h-5 text-slate-500 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg> Email / Blog</h3>
                  <p className="text-slate-600 dark:text-slate-300 text-sm mb-3">Long-form content builds trust and converts well.</p>
                  <ul className="text-sm text-slate-700 dark:text-slate-200 space-y-2">
                    <li>- Write detailed reviews</li>
                    <li>- Compare with other prop firms</li>
                    <li>- Share your honest experience</li>
                  </ul>
                </div>
              </div>
              </>
            )}

            {activeTab === 'tracking' && (
              <div className="space-y-6">
                { }
                <div className="glass-strong p-6 rounded-2xl">
                  <h3 className="font-semibold mb-1">Your Tracking Link</h3>
                  <p className="text-slate-600 dark:text-slate-300 text-sm mb-4">
                    Share this link to track every click. Each visit through it counts toward your stats below.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      readOnly
                      value={data.trackingLink || data.referralLink || ''}
                      className="flex-1 px-4 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-sm font-mono text-slate-700 dark:text-slate-200 select-all"
                    />
                    <button
                      onClick={async () => {
                        if (data.trackingLink || data.referralLink) {
                          await navigator.clipboard.writeText(data.trackingLink || data.referralLink || '')
                          setTrackingLinkCopied(true)
                          setTimeout(() => setTrackingLinkCopied(false), 2000)
                        }
                      }}
                      className="px-4 py-2.5 bg-primary text-slate-900 dark:text-slate-100 hover:bg-primary/90 rounded-lg text-sm font-semibold transition whitespace-nowrap"
                    >
                      {trackingLinkCopied ? 'Copied!' : 'Copy Link'}
                    </button>
                  </div>
                </div>

                { }
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="glass-strong p-5 rounded-xl">
                    <div className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Clicks (30d)</div>
                    <div className="text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                      {(data.stats?.clicksRecent || 0).toLocaleString('en-US')}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      All-time: {(data.stats?.clicksTotal || 0).toLocaleString('en-US')}
                    </div>
                  </div>
                  <div className="glass-strong p-5 rounded-xl">
                    <div className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Signups</div>
                    <div className="text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                      {(data.stats?.totalReferrals || 0).toLocaleString('en-US')}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      {(data.stats?.activeReferrals || 0).toLocaleString('en-US')} purchased
                    </div>
                  </div>
                  <div className="glass-strong p-5 rounded-xl">
                    <div className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Sales</div>
                    <div className="text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                      {(data.stats?.totalSales || 0).toLocaleString('en-US')}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      ${((data.stats?.totalRevenue || 0) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })} revenue
                    </div>
                  </div>
                  <div className="glass-strong p-5 rounded-xl">
                    <div className="text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Conversion</div>
                    <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {(data.stats?.conversionRate || 0).toFixed(2)}%
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">sales / clicks</div>
                  </div>
                </div>

                { }
                <div className="glass-strong p-6 rounded-2xl">
                  <h3 className="font-semibold mb-4">Sales by Account Type</h3>
                  {(!data.salesTypeBreakdown || data.salesTypeBreakdown.length === 0) ? (
                    <p className="text-sm text-slate-500 dark:text-slate-400">No sales yet — share your link to get started.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200 dark:border-slate-700">
                            <th className="py-2 pr-4">Product</th>
                            <th className="py-2 pr-4 text-right">Sales</th>
                            <th className="py-2 pr-4 text-right">Revenue</th>
                            <th className="py-2 text-right">Your Cut</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.salesTypeBreakdown.map(row => {

                            const revenueDollars = row.revenue / 100
                            const cutDollars = (row.revenue * (data.commissionRate || 0)) / 100
                            return (
                              <tr key={row.type} className="border-b border-slate-100 dark:border-slate-800">
                                <td className="py-2.5 pr-4 font-medium text-slate-700 dark:text-slate-200">{row.label}</td>
                                <td className="py-2.5 pr-4 text-right tabular-nums">{row.count}</td>
                                <td className="py-2.5 pr-4 text-right tabular-nums">${revenueDollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                                <td className="py-2.5 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">${cutDollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'referrals' && (
              <div className="glass-strong p-6 rounded-2xl">
                <h3 className="font-semibold mb-4">Your Referrals</h3>
                {!data.referredUsers?.length ? (
                  <p className="text-slate-600 dark:text-slate-300 text-center py-8">No referrals yet. Share your link to get started!</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700">
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">User</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Signed Up</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Status</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Products</th>
                          <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Sale Total</th>
                          <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Your Cut</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.referredUsers.map((user) => (
                          <tr key={user.id} className="border-b border-slate-100 dark:border-slate-800">
                            <td className="py-3 px-4">
                              <div className="font-medium">{user.name}</div>
                              <div className="text-sm text-slate-600 dark:text-slate-300">{user.email}</div>
                            </td>
                            <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{new Date(user.signedUp).toLocaleDateString()}</td>
                            <td className="py-3 px-4">
                              <span className={`badge ${user.hasPurchased ? 'badge-success' : 'badge-warning'}`}>
                                {user.hasPurchased ? `${user.purchases} Purchase${user.purchases > 1 ? 's' : ''}` : 'Signed Up'}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-sm text-slate-600 dark:text-slate-300">
                              {user.allProducts && user.allProducts.length > 0
                                ? user.allProducts.join(', ')
                                : '—'}
                            </td>
                            <td className="py-3 px-4 font-mono text-sm text-slate-700 dark:text-slate-200 text-right">
                              {user.revenueGenerated ? `$${(user.revenueGenerated / 100).toFixed(2)}` : '—'}
                            </td>
                            <td className="py-3 px-4 font-mono text-sm font-semibold text-emerald-600 dark:text-emerald-400 text-right">
                              {user.commissionAmount ? `$${(user.commissionAmount / 100).toFixed(2)}` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'commissions' && (
              <div className="glass-strong p-6 rounded-2xl">
                <h3 className="font-semibold mb-4">Commission History</h3>
                {!data.commissions?.length ? (
                  <p className="text-slate-600 dark:text-slate-300 text-center py-8">No commissions yet</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700">
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Date</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Referral</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Product</th>
                          <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Sale Amount</th>
                          <th className="text-right py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Your {((data.commissionRate || 0.15) * 100).toFixed(0)}% Cut</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.commissions.map((c) => (
                          <tr key={c.id} className="border-b border-slate-100 dark:border-slate-800">
                            <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{new Date(c.createdAt).toLocaleDateString()}</td>
                            <td className="py-3 px-4 text-sm text-slate-700 dark:text-slate-200">{c.referredUserName || '—'}</td>
                            <td className="py-3 px-4 text-sm text-slate-600 dark:text-slate-300">{c.paymentType ? c.paymentType.replace(/_/g, ' ') : '—'}</td>
                            <td className="py-3 px-4 font-mono text-sm text-slate-700 dark:text-slate-200 text-right">
                              {c.paymentAmount ? `$${(c.paymentAmount / 100).toFixed(2)}` : '—'}
                            </td>
                            <td className="py-3 px-4 font-mono font-semibold text-emerald-600 dark:text-emerald-400 text-right">${(c.amount / 100).toFixed(2)}</td>
                            <td className="py-3 px-4">
                              <span className={`badge ${c.status === 'paid' ? 'badge-success' : c.status === 'approved' ? 'badge-info' : 'badge-warning'}`}>{c.status}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'payouts' && (
              <div className="glass-strong p-6 rounded-2xl">
                <h3 className="font-semibold mb-4">Payout History</h3>
                {!data.payoutHistory?.length ? (
                  <p className="text-slate-600 dark:text-slate-300 text-center py-8">No payouts yet. Once you're owed at least $300, your payout goes out automatically on the 1st of the month.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700">
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Date</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Amount</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Method</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Status</th>
                          <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Processed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.payoutHistory.map((p) => (
                          <tr key={p.id} className="border-b border-slate-100 dark:border-slate-800">
                            <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{new Date(p.createdAt).toLocaleDateString()}</td>
                            <td className="py-3 px-4 font-mono font-semibold text-emerald-600 dark:text-emerald-400">${(p.amount / 100).toFixed(2)}</td>
                            <td className="py-3 px-4 text-sm text-slate-600 dark:text-slate-300 uppercase">{p.payoutMethod?.replace('_', ' ') || '—'}</td>
                            <td className="py-3 px-4">
                              <span className={`badge ${
                                p.status === 'paid' ? 'badge-success'
                                : p.status === 'rejected' ? 'badge-error'
                                : p.status === 'processing' || p.status === 'approved' ? 'badge-info'
                                : 'badge-warning'
                              }`}>{p.status}</span>
                            </td>
                            <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{p.processedAt ? new Date(p.processedAt).toLocaleDateString() : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'partner' && data.partner && (
              <div className="space-y-6">
                <div className="glass-strong p-6 rounded-2xl border border-violet-400/30">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-violet-500/15 text-violet-500 border border-violet-400/40">Partner Program</span>
                  </div>
                  <h3 className="font-semibold mb-1">Recruit affiliates, earn an override</h3>
                  <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                    Share your recruitment link below. Anyone who becomes an affiliate through it is linked to you — and you earn{' '}
                    <span className="font-semibold text-violet-500">{(data.partner.overrideRate * 100).toFixed(data.partner.overrideRate * 100 % 1 === 0 ? 0 : 2)}%</span>{' '}
                    of their sales, paid out alongside your normal commission.
                  </p>
                  <label className="block text-xs font-medium uppercase tracking-wider text-slate-500 mb-1">Your recruitment link</label>
                  <div className="flex gap-2">
                    <input type="text" value={data.partner.recruitmentLink} readOnly className="input flex-1 font-mono text-base sm:text-sm" />
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(data.partner!.recruitmentLink)
                        setRecruitCopied(true)
                        setTimeout(() => setRecruitCopied(false), 2000)
                      }}
                      className="btn btn-primary"
                    >
                      {recruitCopied ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <div className="glass-strong p-4 rounded-2xl">
                    <div className="text-xs uppercase tracking-wider text-slate-500 mb-1">Recruited Affiliates</div>
                    <div className="text-2xl font-bold">{data.partner.subAffiliates.length}</div>
                  </div>
                  <div className="glass-strong p-4 rounded-2xl">
                    <div className="text-xs uppercase tracking-wider text-slate-500 mb-1">Override Owed</div>
                    <div className="text-2xl font-bold text-amber-500">${(data.partner.overrideEarningsPending / 100).toFixed(2)}</div>
                  </div>
                  <div className="glass-strong p-4 rounded-2xl">
                    <div className="text-xs uppercase tracking-wider text-slate-500 mb-1">Override Paid</div>
                    <div className="text-2xl font-bold text-emerald-500">${(data.partner.overrideEarningsPaid / 100).toFixed(2)}</div>
                  </div>
                </div>

                <div className="glass-strong p-6 rounded-2xl">
                  <h3 className="font-semibold mb-4">Your Recruited Affiliates</h3>
                  {data.partner.subAffiliates.length === 0 ? (
                    <p className="text-slate-600 dark:text-slate-300 text-center py-8">No recruits yet. Share your recruitment link to start building your team.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-700">
                            <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Affiliate</th>
                            <th className="text-left py-3 px-4 text-sm font-medium text-slate-600 dark:text-slate-300">Joined</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.partner.subAffiliates.map((s) => (
                            <tr key={s.key} className="border-b border-slate-100 dark:border-slate-800">
                              <td className="py-3 px-4 text-slate-700 dark:text-slate-200">{s.name}</td>
                              <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{new Date(s.joinedAt).toLocaleDateString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
    </DashboardShell>
  )
}
