'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import Link from 'next/link'

const REFRESH_MS = 20_000

type FileLocation = 'coperations' | 'archive' | 'errors' | 'unprocessed' | 'gone' | 'unknown'

interface LiveDispatch {
  id: string
  status: string
  createdAt: string
  submittedAt: string | null
  submittedFilename: string | null
  completedAt: string | null
  failedAt: string | null
  lastError: string | null
  attempts: number
  user: { id: string | null; email: string | null; name: string | null }
  externalUserId: string | null
  externalAccountId: string | null
  hasPassword: boolean
  accountSize: number | null
  accountType: string | null
  billingStyle: string | null
  fileLocation: FileLocation
  archivedAs: string | null
  errFilename: string | null
  errSummary: string | null
}

interface LiveState {
  summary: {
    total: number
    byStatus: Record<string, number>
    byLocation: Record<string, number>
    coperations: number
    archive: number
    errors: number
    unprocessed: number
    sftpMs: number
    sftpReady: boolean
    sftpError: string | null
    folders: Record<string, string>
  }
  dispatches: LiveDispatch[]
  fetchedAt: string
}

export default function TradeseaLiveDashboard() {
  const [state, setState] = useState<LiveState | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [paused, setPaused] = useState(false)
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/admin/tradesea/live-state?limit=100', { cache: 'no-store' })
      if (r.status === 401 || r.status === 403) {
        const j = await r.json().catch(() => ({}))
        setAuthError(j?.error || 'Not authorized')
        return
      }
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Fetch failed')
      setState(j)
      setError(null)
      setAuthError(null)
    } catch (err: any) {
      setError(err?.message || 'Failed to refresh')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    if (paused) {
      if (timerRef.current) clearInterval(timerRef.current)
      timerRef.current = null
      return
    }
    timerRef.current = setInterval(refresh, REFRESH_MS)
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [paused, refresh])

  async function markStatus(batchId: string, status: 'completed' | 'failed') {
    const verb = status === 'completed' ? 'COMPLETED' : 'FAILED'
    const reason = window.prompt(
      `Mark batch ${batchId.slice(0, 14)}… as ${verb}\n\n` +
      (status === 'completed'
        ? 'Describe the R|Manager/SFTP evidence proving every row applied.'
        : 'Describe the evidence proving the action was rejected or never applied.'),
      '',
    )
    if (reason === null) return
    setPendingAction(batchId)
    try {
      const r = await fetch('/api/admin/tradesea/mark-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, status, reason }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Mark failed')
      await refresh()
    } catch (err: any) {
      alert('Failed: ' + (err?.message || err))
    } finally {
      setPendingAction(null)
    }
  }

  if (authError) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center p-6">
        <div className="bg-zinc-900 border border-red-900/40 rounded-xl p-6 max-w-md text-center">
          <div className="text-red-400 text-lg font-bold mb-2">Unauthorized</div>
          <p className="text-zinc-400 text-sm mb-4">{authError}</p>
          <Link href="/login" className="text-red-400 text-sm hover:text-red-300 underline">Log in as admin</Link>
        </div>
      </div>
    )
  }

  const summary = state?.summary
  const dispatches = state?.dispatches || []
  const fetchedAt = state?.fetchedAt ? new Date(state.fetchedAt).toLocaleTimeString() : '—'

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200">
      <div className="max-w-[1400px] mx-auto px-6 py-6">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-xl font-semibold text-white">Tradesea Live Dashboard</h1>
            <div className="text-xs text-zinc-500 mt-0.5">
              Hidden internal page · auto-refresh every {REFRESH_MS / 1000}s · last fetch {fetchedAt}
              {loading && <span className="ml-2 text-amber-400">refreshing…</span>}
              {error && <span className="ml-2 text-red-400">err: {error}</span>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPaused(p => !p)}
              className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors ${
                paused
                  ? 'bg-amber-500/10 text-amber-400 border-amber-500/30 hover:bg-amber-500/20'
                  : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20'
              }`}
            >
              {paused ? '▶ Resume auto-refresh' : '⏸ Pause auto-refresh'}
            </button>
            <button
              onClick={refresh}
              disabled={loading}
              className="px-3 py-1.5 text-xs font-medium rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 border border-zinc-700"
            >
              Refresh now
            </button>
            <Link
              href="/admin"
              className="px-3 py-1.5 text-xs font-medium rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 border border-zinc-700"
            >
              ← Admin
            </Link>
          </div>
        </div>

        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
            <SummaryCard label="Total dispatches" value={summary.total} sub={dispatchSubtitle(summary.byStatus)} />
            <SummaryCard label="In coperations/" value={summary.coperations} sub="pending Rithmic ingest" tone="sky" />
            <SummaryCard label="In archive/" value={summary.archive} sub="processed by Rithmic" tone="emerald" />
            <SummaryCard label="In errors/" value={summary.errors} sub="per-row .err reports" tone={summary.errors > 0 ? 'red' : 'zinc'} />
          </div>
        )}

        {summary && (
          <div className="mb-6 bg-zinc-900 border border-zinc-800 rounded-lg p-4 text-xs text-zinc-400">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
              <span>
                <span className="text-zinc-500">SFTP:</span>{' '}
                {summary.sftpReady ? (
                  <span className="text-emerald-400">✓ ok ({summary.sftpMs}ms)</span>
                ) : (
                  <span className="text-red-400">✗ {summary.sftpError}</span>
                )}
              </span>
              <span><span className="text-zinc-500">coperations:</span> <code className="text-zinc-300">{summary.folders.COPERATIONS}</code></span>
              <span><span className="text-zinc-500">archive:</span> <code className="text-zinc-300">{summary.folders.ARCHIVE}</code></span>
              <span><span className="text-zinc-500">errors:</span> <code className="text-zinc-300">{summary.folders.ERRORS}</code></span>
            </div>
          </div>
        )}

        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
            <div className="text-sm font-medium text-zinc-200">Dispatches (newest first)</div>
            <div className="text-xs text-zinc-500">{dispatches.length} rows</div>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-zinc-950/60 text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Created</th>
                  <th className="px-3 py-2 text-left font-medium">Assigned to</th>
                  <th className="px-3 py-2 text-left font-medium">Size · Type · Billing</th>
                  <th className="px-3 py-2 text-left font-medium">Status</th>
                  <th className="px-3 py-2 text-left font-medium">SFTP location</th>
                  <th className="px-3 py-2 text-left font-medium">Rithmic IDs</th>
                  <th className="px-3 py-2 text-left font-medium">Credential</th>
                  <th className="px-3 py-2 text-left font-medium">Notes</th>
                  <th className="px-3 py-2 text-left font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {dispatches.length === 0 && (
                  <tr><td colSpan={9} className="px-3 py-12 text-center text-zinc-500 text-xs">
                    No dispatches yet. Grant a test account from the admin panel.
                  </td></tr>
                )}
                {dispatches.map(d => <DispatchRow
                  key={d.id}
                  d={d}
                  onMarkComplete={() => markStatus(d.id, 'completed')}
                  onMarkFail={() => markStatus(d.id, 'failed')}
                  busy={pendingAction === d.id}
                />)}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  )
}

function dispatchSubtitle(byStatus: Record<string, number>): string {
  return Object.entries(byStatus).map(([s, n]) => `${n} ${s}`).join(' · ') || '—'
}

function SummaryCard({ label, value, sub, tone = 'zinc' }: { label: string; value: number; sub: string; tone?: 'zinc' | 'sky' | 'emerald' | 'red' }) {
  const toneClass = {
    zinc: 'text-zinc-200',
    sky: 'text-sky-400',
    emerald: 'text-emerald-400',
    red: 'text-red-400',
  }[tone]
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-3">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-medium">{label}</div>
      <div className={`text-xl font-bold tabular-nums mt-1 ${toneClass}`}>{value.toLocaleString()}</div>
      <div className="text-[11px] text-zinc-500 mt-0.5 truncate">{sub}</div>
    </div>
  )
}

function DispatchRow({
  d, onMarkComplete, onMarkFail, busy,
}: {
  d: LiveDispatch
  onMarkComplete: () => void
  onMarkFail: () => void
  busy: boolean
}) {
  const sizeLabel = d.accountSize ? `$${(d.accountSize / 1000).toFixed(0)}K` : '—'
  const ageMin = d.createdAt ? Math.floor((Date.now() - new Date(d.createdAt).getTime()) / 60000) : 0
  const statusColor =
    d.status === 'completed' ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' :
    d.status === 'failed'    ? 'text-red-400 bg-red-500/10 border-red-500/30' :
    d.status === 'submitted' ? 'text-sky-400 bg-sky-500/10 border-sky-500/30' :
                                'text-zinc-400 bg-zinc-500/10 border-zinc-500/30'
  const locClass: Record<FileLocation, string> = {
    coperations: 'text-sky-400 bg-sky-500/10',
    archive: 'text-emerald-400 bg-emerald-500/10',
    errors: 'text-amber-400 bg-amber-500/10',
    unprocessed: 'text-red-400 bg-red-500/10',
    gone: 'text-zinc-500 bg-zinc-500/10',
    unknown: 'text-zinc-600 bg-zinc-500/10',
  }
  const canComplete =
    d.status === 'submitted' ||
    d.status === 'unknown_outcome' ||
    d.status === 'needs_review'
  const canFail = d.status === 'pending' || canComplete

  return (
    <tr className="hover:bg-zinc-800/40 align-top">
      <td className="px-3 py-2 text-xs text-zinc-300 whitespace-nowrap">
        {d.createdAt ? new Date(d.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}
        <div className="text-zinc-500 text-[10px]">{ageMin}m ago</div>
      </td>
      <td className="px-3 py-2 text-xs text-zinc-300">
        {d.user.email ? <div className="font-mono">{d.user.email}</div> : <span className="text-red-400 italic">no user attached</span>}
        {d.user.name && <div className="text-zinc-500 text-[10px]">{d.user.name}</div>}
        {!d.user.id && <div className="text-amber-500 text-[10px]">⚠ batch has no user_id</div>}
      </td>
      <td className="px-3 py-2 text-xs text-zinc-300 whitespace-nowrap">
        {sizeLabel} · {d.accountType || '—'} · <span className="text-zinc-500">{d.billingStyle || '—'}</span>
      </td>
      <td className="px-3 py-2">
        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${statusColor}`}>{d.status}</span>
      </td>
      <td className="px-3 py-2">
        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${locClass[d.fileLocation]}`}>{d.fileLocation}</span>
        {d.archivedAs && (
          <div className="text-[10px] text-zinc-500 mt-0.5 font-mono truncate max-w-[200px]" title={d.archivedAs}>{d.archivedAs}</div>
        )}
      </td>
      <td className="px-3 py-2 text-[11px] font-mono">
        <div className="text-zinc-300">{d.externalUserId || '—'}</div>
        <div className="text-zinc-500">→ {d.externalAccountId || '—'}</div>
      </td>
      <td className="px-3 py-2 text-[11px] font-mono text-zinc-300">
        {d.hasPassword ? 'stored · reveal in trader view' : '—'}
      </td>
      <td className="px-3 py-2 text-xs text-zinc-400 max-w-[300px]">
        {d.errFilename && (
          <details className="text-amber-400">
            <summary className="cursor-pointer">⚠ .err file ({d.errFilename})</summary>
            <div className="mt-1 text-[10px] text-zinc-400 bg-zinc-950 border border-zinc-800 rounded p-2">
              {d.errSummary || 'Error evidence is available in R|Manager.'}
            </div>
          </details>
        )}
        {d.lastError && (
          <div className="text-red-400 text-[11px] mt-1 line-clamp-2" title={d.lastError}>{d.lastError}</div>
        )}
      </td>
      <td className="px-3 py-2 whitespace-nowrap">
        {canComplete || canFail ? (
          <div className="flex flex-col gap-1">
            {canComplete && (
              <button
                onClick={onMarkComplete}
                disabled={busy}
                className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-50 text-emerald-400 border border-emerald-500/30"
                title="Resolve as complete after verifying every vendor row"
              >
                Complete
              </button>
            )}
            {canFail && (
              <button
                onClick={onMarkFail}
                disabled={busy}
                className="px-2 py-0.5 rounded text-[10px] font-semibold bg-red-500/10 hover:bg-red-500/20 disabled:opacity-50 text-red-400 border border-red-500/30"
              >
                Fail
              </button>
            )}
          </div>
        ) : (
          <span className="text-[10px] text-zinc-600">—</span>
        )}
      </td>
    </tr>
  )
}
