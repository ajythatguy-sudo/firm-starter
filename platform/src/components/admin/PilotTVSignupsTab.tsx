'use client'

import { useEffect, useState, useCallback } from 'react'

type SignupStatus = 'new' | 'contacted' | 'scheduled' | 'done' | 'skipped'

interface Signup {
  id: number
  discordUsername: string
  displayName: string | null
  email: string | null
  payoutAmount: number | null
  languages: 'english' | 'spanish' | 'both' | string
  notes: string | null
  status: SignupStatus | string
  createdAt: string
}

const STATUSES: SignupStatus[] = ['new', 'contacted', 'scheduled', 'done', 'skipped']

const STATUS_STYLES: Record<string, string> = {
  new: 'bg-red-500/15 text-red-300 border-red-500/40',
  contacted: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  scheduled: 'bg-blue-500/15 text-blue-300 border-blue-500/40',
  done: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  skipped: 'bg-zinc-700/40 text-zinc-400 border-zinc-600/50',
}

const LANG_LABEL: Record<string, string> = {
  english: 'English',
  spanish: 'Spanish',
  both: 'Both',
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso)
    return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

export default function PilotTVSignupsTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [rows, setRows] = useState<Signup[]>([])
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState<'all' | SignupStatus>('all')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/admin/pilottv-signups', { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Load failed')
      setRows(Array.isArray(j.signups) ? j.signups : [])
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load signups')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    refresh()
  }, [refresh])

  async function setStatus(id: number, status: SignupStatus) {
    try {
      const r = await fetch('/api/admin/pilottv-signups', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Update failed')
      setRows(prev => prev.map(row => (row.id === id ? { ...row, status } : row)))
    } catch (err: any) {
      showToast('error', err?.message || 'Update failed')
    }
  }

  async function remove(id: number) {
    if (!confirm('Delete this signup? This cannot be undone.')) return
    try {
      const r = await fetch(`/api/admin/pilottv-signups?id=${id}`, { method: 'DELETE' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Delete failed')
      setRows(prev => prev.filter(row => row.id !== id))
      showToast('success', 'Deleted')
    } catch (err: any) {
      showToast('error', err?.message || 'Delete failed')
    }
  }

  const filtered = filter === 'all' ? rows : rows.filter(r => r.status === filter)
  const counts: Record<string, number> = { all: rows.length }
  for (const s of STATUSES) counts[s] = rows.filter(r => r.status === s).length

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-white">PilotTV signups</h2>
          <p className="text-xs text-zinc-500 mt-0.5">
            Funded traders who opted in from the payout-approved email.{' '}
            <a
              href="/pilottv-signup"
              target="_blank"
              rel="noreferrer"
              className="text-red-400 hover:text-red-300 underline underline-offset-2"
            >
              Open the public form ↗
            </a>
          </p>
        </div>
        <button
          onClick={refresh}
          disabled={loading}
          className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {(['all', ...STATUSES] as const).map(s => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
              filter === s
                ? 'bg-red-500/15 border-red-400/50 text-white'
                : 'bg-zinc-800/40 border-zinc-700 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {s} <span className="ml-1 text-zinc-500">({counts[s] ?? 0})</span>
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="text-center py-16 bg-zinc-900/40 border border-zinc-800 rounded-xl text-zinc-500 text-sm">
          {loading ? 'Loading…' : 'No signups yet.'}
        </div>
      ) : (
        <div className="overflow-x-auto bg-zinc-900/40 border border-zinc-800 rounded-xl">
          <table className="w-full text-sm">
            <thead className="text-xs uppercase tracking-wider text-zinc-500 bg-zinc-900/60">
              <tr>
                <th className="text-left px-3 py-2.5 font-medium">Submitted</th>
                <th className="text-left px-3 py-2.5 font-medium">Discord</th>
                <th className="text-left px-3 py-2.5 font-medium">Name</th>
                <th className="text-left px-3 py-2.5 font-medium">Email</th>
                <th className="text-right px-3 py-2.5 font-medium">Payout</th>
                <th className="text-left px-3 py-2.5 font-medium">Language</th>
                <th className="text-left px-3 py-2.5 font-medium">Notes</th>
                <th className="text-left px-3 py-2.5 font-medium">Status</th>
                <th className="text-right px-3 py-2.5 font-medium">—</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/80">
              {filtered.map(r => (
                <tr key={r.id} className="hover:bg-zinc-800/30">
                  <td className="px-3 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDate(r.createdAt)}</td>
                  <td className="px-3 py-3 font-mono text-zinc-200">{r.discordUsername}</td>
                  <td className="px-3 py-3 text-zinc-300">{r.displayName || '—'}</td>
                  <td className="px-3 py-3 text-zinc-400">{r.email || '—'}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-zinc-300">
                    {r.payoutAmount === null || r.payoutAmount === undefined
                      ? '—'
                      : `$${Number(r.payoutAmount).toLocaleString()}`}
                  </td>
                  <td className="px-3 py-3 text-zinc-300">{LANG_LABEL[r.languages] || r.languages}</td>
                  <td className="px-3 py-3 text-xs text-zinc-400 max-w-[260px]">
                    {r.notes ? <div className="line-clamp-3 whitespace-pre-wrap">{r.notes}</div> : '—'}
                  </td>
                  <td className="px-3 py-3">
                    <select
                      value={r.status}
                      onChange={e => setStatus(r.id, e.target.value as SignupStatus)}
                      className={`px-2 py-1 rounded-md text-xs font-semibold border focus:outline-none ${
                        STATUS_STYLES[r.status] || STATUS_STYLES.new
                      }`}
                    >
                      {STATUSES.map(s => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-3 text-right">
                    <button
                      onClick={() => remove(r.id)}
                      className="text-xs text-red-400/80 hover:text-red-300"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
