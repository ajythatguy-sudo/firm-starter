'use client'

import { useEffect, useState, useCallback } from 'react'

type DispatchStatus =
  | 'pending'
  | 'submitted'
  | 'completing'
  | 'completed'
  | 'failed'
  | 'unknown_outcome'
  | 'needs_review'

interface DispatchRow {
  id: string
  opType: string
  accountId: string | null
  userId: string | null
  externalUserId: string | null
  externalAccountId: string | null
  status: DispatchStatus
  createdAt: string
  submittedAt: string | null
  submittedFilename: string | null
  completedAt: string | null
  failedAt: string | null
  lastError: string | null
  attempts: number
}

const SIZES = [25_000, 50_000, 100_000, 150_000] as const
const TYPES = ['evaluation', 'funded'] as const
const BILLING = ['standard', 'activation', 'instant'] as const

export default function TradeseaTestTab({ showToast }: { showToast: (type: 'success' | 'error', text: string) => void }) {
  const [email, setEmail] = useState('')
  const [accountSize, setAccountSize] = useState<25_000 | 50_000 | 100_000 | 150_000>(50_000)
  const [accountType, setAccountType] = useState<'evaluation' | 'funded'>('evaluation')
  const [billingStyle, setBillingStyle] = useState<'standard' | 'activation' | 'instant'>('standard')

  const [grantPin, setGrantPin] = useState('')
  const [granting, setGranting] = useState(false)
  const [polling, setPolling] = useState(false)
  const [checkingSftp, setCheckingSftp] = useState(false)
  const [sftpStatus, setSftpStatus] = useState<any | null>(null)
  const [rows, setRows] = useState<DispatchRow[]>([])
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/admin/tradesea/dispatches?limit=100', { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'List failed')
      setRows(Array.isArray(j.batches) ? j.batches : [])
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load dispatches')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 30_000)
    return () => clearInterval(id)
  }, [refresh])

  async function handleGrant(e: React.FormEvent) {
    e.preventDefault()
    if (!email.trim()) {
      showToast('error', 'Email required')
      return
    }
    setGranting(true)
    try {
      const r = await fetch('/api/admin/tradesea/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          accountSize,
          accountType,
          billingStyle,
          ...(grantPin.trim() ? { grantPin: grantPin.trim() } : {}),
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Grant failed')
      showToast('success', `Submitted ${j.externalAccountId} for ${email}`)
      setEmail('')
      refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Grant failed')
    } finally {
      setGranting(false)
    }
  }

  async function handlePoll() {
    setPolling(true)
    try {
      const r = await fetch('/api/admin/tradesea/poll', { method: 'POST' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Poll failed')
      showToast('success', `Polled: ${j.processed} processed, ${j.rejected} rejected, ${j.stillPending} pending`)
      refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Poll failed')
    } finally {
      setPolling(false)
    }
  }

  async function handleCheckSftp() {
    setCheckingSftp(true)
    setSftpStatus(null)
    try {
      const r = await fetch('/api/admin/tradesea/sftp-status', { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'SFTP check failed')
      setSftpStatus(j)
      showToast('success', 'SFTP folder state loaded')
    } catch (err: any) {
      showToast('error', err?.message || 'SFTP check failed')
    } finally {
      setCheckingSftp(false)
    }
  }

  async function handleMarkStatus(
    batchId: string,
    opType: string,
    status: 'completed' | 'failed',
  ) {
    const verb = status === 'completed' ? 'COMPLETED' : 'FAILED'
    const reason = window.prompt(
      `Manually mark ${opType} batch ${batchId.slice(0, 14)}… as ${verb}\n\n` +
      (status === 'completed'
        ? 'Describe the R|Manager/SFTP evidence proving every row applied.'
        : 'Describe the evidence proving the action was rejected or never applied.'),
      '',
    )
    if (reason === null) return
    try {
      const r = await fetch('/api/admin/tradesea/mark-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, status, reason }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Mark failed')
      showToast('success', `Marked ${status}`)
      refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Mark failed')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Tradesea (Test)</h2>
        <p className="text-xs text-zinc-500 mt-1">
          Grant test accounts on the Rithmic Test environment. Not wired to checkout.
          The credentials email is sent automatically when the poll worker confirms
          Rithmic processed the file (typically 1-5 min during US trading hours).
        </p>
      </div>

      { }
      <form onSubmit={handleGrant} className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
        <div className="text-sm font-medium text-zinc-200">Grant test account</div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block text-sm">
            <span className="text-zinc-400 text-xs">User email</span>
            <input
              type="email"
              required
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="trader@example.com"
              className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
            />
          </label>

          <label className="block text-sm">
            <span className="text-zinc-400 text-xs">Account size</span>
            <select
              value={accountSize}
              onChange={e => setAccountSize(Number(e.target.value) as 25_000 | 50_000 | 100_000 | 150_000)}
              className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
            >
              {SIZES.map(s => <option key={s} value={s}>${(s / 1000).toFixed(0)}K</option>)}
            </select>
          </label>

          <label className="block text-sm">
            <span className="text-zinc-400 text-xs">Account type</span>
            <select
              value={accountType}
              onChange={e => setAccountType(e.target.value as 'evaluation' | 'funded')}
              className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
            >
              {TYPES.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>

          <label className="block text-sm">
            <span className="text-zinc-400 text-xs">Billing style</span>
            <select
              value={billingStyle}
              onChange={e => setBillingStyle(e.target.value as 'standard' | 'activation' | 'instant')}
              className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
            >
              {BILLING.map(b => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>

          <label className="block text-sm">
            <span className="text-zinc-400 text-xs">Grant PIN</span>
            <input
              type="password"
              autoComplete="new-password"
              value={grantPin}
              onChange={e => setGrantPin(e.target.value)}
              placeholder="Grant PIN (if enabled)"
              className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
            />
          </label>
        </div>

        <div className="flex items-center gap-3 pt-2">
          <button
            type="submit"
            disabled={granting || !email.trim()}
            className="px-4 py-2 bg-gradient-to-br from-red-500 to-red-700 hover:from-red-400 hover:to-red-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium rounded-md shadow-lg shadow-red-600/30 transition-all"
          >
            {granting ? 'Submitting…' : 'Submit to Rithmic'}
          </button>
          <button
            type="button"
            onClick={handlePoll}
            disabled={polling}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 text-sm font-medium rounded-md transition-colors"
          >
            {polling ? 'Polling…' : 'Run poll sweep'}
          </button>
          <button
            type="button"
            onClick={handleCheckSftp}
            disabled={checkingSftp}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 text-sm font-medium rounded-md transition-colors"
          >
            {checkingSftp ? 'Checking…' : 'Check SFTP state'}
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="text-xs text-zinc-500 hover:text-zinc-300"
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </form>

      { }
      {sftpStatus && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-zinc-800 flex items-center justify-between">
            <div className="text-sm font-medium text-zinc-200">SFTP folder state</div>
            <button
              onClick={() => setSftpStatus(null)}
              className="text-xs text-zinc-500 hover:text-zinc-300"
            >
              Hide
            </button>
          </div>
          <div className="p-5 space-y-4">
            {sftpStatus.home && (
              <div>
                <div className="text-xs font-medium text-zinc-400 mb-2">Home directory (.)</div>
                <div className="bg-zinc-950 border border-zinc-800 rounded-md p-3 font-mono text-xs text-zinc-300 max-h-48 overflow-y-auto">
                  {(sftpStatus.home.files || []).map((f: any) => (
                    <div key={f.name} className="flex justify-between">
                      <span>{f.name}</span>
                      <span className="text-zinc-500">{f.size}b {f.modifyTime?.slice(5, 16) || ''}</span>
                    </div>
                  ))}
                  {sftpStatus.home.files?.length === 0 && <span className="text-zinc-600">(empty)</span>}
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-medium text-zinc-400 mb-2">Known folders (per current env config)</div>
              <table className="min-w-full text-xs">
                <thead className="text-zinc-500">
                  <tr>
                    <th className="text-left px-2 py-1">Folder</th>
                    <th className="text-right px-2 py-1">Files</th>
                    <th className="text-left px-2 py-1">Sample (most recent)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {(sftpStatus.folders || []).map((f: any) => (
                    <tr key={f.folder} className={f.exists ? '' : 'opacity-40'}>
                      <td className="px-2 py-1 font-mono text-zinc-300">{f.folder}/</td>
                      <td className="px-2 py-1 text-right text-zinc-400">
                        {f.exists ? f.fileCount : <span className="text-zinc-600">not found</span>}
                      </td>
                      <td className="px-2 py-1 font-mono text-zinc-500 max-w-md truncate">
                        {f.files?.[0]?.name || (f.error ? <span className="text-red-400">{f.error}</span> : '—')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {sftpStatus.probes && sftpStatus.probes.length > 0 && (
              <div>
                <div className="text-xs font-medium text-zinc-400 mb-2">
                  Discovery probes — green rows = exist (showing all files for found folders)
                </div>
                <table className="min-w-full text-xs">
                  <thead className="text-zinc-500">
                    <tr>
                      <th className="text-left px-2 py-1">Path</th>
                      <th className="text-right px-2 py-1">Files</th>
                      <th className="text-left px-2 py-1">Files inside</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60">
                    {(sftpStatus.probes || []).map((f: any) => (
                      <tr key={f.folder} className={f.exists ? 'bg-emerald-500/5' : 'opacity-40'}>
                        <td className="px-2 py-1 font-mono text-zinc-300 align-top">{f.folder}/</td>
                        <td className="px-2 py-1 text-right text-zinc-400 align-top">
                          {f.exists ? f.fileCount : <span className="text-zinc-600">not found</span>}
                        </td>
                        <td className="px-2 py-1 font-mono text-zinc-500 align-top">
                          {f.exists && f.files?.length > 0 ? (
                            <details>
                              <summary className="cursor-pointer text-zinc-400 hover:text-zinc-200">{f.files[0].name}{f.files.length > 1 ? ` (+${f.files.length - 1} more)` : ''}</summary>
                              <div className="mt-1 pl-2 border-l border-zinc-700 space-y-0.5">
                                {f.files.map((file: any) => (
                                  <div key={file.name} className="flex justify-between gap-3">
                                    <span className="truncate">{file.name}</span>
                                    <span className="text-zinc-600 whitespace-nowrap">{file.size}b · {file.modifyTime?.slice(5, 16) || ''}</span>
                                  </div>
                                ))}
                              </div>
                            </details>
                          ) : f.error ? (
                            <span className="text-red-400/70">{f.error}</span>
                          ) : (
                            <span className="text-zinc-700">empty</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="mt-2 text-[11px] text-zinc-500">
                  File contents stay server-side because operation CSVs can
                  carry customer credentials. Use the evidence metadata in
                  Live Ops for reconciliation.
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-zinc-800 flex items-center justify-between">
          <div className="text-sm font-medium text-zinc-200">Recent dispatches</div>
          <div className="text-xs text-zinc-500">{rows.length} rows</div>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-zinc-950/60 text-[11px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Created</th>
                <th className="px-4 py-2 text-left font-medium">Op</th>
                <th className="px-4 py-2 text-left font-medium">Status</th>
                <th className="px-4 py-2 text-left font-medium">User → Account (Rithmic)</th>
                <th className="px-4 py-2 text-left font-medium">Filename</th>
                <th className="px-4 py-2 text-left font-medium">Error</th>
                <th className="px-4 py-2 text-left font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/80">
              {rows.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-zinc-500 text-xs">No dispatches yet. Grant a test account to see it here.</td></tr>
              )}
              {rows.map(row => {
                const externalUserId = row.externalUserId || '—'
                const externalAccountId = row.externalAccountId || '—'
                const statusColor =
                  row.status === 'completed' ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' :
                  row.status === 'failed'    ? 'text-red-400 bg-red-500/10 border-red-500/30' :
                  row.status === 'needs_review' ? 'text-orange-300 bg-orange-500/10 border-orange-500/30' :
                  row.status === 'unknown_outcome' ? 'text-amber-300 bg-amber-500/10 border-amber-500/30' :
                  row.status === 'submitted' ? 'text-sky-400 bg-sky-500/10 border-sky-500/30' :
                                                'text-zinc-400 bg-zinc-500/10 border-zinc-500/30'
                const canComplete =
                  row.status === 'submitted' ||
                  row.status === 'unknown_outcome' ||
                  row.status === 'needs_review'
                const canFail = canComplete || row.status === 'pending'
                return (
                  <tr key={row.id} className="hover:bg-zinc-800/40">
                    <td className="px-4 py-2 text-zinc-300 text-xs whitespace-nowrap">{formatTs(row.createdAt)}</td>
                    <td className="px-4 py-2 text-zinc-300 text-xs">{row.opType}</td>
                    <td className="px-4 py-2"><span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${statusColor}`}>{row.status}</span></td>
                    <td className="px-4 py-2 text-xs font-mono text-zinc-300">
                      <div>{externalUserId}</div>
                      <div className="text-zinc-500">→ {externalAccountId}</div>
                    </td>
                    <td className="px-4 py-2 text-xs font-mono text-zinc-400">{row.submittedFilename || '—'}</td>
                    <td className="px-4 py-2 text-xs text-red-400 max-w-md truncate" title={row.lastError || ''}>{row.lastError || ''}</td>
                    <td className="px-4 py-2 text-xs whitespace-nowrap">
                      {canComplete || canFail ? (
                        <div className="flex gap-1">
                          {canComplete && (
                            <button
                              onClick={() => handleMarkStatus(row.id, row.opType, 'completed')}
                              title="Resolve as completed only after verifying every vendor row"
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 transition-colors"
                            >
                              Complete
                            </button>
                          )}
                          {canFail && (
                            <button
                              onClick={() => handleMarkStatus(row.id, row.opType, 'failed')}
                              title="Resolve as failed only with evidence that no row applied"
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 transition-colors"
                            >
                              Fail
                            </button>
                          )}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

function formatTs(s: string): string {
  try {
    const d = new Date(s)
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return s
  }
}
