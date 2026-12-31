'use client'

import { BRAND } from '@/config/brand'

import { useState } from 'react'

interface RefundableOrder {
  id: string
  email: string
  userId: string
  amountUsd: number
  status: string
  authnetTransId: string
  authnetRefId: string | null
  refundedAmount: number
  refundedAt: string | null
  refundTransId: string | null
  refundReason: string | null
  productId: string
  paymentMethod: string
  createdAt: string
  authnetStatus: string | null
  cardLast4: string | null
  authnetAmount: number | null
  authnetLookupError: string | null

  termsAcceptedAt: string | null
  termsAcceptedIp: string | null
  termsAcceptedUserAgent: string | null
  refundPolicyVersion: string | null
  checkoutAcknowledgments: Record<string, boolean> | null
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

function formatMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  return `$${n.toFixed(2)}`
}

function representmentText(o: RefundableOrder): string {
  const acks =
    o.checkoutAcknowledgments && typeof o.checkoutAcknowledgments === 'object' && !Array.isArray(o.checkoutAcknowledgments)
      ? o.checkoutAcknowledgments
      : {}

  const box = (v: unknown): string => (v === true ? 'YES' : v === false ? 'NO — not ticked' : 'no record')
  const allTicked = acks.risk === true && acks.simulated === true && acks.noRefund === true

  const lines = [
    'CHECKOUT DISCLOSURE RECORD',
    `Order ID: ${o.id}`,
    `Authorize.Net transaction: ${o.authnetTransId}`,
    `Customer email: ${o.email}`,
    `Amount charged: ${formatMoney(o.amountUsd)}`,
    `Order placed: ${o.createdAt}`,
    '',
    `Terms accepted at: ${o.termsAcceptedAt || '(not recorded)'}`,
    `Accepted from IP: ${o.termsAcceptedIp || '(not recorded)'}`,
    `User agent: ${o.termsAcceptedUserAgent || '(not recorded)'}`,
    `Refund Policy version in force: ${o.refundPolicyVersion || '(not recorded)'}`,
    '',
    'Acknowledgments recorded at checkout, before payment was collected:',
    `  - Risk Disclosure read: ${box(acks.risk)}`,
    `  - Trading is simulated / ${BRAND.name} is the counterparty: ${box(acks.simulated)}`,
    `  - All sales final, purchase is non-refundable: ${box(acks.noRefund)}`,
    '',

    allTicked
      ? 'The order could not be submitted until each box above was ticked.'
      : 'NOTE (internal): this record does not show all boxes ticked. Do not assert to the issuer that the purchase was gated on them — verify before sending.',
    `Refund Policy: ${BRAND.siteUrl}/legal/refund-policy`,
  ]
  return lines.join('\n')
}

