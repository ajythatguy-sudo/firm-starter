'use client'

import { useEffect, useState } from 'react'

type VendorStatus = 'paid_this_cycle' | 'paid_and_pending' | 'pending_this_cycle' | 'not_yet_billed' | 'new' | 'stopped'

interface BillVendor {
  vendorKey: string
  vendor: string
  category: string
  monthsSeen: number
  avgMonthlyUsd: number
  lastChargeAt: string | null
  lastChargeUsd: number | null
  mtdUsd: number
  prevMonthUsd: number
  pendingUsd: number
  status: VendorStatus

  pending: boolean
}

interface OneOff {
  date: string
  vendor: string
  amountUsd: number
  memo: string | null
}

interface BillsResponse {
  ok: boolean
  source?: 'live' | 'mirror'
  verifiedAt?: string | null
  mirrorSyncedAt?: string | null
  latestTransactionAt?: string | null
  unbucketedSentCount?: number
  error?: string
  monthlyRunRateUsd: number
  vendors: BillVendor[]
  oneOffsThisCycle: OneOff[]
  wireFeesMtdUsd: number | null
  anthropicUsage30dUsd: number | null
}

const STATUS_CHIP: Record<VendorStatus, { label: string; cls: string }> = {
  paid_this_cycle: { label: 'Paid', cls: 'bg-emerald-600/30 text-emerald-300' },
  paid_and_pending: { label: 'Paid + pending', cls: 'bg-amber-600/30 text-amber-300' },
  pending_this_cycle: { label: 'Pending — excluded', cls: 'bg-amber-600/30 text-amber-300' },
  not_yet_billed: { label: 'Due — not yet billed', cls: 'bg-amber-600/30 text-amber-300' },
  new: { label: 'New', cls: 'bg-blue-600/30 text-blue-300' },
  stopped: { label: 'Stopped', cls: 'bg-zinc-700/40 text-zinc-400' },
}

