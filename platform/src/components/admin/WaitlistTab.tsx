'use client'

import { useEffect, useState, useCallback } from 'react'

type Category = 'tradesea' | 'checkout'
const CATEGORIES: Category[] = ['tradesea', 'checkout']

interface Entry {
  email: string
  category: string
  createdAt: string
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

export default function WaitlistTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [category, setCategory] = useState<Category>('tradesea')
  const [rows, setRows] = useState<Entry[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [loadedTotal, setLoadedTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied'>('idle')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch(
        `/api/admin/notify-me?category=${encodeURIComponent(category)}&limit=500&offset=0`,
        { cache: 'no-store' },
      )
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Load failed')
      setRows(Array.isArray(j.entries) ? j.entries : [])
      setCounts(j.counts || {})
      setLoadedTotal(Number(j?.pagination?.total) || 0)
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load waitlist')
    } finally {
      setLoading(false)
    }
  }, [category, showToast])

  useEffect(() => {
    refresh()
  }, [refresh])

  async function remove(email: string) {
    if (!confirm(`Remove ${email} from the ${category} waitlist?`)) return
    try {
      const r = await fetch(`/api/admin/notify-me?email=${encodeURIComponent(email)}&category=${encodeURIComponent(category)}`, { method: 'DELETE' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Delete failed')
      setRows(prev => prev.filter(e => e.email !== email))
      setCounts(prev => ({ ...prev, [category]: Math.max(0, (prev[category] || 0) - 1) }))
      setLoadedTotal(prev => Math.max(0, prev - 1))
      showToast('success', `Removed ${email}`)
    } catch (err: any) {
      showToast('error', err?.message || 'Delete failed')
    }
  }

  async function copyAll() {
    if ((counts[category] || loadedTotal) === 0 || copyState === 'copying') return
    setCopyState('copying')
    try {
      const allRows: Entry[] = []
      let offset = 0
      while (true) {
        const response = await fetch(
          `/api/admin/notify-me?category=${encodeURIComponent(category)}&limit=500&offset=${offset}`,
          { cache: 'no-store' },
        )
        const body = await response.json()
        if (!response.ok) throw new Error(body?.error || 'Export load failed')
        const batch = Array.isArray(body.entries) ? body.entries as Entry[] : []
        allRows.push(...batch)
        if (!body?.pagination?.hasMore) break
        if (batch.length === 0) throw new Error('Waitlist export stopped before all rows loaded')
        offset += batch.length
      }

      const expectedTotal = counts[category] ?? loadedTotal
      if (allRows.length !== expectedTotal) {
        throw new Error(
          `Waitlist changed during export (${allRows.length} of ${expectedTotal} loaded). Refresh and retry.`,
        )
      }
      const text = allRows.map(row => row.email).join(', ')
      await navigator.clipboard.writeText(text)
      setCopyState('copied')
      setTimeout(() => setCopyState('idle'), 1500)
    } catch (err: any) {
      setCopyState('idle')
      showToast('error', err?.message || 'Clipboard copy failed')
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-white">Launch waitlists</h2>
          <p className="text-xs text-zinc-500 mt-0.5">
            Emails captured from public "Notify me" forms. Two sources: Tradesea Coming Soon page + checkout-down fallback.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={copyAll}
            disabled={(counts[category] || loadedTotal) === 0 || copyState === 'copying'}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
              copyState === 'copied'
                ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-300'
                : 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-200 disabled:opacity-40 disabled:cursor-not-allowed'
            }`}
          >
            {copyState === 'copied'
              ? '✓ Copied'
              : copyState === 'copying'
                ? 'Loading all…'
                : `Copy all emails (${counts[category] ?? loadedTotal})`}
          </button>
          <button
            onClick={refresh}
            disabled={loading}
            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 disabled:opacity-50"
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {CATEGORIES.map(c => (
          <button
            key={c}
            onClick={() => setCategory(c)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
              category === c
                ? 'bg-red-500/15 border-red-400/50 text-white'
                : 'bg-zinc-800/40 border-zinc-700 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {c === 'tradesea' ? 'Tradesea launch' : 'Checkout-down'}
            <span className="ml-1.5 text-zinc-500">({counts[c] ?? 0})</span>
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="text-center py-16 bg-zinc-900/40 border border-zinc-800 rounded-xl text-zinc-500 text-sm">
          {loading ? 'Loading…' : `No one on the ${category} waitlist yet.`}
        </div>
      ) : (
        <div>
          {loadedTotal > rows.length && (
            <p className="mb-2 text-xs text-zinc-500">
              Showing newest {rows.length.toLocaleString()} of {loadedTotal.toLocaleString()}.
              Copy all emails loads every page before writing to the clipboard.
            </p>
          )}
          <div className="overflow-x-auto bg-zinc-900/40 border border-zinc-800 rounded-xl">
          <table className="w-full text-sm">
            <thead className="text-xs uppercase tracking-wider text-zinc-500 bg-zinc-900/60">
              <tr>
                <th className="text-left px-3 py-2.5 font-medium">Email</th>
                <th className="text-left px-3 py-2.5 font-medium">Joined</th>
                <th className="text-right px-3 py-2.5 font-medium">—</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/80">
              {rows.map(r => (
                <tr key={`${r.email}:${r.category}`} className="hover:bg-zinc-800/30">
                  <td className="px-3 py-3 font-mono text-zinc-200">{r.email}</td>
                  <td className="px-3 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDate(r.createdAt)}</td>
                  <td className="px-3 py-3 text-right">
                    <button
                      onClick={() => remove(r.email)}
                      className="text-xs text-red-400/80 hover:text-red-300"
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}
    </div>
  )
}
