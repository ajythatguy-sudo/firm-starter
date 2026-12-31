'use client'

import { useCallback, useEffect, useState } from 'react'

type Category = 'ads' | 'volumetrica' | 'tradesea' | 'payouts' | 'other' | null

interface MercuryRow {
  id: string
  amount: number
  kind: string | null
  status: string | null
  counterpartyName: string | null
  mercuryCategory: string | null
  pilotCategory: Category
  note: string | null
  externalMemo: string | null
  postedAt: string | null
  txCreatedAt: string | null
  syncedAt: string | null
}

const CATEGORY_TABS: { key: string; label: string }[] = [
  { key: '', label: 'All' },
  { key: 'unreviewed', label: 'Unreviewed' },
  { key: 'ads', label: 'Ads' },
  { key: 'volumetrica', label: 'Volumetrica' },
  { key: 'tradesea', label: 'Tradesea' },
  { key: 'payouts', label: 'Payouts' },
  { key: 'other', label: 'Other' },
]

function fmtAmount(n: number): string {
  const sign = n < 0 ? '−' : '+'
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' })
}

export function MercuryPanel() {
  const [rows, setRows] = useState<MercuryRow[]>([])
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [total, setTotal] = useState(0)
  const [categoryFilter, setCategoryFilter] = useState<string>('')
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [updatingId, setUpdatingId] = useState<string | null>(null)

  const [backfillSince, setBackfillSince] = useState('')
  const [backfillRunning, setBackfillRunning] = useState(false)
  const [backfillResult, setBackfillResult] = useState<string | null>(null)

  const fetchRows = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ page: String(page), limit: '50' })
      if (categoryFilter) params.set('category', categoryFilter)
      if (search) params.set('search', search)
      const res = await fetch(`/api/admin/mercury/transactions?${params.toString()}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setRows(data.rows || [])
      setTotal(Number(data.total) || 0)
      setTotalPages(Number(data.totalPages) || 1)
    } catch (err: any) {
      setError(err.message || 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [page, categoryFilter, search])

  useEffect(() => { fetchRows() }, [fetchRows])

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setPage(1)
    setSearch(searchInput.trim())
  }

  const setCategory = async (id: string, category: Category) => {
    setUpdatingId(id)
    try {
      const res = await fetch(`/api/admin/mercury/transactions/${encodeURIComponent(id)}/category`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setRows(prev => prev.map(r => r.id === id ? { ...r, pilotCategory: category } : r))
    } catch (err: any) {
      alert(`Update failed: ${err.message}`)
    } finally {
      setUpdatingId(null)
    }
  }

  const runBackfill = async (dryRun: boolean) => {
    setBackfillRunning(true)
    setBackfillResult(null)
    try {
      const body: any = { dryRun }
      if (backfillSince) body.sinceDate = backfillSince
      const res = await fetch('/api/admin/mercury/backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      const cats = data.categories || {}
      const breakdown = Object.entries(cats).map(([k, v]) => `${k}: ${v}`).join(', ')
      setBackfillResult(`${dryRun ? 'Dry-run' : 'Backfill'} since ${data.sinceDate?.slice(0, 10)} — ${data.total} txs (${breakdown})`)
      if (!dryRun) {
        setPage(1)
        fetchRows()
      }
    } catch (err: any) {
      setBackfillResult(`Error: ${err.message}`)
    } finally {
      setBackfillRunning(false)
    }
  }

  return (
    <div className="space-y-6">
      { }
      <div className="bg-slate-800/30 border border-slate-700/50 rounded-xl p-5">
        <div className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-3">Mercury Sync &amp; Backfill</div>
        <p className="text-xs text-slate-500 mb-4 leading-relaxed">
          Hourly cron keeps the local table in sync with Mercury (last 24h overlap window).
          Use the backfill below for a one-time historical pull when you first deploy, or
          to fill gaps. Dry-run is always safe — it counts but does not write.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 items-end">
          <div className="flex-1">
            <label className="block text-[11px] font-medium text-slate-400 mb-1">Since (YYYY-MM-DD, optional)</label>
            <input
              type="date"
              value={backfillSince}
              onChange={(e) => setBackfillSince(e.target.value)}
              className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
            />
            <p className="text-[10px] text-slate-600 mt-1">Default: 180 days ago.</p>
          </div>
          <button
            type="button"
            disabled={backfillRunning}
            onClick={() => runBackfill(true)}
            className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-40"
          >
            {backfillRunning ? 'Running...' : 'Dry-run'}
          </button>
          <button
            type="button"
            disabled={backfillRunning}
            onClick={() => {
              if (confirm('Run backfill and write to database? Dry-run first if unsure.')) runBackfill(false)
            }}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-40"
          >
            {backfillRunning ? 'Running...' : 'Backfill (writes)'}
          </button>
        </div>
        {backfillResult && (
          <div className="mt-3 text-[11px] text-slate-300 bg-slate-900/50 rounded-lg p-3 font-mono">
            {backfillResult}
          </div>
        )}
      </div>

      { }
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {CATEGORY_TABS.map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => { setCategoryFilter(t.key); setPage(1) }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                categoryFilter === t.key ? 'bg-red-600 text-white' : 'bg-slate-800 text-slate-400 hover:text-white border border-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <form onSubmit={onSearch} className="flex gap-2">
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search counterparty..."
            className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded-md text-xs text-white focus:outline-none focus:border-red-500 w-56"
          />
          <button type="submit" className="px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-white text-xs rounded-md">
            Search
          </button>
        </form>
      </div>

      { }
      <div className="bg-slate-800/30 border border-slate-700/50 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-700/50 flex items-center justify-between">
          <span className="text-xs text-slate-400">
            {loading ? 'Loading...' : `${total.toLocaleString('en-US')} transactions`}
          </span>
          <span className="text-xs text-slate-500">Page {page} of {totalPages}</span>
        </div>
        {error ? (
          <div className="p-5 text-sm text-red-400">Failed to load: {error}</div>
        ) : rows.length === 0 && !loading ? (
          <div className="p-5 text-sm text-slate-500">No transactions match the current filters.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-[10px] uppercase tracking-wider text-slate-500 bg-slate-900/40">
                <tr>
                  <th className="text-left px-4 py-2.5">Date</th>
                  <th className="text-left px-4 py-2.5">Counterparty</th>
                  <th className="text-right px-4 py-2.5">Amount</th>
                  <th className="text-left px-4 py-2.5">Mercury Category</th>
                  <th className="text-left px-4 py-2.5">Our Category</th>
                  <th className="text-left px-4 py-2.5">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {rows.map(row => {
                  const isDebit = row.amount < 0
                  return (
                    <tr key={row.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 text-slate-400 whitespace-nowrap">
                        {fmtDate(row.postedAt || row.txCreatedAt)}
                      </td>
                      <td className="px-4 py-2.5 text-slate-200 max-w-[260px] truncate" title={row.counterpartyName || ''}>
                        {row.counterpartyName || <span className="text-slate-600">—</span>}
                      </td>
                      <td className={`px-4 py-2.5 text-right font-mono tabular-nums ${isDebit ? 'text-red-400' : 'text-emerald-400'}`}>
                        {fmtAmount(row.amount)}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">{row.mercuryCategory || '—'}</td>
                      <td className="px-4 py-2.5">
                        <select
                          value={row.pilotCategory || ''}
                          disabled={updatingId === row.id}
                          onChange={(e) => {
                            const v = e.target.value
                            const cat: Category = (v === '' ? null : (v as Category))
                            setCategory(row.id, cat)
                          }}
                          className="bg-slate-800 border border-slate-700 rounded text-xs text-white px-2 py-1 focus:outline-none focus:ring-1 focus:ring-red-500/50 disabled:opacity-40"
                        >
                          <option value="">— unreviewed —</option>
                          <option value="ads">Ads</option>
                          <option value="volumetrica">Volumetrica</option>
                          <option value="tradesea">Tradesea</option>
                          <option value="payouts">Payouts</option>
                          <option value="other">Other</option>
                        </select>
                      </td>
                      <td className="px-4 py-2.5 text-slate-500 max-w-[260px] truncate" title={row.note || row.externalMemo || ''}>
                        {row.note || row.externalMemo || <span className="text-slate-700">—</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        { }
        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-slate-700/50 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-md disabled:opacity-40"
            >
              Prev
            </button>
            <button
              type="button"
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || loading}
              className="px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-md disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