export default function RefundsTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [email, setEmail] = useState('')
  const [results, setResults] = useState<RefundableOrder[]>([])
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)

  const [target, setTarget] = useState<RefundableOrder | null>(null)
  const [refundMode, setRefundMode] = useState<'full' | 'partial'>('full')
  const [partialAmount, setPartialAmount] = useState('')
  const [reason, setReason] = useState('')
  const [refunding, setRefunding] = useState(false)

  async function doSearch() {
    const e = email.trim()
    if (!e || !e.includes('@')) {
      showToast('error', 'Enter a valid email address')
      return
    }
    setSearching(true)
    setSearched(false)
    try {
      const r = await fetch('/api/admin/refunds/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: e, enrich: true }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Search failed')
      setResults(Array.isArray(j.orders) ? j.orders : [])
      setSearched(true)
      if ((j.orders || []).length === 0) {
        showToast('error', 'No Authorize.net charges found for that email')
      }
    } catch (err: any) {
      showToast('error', err?.message || 'Search failed')
      setResults([])
      setSearched(true)
    } finally {
      setSearching(false)
    }
  }

  function openRefund(o: RefundableOrder) {
    setTarget(o)
    setRefundMode('full')
    const remaining = Math.max(0, o.amountUsd - o.refundedAmount)
    setPartialAmount(remaining.toFixed(2))
    setReason('')
  }

  function closeRefund() {
    if (refunding) return
    setTarget(null)
    setReason('')
    setPartialAmount('')
  }

  async function doRefund() {
    if (!target) return
    const trimmedReason = reason.trim()
    if (trimmedReason.length < 5) {
      showToast('error', 'Reason must be at least 5 characters')
      return
    }
    const remaining = Math.max(0, target.amountUsd - target.refundedAmount)
    let amount: number | null = null
    if (refundMode === 'partial') {
      const p = parseFloat(partialAmount)
      if (!Number.isFinite(p) || p <= 0) {
        showToast('error', 'Partial amount must be a positive number')
        return
      }
      if (p > remaining + 0.005) {
        showToast('error', `Partial amount cannot exceed remaining $${remaining.toFixed(2)}`)
        return
      }
      amount = p
    }
    setRefunding(true)
    try {
      const r = await fetch('/api/admin/refunds/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: target.id,
          amount,
          reason: trimmedReason,
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Refund failed')
      showToast(
        'success',
        j.fullyRefunded
          ? `Fully refunded $${target.amountUsd.toFixed(2)}. Authnet refund id ${j.authnetRefundTransId}`
          : `Refunded $${(amount ?? remaining).toFixed(2)} (partial). Cumulative: $${(j.refundedAmount || 0).toFixed(2)} of $${target.amountUsd.toFixed(2)}`,
      )
      setTarget(null)
      setReason('')

      await doSearch()
    } catch (err: any) {
      showToast('error', err?.message || 'Refund failed')
    } finally {
      setRefunding(false)
    }
  }

  const targetRemaining = target ? Math.max(0, target.amountUsd - target.refundedAmount) : 0

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white mb-1">Refunds — Authorize.net</h2>
        <p className="text-sm text-zinc-400">
          Search by customer email to find their Authorize.net charges, then refund full or partial. Refunds require the original charge to be <span className="text-zinc-300">settled</span> — unsettled charges must be voided in the Authnet dashboard.
        </p>
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Customer email</label>
        <div className="flex gap-2">
          <input
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') doSearch() }}
            placeholder="customer@example.com"
            className="flex-1 px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:ring-1 focus:ring-red-500/60 focus:border-red-500/60"
            disabled={searching}
          />
          <button
            onClick={doSearch}
            disabled={searching || !email.trim()}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-zinc-700 disabled:cursor-not-allowed text-white rounded-lg text-sm font-semibold transition-colors"
          >
            {searching ? 'Searching…' : 'Search Authnet'}
          </button>
        </div>
      </div>

      { }
      {searched && results.length === 0 && !searching && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center text-sm text-zinc-400">
          No Authorize.net charges found for <span className="text-zinc-200">{email}</span>.
        </div>
      )}

      {results.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">Created</th>
                  <th className="px-4 py-3 text-left font-semibold">Order ID</th>
                  <th className="px-4 py-3 text-left font-semibold">Authnet Trans</th>
                  <th className="px-4 py-3 text-left font-semibold">Card</th>
                  <th className="px-4 py-3 text-right font-semibold">Amount</th>
                  <th className="px-4 py-3 text-right font-semibold">Refunded</th>
                  <th className="px-4 py-3 text-left font-semibold">Status</th>
                  <th className="px-4 py-3 text-left font-semibold">Authnet</th>
                  <th className="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {results.map(o => {
                  const remaining = Math.max(0, o.amountUsd - o.refundedAmount)
                  const fully = remaining <= 0.005
                  return (
                    <tr key={o.id} className="hover:bg-zinc-800/40">
                      <td className="px-4 py-3 text-zinc-300 whitespace-nowrap">{formatDate(o.createdAt)}</td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-300">{o.id}</td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-300">{o.authnetTransId}</td>
                      <td className="px-4 py-3 text-zinc-300">{o.cardLast4 ? `•••• ${o.cardLast4}` : '—'}</td>
                      <td className="px-4 py-3 text-right text-zinc-200 font-semibold">{formatMoney(o.amountUsd)}</td>
                      <td className="px-4 py-3 text-right text-zinc-300">
                        {o.refundedAmount > 0 ? (
                          <span className={fully ? 'text-red-400' : 'text-amber-400'}>{formatMoney(o.refundedAmount)}</span>
                        ) : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300">{o.status}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-400">
                        {o.authnetLookupError
                          ? <span className="text-red-400" title={o.authnetLookupError}>lookup err</span>
                          : (o.authnetStatus || '—')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => openRefund(o)}
                          disabled={fully}
                          className="px-3 py-1.5 bg-red-600 hover:bg-red-700 disabled:bg-zinc-700 disabled:cursor-not-allowed text-white rounded-md text-xs font-semibold transition-colors"
                        >
                          {fully ? 'Refunded' : 'Refund'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      { }
      {target && (
        <div
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-6 px-4"
          onClick={closeRefund}
        >
          <div
            className="bg-zinc-900 border border-zinc-700 rounded-xl max-w-lg w-full shadow-2xl my-auto"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-zinc-700 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">Refund order</h3>
              <button
                onClick={closeRefund}
                disabled={refunding}
                aria-label="Close"
                className="text-zinc-400 hover:text-white disabled:opacity-50"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="px-6 py-5 space-y-4">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <dt className="text-zinc-400">Customer</dt>
                <dd className="text-zinc-200 font-mono text-xs">{target.email}</dd>
                <dt className="text-zinc-400">Card</dt>
                <dd className="text-zinc-200">{target.cardLast4 ? `•••• ${target.cardLast4}` : '— (will fetch from Authnet)'}</dd>
                <dt className="text-zinc-400">Original charge</dt>
                <dd className="text-zinc-200 font-semibold">{formatMoney(target.amountUsd)}</dd>
                <dt className="text-zinc-400">Already refunded</dt>
                <dd className="text-zinc-200">{formatMoney(target.refundedAmount)}</dd>
                <dt className="text-zinc-400">Remaining</dt>
                <dd className="text-emerald-400 font-semibold">{formatMoney(targetRemaining)}</dd>
                <dt className="text-zinc-400">Authnet status</dt>
                <dd className="text-zinc-200">{target.authnetStatus || 'unknown'}</dd>
              </dl>

              {

 }
              <div className="bg-zinc-950/60 border border-zinc-700 rounded-lg px-3 py-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                    Checkout disclosure
                  </span>
                  {target.termsAcceptedAt && (
                    <button
                      onClick={() => {
                        void navigator.clipboard?.writeText(representmentText(target))
                      }}
                      className="text-xs px-2 py-1 rounded bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                    >
                      Copy for representment
                    </button>
                  )}
                </div>
                {target.termsAcceptedAt ? (
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                    <dt className="text-zinc-400">Accepted at</dt>
                    <dd className="text-zinc-200">{formatDate(target.termsAcceptedAt)}</dd>
                    <dt className="text-zinc-400">IP address</dt>
                    <dd className="text-zinc-200 font-mono">{target.termsAcceptedIp || '—'}</dd>
                    <dt className="text-zinc-400">Refund Policy</dt>
                    <dd className="text-zinc-200">v{target.refundPolicyVersion || '—'}</dd>
                    <dt className="text-zinc-400">Boxes ticked</dt>
                    <dd className="text-zinc-200">
                      {target.checkoutAcknowledgments &&
                      typeof target.checkoutAcknowledgments === 'object' &&
                      !Array.isArray(target.checkoutAcknowledgments)
                        ? Object.entries(target.checkoutAcknowledgments)
                            .map(([k, v]) => `${k}${v === true ? ' ✓' : ' ✗'}`)
                            .join(', ')
                        : '—'}
                    </dd>
                    {target.termsAcceptedUserAgent && (
                      <>
                        <dt className="text-zinc-400">User agent</dt>
                        <dd className="text-zinc-300 font-mono text-[10px] break-all">
                          {target.termsAcceptedUserAgent}
                        </dd>
                      </>
                    )}
                  </dl>
                ) : (
                  <p className="text-xs text-amber-300">
                    No acknowledgment recorded for this order. Usually that means it predates the
                    checkout disclosure (shipped 2026-08-04), but it can also mean the buyer&apos;s
                    surface sent none or the evidence write failed. Do not assert an acknowledgment
                    in a representment.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Refund amount</label>
                <div className="flex gap-2 mb-2">
                  <button
                    onClick={() => setRefundMode('full')}
                    className={`flex-1 px-3 py-2 rounded-lg text-sm font-semibold transition-colors ${refundMode === 'full' ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}
                  >
                    Full remaining ({formatMoney(targetRemaining)})
                  </button>
                  <button
                    onClick={() => setRefundMode('partial')}
                    className={`flex-1 px-3 py-2 rounded-lg text-sm font-semibold transition-colors ${refundMode === 'partial' ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}
                  >
                    Partial
                  </button>
                </div>
                {refundMode === 'partial' && (
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    max={targetRemaining}
                    value={partialAmount}
                    onChange={e => setPartialAmount(e.target.value)}
                    className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-sm text-white"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Reason (audit-logged)</label>
                <textarea
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder="e.g. customer requested refund, account never used"
                  rows={3}
                  className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 resize-none"
                />
                <div className="text-xs text-zinc-500 mt-1">Minimum 5 characters. Stored in webhook_logs + on the order row.</div>
              </div>

              <div className="bg-amber-950/30 border border-amber-800/50 rounded-lg px-3 py-2 text-xs text-amber-200">
                Issuing the refund hits Authorize.net <span className="font-mono">refundTransaction</span> immediately. {refundMode === 'full' && targetRemaining >= target.amountUsd - 0.005 ? 'Full refunds also claw back affiliate commission + void giveaway entries.' : ''}
              </div>
            </div>
            <div className="px-6 py-4 border-t border-zinc-700 flex justify-end gap-2">
              <button
                onClick={closeRefund}
                disabled={refunding}
                className="px-4 py-2 text-sm text-zinc-300 hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={doRefund}
                disabled={refunding || reason.trim().length < 5 || targetRemaining <= 0}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-zinc-700 disabled:cursor-not-allowed text-white rounded-lg text-sm font-semibold transition-colors"
              >
                {refunding ? 'Refunding…' : `Refund ${refundMode === 'partial' ? formatMoney(parseFloat(partialAmount) || 0) : formatMoney(targetRemaining)}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