function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function BillsPanel() {
  const [data, setData] = useState<BillsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/admin/bills', { cache: 'no-store' })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { if (!cancelled) setData(d) })
      .catch(err => { if (!cancelled) setError(err.message || 'Failed to load') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  if (loading && !data) {
    return <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-6 h-40 animate-pulse" />
  }
  if (error || !data) {
    return (
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/30">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Bills &amp; Subscriptions</span>
        </div>
        <div className="px-5 py-2 text-[11px] text-red-400 bg-red-500/5 border-b border-zinc-700/50">
          Bills lookup failed{error ? `: ${error}` : ''} — no vendor spend shown. Refresh; if it persists check /api/admin/bills.
        </div>
      </div>
    )
  }

  const vendors = data.vendors ?? []
  const oneOffs = data.oneOffsThisCycle ?? []

  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-4 border-b border-zinc-700/50">
        <div>
          <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Bills &amp; Subscriptions</h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            Recurring vendors from {data.source === 'live' ? 'a live Mercury read' : 'the Mercury ledger mirror'} — ad spend + transfers live on the cycle header
          </p>
        </div>
        <div className="text-right">
          {data.ok && Number.isFinite(data.monthlyRunRateUsd) && (
            <div className="text-sm font-semibold text-white tabular-nums whitespace-nowrap" title="Sum of typical monthly spend across active recurring vendors.">
              Run rate ~{formatUsd(data.monthlyRunRateUsd)}/mo
            </div>
          )}
          {data.source === 'live' && data.verifiedAt && (
            <div className="text-[10px] text-emerald-400">
              Mercury verified {new Date(data.verifiedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </div>
          )}
        </div>
      </div>

      {!data.ok && (
        <div className="px-5 py-2 text-[11px] text-red-400 bg-red-500/5 border-b border-zinc-700/50">
          {data.error || 'Bills query degraded — any values below are partial, not a clean $0.'}
        </div>
      )}

      {data.source !== 'live' && (
        <div className="px-5 py-2 text-[11px] text-amber-400 bg-amber-500/5 border-b border-zinc-700/50">
          Live Mercury verification is unavailable. Bill totals use the mirror
          {data.mirrorSyncedAt ? ` synced ${new Date(data.mirrorSyncedAt).toLocaleString('en-US')}` : ''}
          {data.latestTransactionAt ? `; latest posted bill ${new Date(data.latestTransactionAt).toLocaleString('en-US')}` : ''}.
        </div>
      )}

      {(data.unbucketedSentCount ?? 0) > 0 && (
        <div className="px-5 py-2 text-[11px] text-red-400 bg-red-500/5 border-b border-zinc-700/50">
          {data.unbucketedSentCount} posted debit{data.unbucketedSentCount === 1 ? '' : 's'} lacked a Mercury postedAt timestamp and were withheld from month totals.
        </div>
      )}

      {!data.ok && vendors.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-zinc-400">Current bill totals are unavailable; stale values are not shown.</div>
      ) : vendors.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-zinc-400">No recurring vendors detected yet.</div>
      ) : (
        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-900/50 sticky top-0">
              <tr>
                <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Vendor</th>
                <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Category</th>
                <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Status</th>
                <th className="text-right py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">This month</th>
                <th className="text-right py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Typical /mo</th>
                <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Last charge</th>
              </tr>
            </thead>
            <tbody>
              {vendors.map((v) => {

                const chip = STATUS_CHIP[v.status] ?? { label: v.status, cls: 'bg-zinc-700/40 text-zinc-400' }
                return (
                  <tr
                    key={v.vendorKey ?? v.vendor}
                    className={`border-t border-zinc-700/30 hover:bg-zinc-900/30 ${v.status === 'not_yet_billed' ? 'bg-amber-500/5' : ''}`}
                  >
                    <td className="py-2.5 px-4 text-zinc-200 font-medium">
                      {v.vendor}
                      {v.pending && (
                        <span
                          className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 ml-1.5 align-middle"
                          title="pending charge not yet posted"
                        />
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-zinc-400 capitalize">{v.category}</td>
                    <td className="py-2.5 px-4">
                      <span className={`px-2 py-0.5 rounded text-xs font-medium whitespace-nowrap ${chip.cls}`}>{chip.label}</span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-xs text-zinc-200 tabular-nums">
                      {formatUsd(v.mtdUsd)}
                    </td>
                    <td
                      className="py-2.5 px-4 text-right font-mono text-xs text-zinc-400 tabular-nums"
                      title={`Average over ${v.monthsSeen} month${v.monthsSeen === 1 ? '' : 's'} seen · prev month ${formatUsd(v.prevMonthUsd)}`}
                    >
                      {formatUsd(v.avgMonthlyUsd)}
                    </td>
                    <td className="py-2.5 px-4 text-zinc-400 text-xs whitespace-nowrap">
                      {v.lastChargeAt
                        ? <>{formatDate(v.lastChargeAt)}{v.lastChargeUsd != null ? ` · ${formatUsd(v.lastChargeUsd)}` : ''}</>
                        : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {oneOffs.length > 0 && (
        <div className="px-5 py-3 border-t border-zinc-700/50">
          <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-1.5">One-offs this cycle</div>
          <div className="space-y-1">
            {oneOffs.map((o, i) => (
              <div key={`${o.date}-${o.vendor}-${i}`} className="flex items-center justify-between gap-3 text-[12px]">
                <span className="text-zinc-400 truncate">
                  {formatDate(o.date)} · <span className="text-zinc-300">{o.vendor}</span>
                  {o.memo ? <span className="text-zinc-500"> — {o.memo}</span> : null}
                </span>
                <span className="text-zinc-200 font-mono text-xs tabular-nums whitespace-nowrap">{formatUsd(o.amountUsd)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {(data.wireFeesMtdUsd != null || data.anthropicUsage30dUsd != null) && (
        <div className="px-5 py-2.5 border-t border-zinc-700/50 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-zinc-400">
          {data.wireFeesMtdUsd != null && (
            <span title="Mercury wire + FX fee debits month-to-date.">
              Wire/FX fees MTD <span className="text-zinc-200 font-medium tabular-nums">{formatUsd(data.wireFeesMtdUsd)}</span>
            </span>
          )}
          {data.anthropicUsage30dUsd != null && (
            <span title="From the internal AI cost ledger, not the bank — Anthropic invoices later.">
              Anthropic API usage (30d, cost ledger) <span className="text-zinc-200 font-medium tabular-nums">{formatUsd(data.anthropicUsage30dUsd)}</span> — accrual, billed later
            </span>
          )}
        </div>
      )}
    </div>
  )
}
