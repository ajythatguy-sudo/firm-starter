'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

interface AffRequest {
  id: number
  user_id: string
  request_type: 'giveaway' | 'personal' | string
  account_size: number
  account_style: string
  quantity?: number
  granted_count?: number
  granted_account_ids?: string | null
  status: string
  note: string | null
  granted_account_id: string | null
  created_at: string
  decided_at: string | null
  email: string
  name: string | null
  affiliate_code: string | null
  stat_signups?: number
  stat_revenue_cents?: number
  stat_comm_pending_cents?: number
  stat_comm_paid_cents?: number
  stat_prior_grants?: number
}

const PAGE_SIZE = 25
const usd = (cents: number) => `$${(Math.round(Number(cents) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function fmtDate(iso: string | null): string {
  if (!iso) return '-'
  try {
    return new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

const STATUS_CLASS: Record<string, string> = {
  pending: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  partial: 'bg-orange-500/10 text-orange-300 border-orange-500/30',
  processing: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  granted: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  denied: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/30',
  cancelled: 'bg-zinc-500/10 text-zinc-500 border-zinc-600/30',
}

const FILTERS = ['queue', 'granted', 'denied', 'all'] as const
type Filter = typeof FILTERS[number]

export default function AffiliateRequestsTab({
  showToast,
  canAct = true,
  canActCodes = true,
}: {
  showToast?: (type: 'success' | 'error', text: string) => void

  canAct?: boolean

  canActCodes?: boolean
}) {
  const [requests, setRequests] = useState<AffRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [actingId, setActingId] = useState<number | null>(null)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('queue')
  const [page, setPage] = useState(0)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/affiliate-requests', { cache: 'no-store' })
      const data = await res.json()
      if (res.ok) setRequests(data.requests || [])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const act = async (id: number, action: 'approve' | 'deny') => {
    if (actingId != null) return
    if (action === 'deny') {
      const note = window.prompt('Reason for denying (shown internally):') || undefined
      if (note === undefined && !window.confirm('Deny with no reason?')) return
      setActingId(id)
      await doAction(id, action, note)
      return
    }
    if (!window.confirm('Approve and GRANT now? Multi-account requests provision one by one and can take a minute or two. The affiliate gets each account + welcome email as it lands.')) return
    setActingId(id)
    await doAction(id, action)
  }

  const doAction = async (id: number, action: 'approve' | 'deny', note?: string) => {
    try {
      const res = await fetch('/api/admin/affiliate-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: id, action, note }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Action failed')
      showToast?.('success', action === 'approve' ? `Granted - account ${data.accountId}` : 'Request denied')
      await load()
    } catch (err: any) {
      showToast?.('error', err?.message || 'Action failed')
    } finally {
      setActingId(null)
    }
  }

  const filtered = useMemo(() => {
    let r = requests
    if (filter === 'queue') r = r.filter(x => x.status === 'pending' || x.status === 'partial')
    else if (filter === 'granted') r = r.filter(x => x.status === 'granted' || x.status === 'partial')
    else if (filter === 'denied') r = r.filter(x => x.status === 'denied' || x.status === 'cancelled')
    const needle = q.trim().toLowerCase()
    if (needle) r = r.filter(x => `${x.name || ''} ${x.email} ${x.affiliate_code || ''} ${x.request_type}`.toLowerCase().includes(needle))
    return r
  }, [requests, filter, q])

  useEffect(() => { setPage(0) }, [q, filter])

  if (loading) {
    return <div className="py-16 text-center text-sm text-zinc-500">Loading affiliate requests...</div>
  }

  const queueCount = requests.filter(r => r.status === 'pending' || r.status === 'partial').length
  const pageRows = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))

  const Row = ({ r }: { r: AffRequest }) => {
    const actionable = (r.status === 'pending' || r.status === 'partial') && (r.request_type === 'code_change' ? canActCodes : canAct)
    return (
      <div className="bg-zinc-800/40 border border-zinc-700/60 rounded-xl px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[180px]">
            <div className="text-sm font-medium text-white">{r.name || r.email}</div>
            <div className="text-xs text-zinc-500">{r.email}{r.affiliate_code ? ` · ${r.affiliate_code}` : ''}</div>
          </div>
          <div className="text-sm text-zinc-200 font-mono">
            {r.request_type === 'code_change'
              ? `Code change: ${String(r.note || '').replace(/^code_request:/, '') || '?'}`
              : `${Number(r.quantity ?? 1) > 1 ? `${r.quantity} x ` : ''}${(r.account_size / 1000).toFixed(0)}K ${r.account_style === 'street' ? 'Electric' : 'Gas'} eval`}
          </div>
          <span className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${r.request_type === 'giveaway' ? 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30' : r.request_type === 'code_change' ? 'bg-sky-500/10 text-sky-300 border-sky-500/30' : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30'}`}>
            {r.request_type === 'code_change' ? 'code' : r.request_type}
          </span>
          <span className={`px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${STATUS_CLASS[r.status] || STATUS_CLASS.denied}`}>
            {r.status}
          </span>
          <div className="text-xs text-zinc-500">{fmtDate(r.created_at)}</div>
          {(r.granted_account_ids || r.granted_account_id) && (
            <div className="text-xs font-mono text-emerald-400 max-w-[280px] truncate" title={r.granted_account_ids || r.granted_account_id || ''}>
              {r.granted_account_ids || r.granted_account_id}
            </div>
          )}
          {r.note && r.request_type !== 'code_change' && <div className="text-xs text-zinc-500 italic max-w-[260px] truncate" title={r.note}>{r.note}</div>}
          {actionable && (
            <div className="ml-auto flex gap-2">
              <button
                onClick={() => act(r.id, 'approve')}
                disabled={actingId != null}
                className="px-3 py-1.5 rounded-md text-xs font-semibold bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-600/30 disabled:opacity-50"
              >
                {actingId === r.id ? 'Working...' : r.status === 'partial' ? 'Grant remainder' : 'Approve + grant'}
              </button>
              <button
                onClick={() => act(r.id, 'deny')}
                disabled={actingId != null}
                className="px-3 py-1.5 rounded-md text-xs font-semibold bg-red-600/15 text-red-300 border border-red-500/40 hover:bg-red-600/25 disabled:opacity-50"
              >
                Deny
              </button>
            </div>
          )}
        </div>
        {
 }
        {r.request_type !== 'code_change' && (
          <div className="flex flex-wrap gap-x-5 gap-y-1 mt-2 pt-2 border-t border-zinc-700/40 text-[11px] text-zinc-400 tabular-nums">
            <span><span className="text-zinc-600">Signups</span> <span className="text-zinc-200 font-semibold">{r.stat_signups ?? 0}</span></span>
            <span><span className="text-zinc-600">Referred revenue</span> <span className="text-zinc-200 font-semibold">{usd(r.stat_revenue_cents ?? 0)}</span></span>
            <span><span className="text-zinc-600">Comm. pending</span> <span className="text-zinc-200 font-semibold">{usd(r.stat_comm_pending_cents ?? 0)}</span></span>
            <span><span className="text-zinc-600">Comm. paid</span> <span className="text-zinc-200 font-semibold">{usd(r.stat_comm_paid_cents ?? 0)}</span></span>
            <span><span className="text-zinc-600">Accounts already granted</span> <span className={`font-semibold ${(r.stat_prior_grants ?? 0) >= 5 ? 'text-amber-300' : 'text-zinc-200'}`}>{r.stat_prior_grants ?? 0}</span></span>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-white">Affiliate account requests</h2>
        <p className="text-xs text-zinc-500 mt-0.5">
          Giveaway + personal eval requests (1-5 accounts each, one request per type per 15 days) and
          affiliate code-change requests. Approve grants instantly on the zero-charge rail; code
          approvals rename the code and remap existing referrals.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-zinc-700/60 bg-black/30 p-1 gap-1">
          {FILTERS.map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors ${filter === f ? 'bg-[#DC143C] text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              {f === 'queue' ? `Queue (${queueCount})` : f}
            </button>
          ))}
        </div>
        <input
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="Search name, email, code…"
          className="w-full sm:w-64 rounded-xl bg-black/30 border border-zinc-700/60 px-3.5 py-2 text-sm text-white placeholder-zinc-600 outline-none focus:border-[#DC143C]/60"
        />
      </div>

      {pageRows.length === 0 ? (
        <div className="text-sm text-zinc-500 bg-zinc-800/30 border border-zinc-700/50 rounded-xl px-4 py-6 text-center">
          No requests match.
        </div>
      ) : (
        <div className="space-y-2">{pageRows.map((r) => <Row key={r.id} r={r} />)}</div>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between text-xs text-zinc-500">
          <span className="tabular-nums">{filtered.length} requests · page {page + 1} / {pages}</span>
          <div className="flex gap-1.5">
            <button disabled={page === 0} onClick={() => setPage(page - 1)} className="rounded-lg border border-zinc-700/60 px-3 py-1.5 hover:text-white disabled:opacity-30">Prev</button>
            <button disabled={page >= pages - 1} onClick={() => setPage(page + 1)} className="rounded-lg border border-zinc-700/60 px-3 py-1.5 hover:text-white disabled:opacity-30">Next</button>
          </div>
        </div>
      )}
    </div>
  )
}
