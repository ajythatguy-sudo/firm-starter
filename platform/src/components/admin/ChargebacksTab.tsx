'use client'

import { useState, useEffect } from 'react'

interface ChargebackStage {
  caseType: string
  caseStatus: string
  chargebackDate: string | null
  amountCents: number
}

interface ChargebackRow {
  familyId: string
  cardholderMasked: string
  acquirerRef: string
  authCode: string
  originalAmountCents: number
  amountCents: number
  reasonCode: string
  reasonDesc: string
  caseType: string
  caseStatus: string
  caseNumber: string
  responseDueDate: string | null
  transactionDate: string | null
  chargebackDate: string | null
  period: string | null
  matchedOrderId: string | null
  matchedEmail: string | null
  matchedBlocked?: boolean
  stages: ChargebackStage[]
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' })
  } catch {
    return iso
  }
}

function formatMoney(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—'
  return `$${(Math.abs(cents) / 100).toFixed(2)}`
}

function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return null
  return Math.ceil((t - Date.now()) / (1000 * 60 * 60 * 24))
}

export default function ChargebacksTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [rows, setRows] = useState<ChargebackRow[]>([])
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)

  const [period, setPeriod] = useState('')
  const [statusFilter, setStatusFilter] = useState('')

  const [file, setFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [warnings, setWarnings] = useState<string[]>([])

  async function loadList() {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (period) qs.set('period', period)
      if (statusFilter) qs.set('status', statusFilter)
      const url = `/api/admin/chargebacks${qs.toString() ? `?${qs.toString()}` : ''}`
      const r = await fetch(url)
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Failed to load chargebacks')
      const list: ChargebackRow[] = Array.isArray(j.chargebacks) ? j.chargebacks : []

      list.sort((a, b) => {
        const ta = a.responseDueDate ? new Date(a.responseDueDate).getTime() : Infinity
        const tb = b.responseDueDate ? new Date(b.responseDueDate).getTime() : Infinity
        return ta - tb
      })
      setRows(list)
      setLoaded(true)
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load chargebacks')
      setRows([])
      setLoaded(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadList()

  }, [period, statusFilter])

  function pickFile(f: File | null | undefined) {
    if (!f) return
    setFile(f)
    setWarnings([])
  }

  async function doUpload() {
    if (!file) {
      showToast('error', 'Choose a CSV file first')
      return
    }
    setUploading(true)
    setWarnings([])
    try {
      const csv = await file.text()
      const r = await fetch('/api/admin/chargebacks/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv }),
      })
      const j = await r.json()
      if (!r.ok) {
        if (Array.isArray(j?.warnings)) setWarnings(j.warnings)
        throw new Error(j?.error || 'Upload failed')
      }
      showToast(
        'success',
        `Imported ${j.familyCount} disputes from ${j.rowCount} rows`,
      )
      if (Array.isArray(j.warnings) && j.warnings.length > 0) setWarnings(j.warnings)
      setFile(null)
      await loadList()
    } catch (err: any) {
      showToast('error', err?.message || 'Upload failed')
    } finally {
      setUploading(false)
    }
  }

  const familyCount = rows.length
  const totalImpactCents = rows.reduce((sum, r) => sum + Math.abs(r.originalAmountCents || 0), 0)
  const statusBreakdown = (() => {
    const m = new Map<string, number>()
    for (const r of rows) {
      const k = r.caseStatus || '—'
      m.set(k, (m.get(k) || 0) + 1)
    }
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1])
  })()

  const periodOptions = (() => {
    const s = new Set<string>()
    for (const r of rows) if (r.period) s.add(r.period)
    if (period) s.add(period)
    return Array.from(s).sort().reverse()
  })()
  const statusOptions = (() => {
    const s = new Set<string>()
    for (const r of rows) if (r.caseStatus) s.add(r.caseStatus)
    if (statusFilter) s.add(statusFilter)
    return Array.from(s).sort()
  })()

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white mb-1">Chargebacks — Disputes</h2>
        <p className="text-sm text-zinc-400">
          Upload the Mentom chargebacks CSV export to refresh the operational disputes list. Each dispute is grouped by Family ID across its lifecycle stages.
        </p>
      </div>

      { }
      <div className="bg-blue-950/30 border border-blue-800/50 rounded-xl px-4 py-3 text-xs text-blue-200 leading-relaxed">
        The CSV groups dispute lifecycle stages by Family ID. Family count (e.g. 64) won&apos;t equal a single statement&apos;s chargeback line count (e.g. 40) — the CSV export window spans multiple statement months. The KPI dollar impact comes from the confirmed statement, not this list.
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Mentom chargebacks CSV</label>
        <div
          onDragOver={e => { e.preventDefault(); setDragOver(true) }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => {
            e.preventDefault()
            setDragOver(false)
            pickFile(e.dataTransfer.files?.[0])
          }}
          className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center transition-colors ${
            dragOver ? 'border-red-500/60 bg-red-500/5' : 'border-zinc-700 bg-zinc-950'
          }`}
        >
          <svg className="w-8 h-8 text-zinc-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
          </svg>
          <p className="text-sm text-zinc-300">
            {file ? <span className="font-mono text-zinc-200">{file.name}</span> : 'Drag a .csv here, or'}
          </p>
          <label className="cursor-pointer text-sm font-semibold text-red-400 hover:text-red-300">
            {file ? 'Choose a different file' : 'Browse files'}
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={e => pickFile(e.target.files?.[0])}
              disabled={uploading}
            />
          </label>
        </div>
        <div className="mt-3 flex justify-end">
          <button
            onClick={doUpload}
            disabled={uploading || !file}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-zinc-700 disabled:cursor-not-allowed text-white rounded-lg text-sm font-semibold transition-colors"
          >
            {uploading ? 'Uploading…' : 'Upload'}
          </button>
        </div>

        {warnings.length > 0 && (
          <div className="mt-3 bg-amber-950/30 border border-amber-800/50 rounded-lg px-3 py-2 text-xs text-amber-200">
            <div className="font-semibold mb-1">Import warnings ({warnings.length})</div>
            <ul className="list-disc list-inside space-y-0.5">
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      { }
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Total disputes</div>
          <div className="text-2xl font-bold text-white mt-1">{familyCount}</div>
          <div className="text-xs text-zinc-500 mt-1">by Family ID</div>
        </div>
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Disputed amount</div>
          <div className="text-2xl font-bold text-white mt-1">{formatMoney(totalImpactCents)}</div>
          <div className="text-xs text-zinc-500 mt-1">sum of original amounts (export window)</div>
        </div>
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">By status</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {statusBreakdown.length === 0 ? (
              <span className="text-xs text-zinc-500">—</span>
            ) : (
              statusBreakdown.map(([status, n]) => (
                <span key={status} className="text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300">
                  {status} <span className="text-zinc-500">{n}</span>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-1">Period</label>
          <select
            value={period}
            onChange={e => setPeriod(e.target.value)}
            className="px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:ring-1 focus:ring-red-500/60 focus:border-red-500/60"
          >
            <option value="">All periods</option>
            {periodOptions.map(p => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-1">Status</label>
          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:ring-1 focus:ring-red-500/60 focus:border-red-500/60"
          >
            <option value="">All statuses</option>
            {statusOptions.map(s => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>
        {(period || statusFilter) && (
          <button
            onClick={() => { setPeriod(''); setStatusFilter('') }}
            className="px-3 py-2 text-sm text-zinc-300 hover:text-white"
          >
            Clear filters
          </button>
        )}
        <div className="ml-auto text-xs text-zinc-500">
          {loading ? 'Loading…' : `${familyCount} dispute${familyCount === 1 ? '' : 's'}`}
        </div>
      </div>

      { }
      {loaded && rows.length === 0 && !loading && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center text-sm text-zinc-400">
          No disputes found{period || statusFilter ? ' for these filters' : ''}. Upload a CSV export to populate the list.
        </div>
      )}

      {rows.length > 0 && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">CB Date</th>
                  <th className="px-4 py-3 text-left font-semibold">Response Due</th>
                  <th className="px-4 py-3 text-left font-semibold">Reason</th>
                  <th className="px-4 py-3 text-left font-semibold">Case Type</th>
                  <th className="px-4 py-3 text-left font-semibold">Status</th>
                  <th className="px-4 py-3 text-left font-semibold">Cardholder</th>
                  <th className="px-4 py-3 text-right font-semibold">Original Amount</th>
                  <th className="px-4 py-3 text-left font-semibold">Matched Email</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {rows.map(r => {
                  const dueDays = daysUntil(r.responseDueDate)
                  const dueSoon = dueDays !== null && dueDays <= 7
                  const pastDue = dueDays !== null && dueDays < 0
                  return (
                    <tr key={r.familyId} className="hover:bg-zinc-800/40">
                      <td className="px-4 py-3 text-zinc-300 whitespace-nowrap">{formatDate(r.chargebackDate)}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {r.responseDueDate ? (
                          <span className={dueSoon ? (pastDue ? 'text-red-400 font-semibold' : 'text-amber-400 font-semibold') : 'text-zinc-300'}>
                            {formatDate(r.responseDueDate)}
                            {dueSoon && (
                              <span className="ml-1 text-[10px] uppercase tracking-wide">
                                {pastDue ? 'past due' : `${dueDays}d`}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-zinc-500">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-zinc-300">
                        <span className="font-mono text-xs text-zinc-400">{r.reasonCode || '—'}</span>
                        {r.reasonDesc ? <span className="ml-2 text-zinc-300">{r.reasonDesc}</span> : null}
                      </td>
                      <td className="px-4 py-3 text-zinc-300">{r.caseType || '—'}</td>
                      <td className="px-4 py-3">
                        <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300">{r.caseStatus || '—'}</span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-300">{r.cardholderMasked || '—'}</td>
                      <td className="px-4 py-3 text-right text-zinc-200 font-semibold">{formatMoney(r.originalAmountCents)}</td>
                      <td className="px-4 py-3 text-zinc-300">
                        {r.matchedEmail ? (
                          <span className="inline-flex items-center gap-2">
                            <span className="font-mono text-xs">{r.matchedEmail}</span>
                            {r.matchedBlocked ? (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-red-950 text-red-300 border border-red-800">BLOCKED</span>
                            ) : (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800">NOT BLOCKED</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-zinc-500">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
