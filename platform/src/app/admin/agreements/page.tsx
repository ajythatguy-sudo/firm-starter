'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'

interface Agreement {
  id: string
  accountId: string
  orderNumber: string | null
  accountSize: number
  accountType: string | null
  provider: string | null
  agreementVersion: string
  signatureName: string
  signatureMatchedHolder: boolean
  accountHolderName: string | null
  acceptedAt: string
  ipAddress: string | null
  userEmail: string | null
  userName: string | null
  accountVolHeader: string | null
  accountStatus: string | null
  volumetricaAccountId: string | null
}

interface Summary { total: number; funded: number; evaluation: number; unmatched: number }
interface Pagination { page: number; pageSize: number; filteredTotal: number; totalPages: number }

const PAGE_SIZES = [25, 50, 100]

function fmtSize(n: number) {
  return `$${(n || 0).toLocaleString()}`
}

function fmtDate(iso: string) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit',
    })
  } catch {
    return iso
  }
}

export default function AdminAgreementsPage() {
  const [agreements, setAgreements] = useState<Agreement[]>([])
  const [summary, setSummary] = useState<Summary>({ total: 0, funded: 0, evaluation: 0, unmatched: 0 })
  const [pagination, setPagination] = useState<Pagination>({ page: 1, pageSize: 25, filteredTotal: 0, totalPages: 1 })
  const [loading, setLoading] = useState(true)
  const [authError, setAuthError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch(`/api/admin/agreements?page=${page}&pageSize=${pageSize}&q=${encodeURIComponent(query.trim())}`)
    if (res.status === 401 || res.status === 403) {
      setAuthError('Admin only — sign in with an admin account.')
      setLoading(false)
      return
    }
    const data = await res.json().catch(() => ({}))
    setAgreements(data.agreements || [])
    setSummary(data.summary || { total: 0, funded: 0, evaluation: 0, unmatched: 0 })
    setPagination(data.pagination || { page, pageSize, filteredTotal: 0, totalPages: 1 })
    setLoading(false)
  }, [page, pageSize, query])

  useEffect(() => {
    const t = setTimeout(() => { load() }, 250)
    return () => clearTimeout(t)
  }, [load])

  const onSearch = (v: string) => { setQuery(v); setPage(1) }
  const onPageSize = (v: number) => { setPageSize(v); setPage(1) }

  if (authError) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
        <div className="text-center">
          <div className="text-3xl mb-2">🔒</div>
          <div className="font-bold mb-1">Admin only</div>
          <p className="text-slate-400 text-sm mb-4">{authError}</p>
          <Link href="/login" className="text-red-400 underline">Sign in</Link>
        </div>
      </div>
    )
  }

  const from = pagination.filteredTotal === 0 ? 0 : (pagination.page - 1) * pagination.pageSize + 1
  const to = Math.min(pagination.page * pagination.pageSize, pagination.filteredTotal)

  return (
    <div className="min-h-screen bg-slate-950 text-white p-4 sm:p-6">
      <div className="max-w-7xl mx-auto">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-black">Signed Agreements</h1>
            <p className="text-slate-400 text-sm mt-1">
              Every signed per-account Funded Account Agreement (waiver), stored verbatim. Download any record as its stamped PDF.
            </p>
          </div>
          <div className="flex gap-2">
            <Link href="/admin" className="px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
              ← Back to admin
            </Link>
            <button onClick={() => load()} className="px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
              Refresh
            </button>
          </div>
        </header>

        { }
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
          <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
            <div className="text-3xl font-black tabular-nums">{summary.total.toLocaleString()}</div>
            <div className="text-[11px] uppercase tracking-widest text-slate-400 mt-1">Total signed</div>
          </div>
          <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
            <div className="text-3xl font-black tabular-nums text-emerald-300">{summary.funded.toLocaleString()}</div>
            <div className="text-[11px] uppercase tracking-widest text-slate-400 mt-1">Funded</div>
          </div>
          <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
            <div className="text-3xl font-black tabular-nums text-sky-300">{summary.evaluation.toLocaleString()}</div>
            <div className="text-[11px] uppercase tracking-widest text-slate-400 mt-1">Evaluation</div>
          </div>
          <div className={`rounded-2xl border p-4 ${summary.unmatched > 0 ? 'bg-rose-950/40 border-rose-800/60' : 'bg-slate-900 border-slate-800'}`}>
            <div className={`text-3xl font-black tabular-nums ${summary.unmatched > 0 ? 'text-rose-300' : 'text-slate-300'}`}>{summary.unmatched.toLocaleString()}</div>
            <div className="text-[11px] uppercase tracking-widest text-slate-400 mt-1">Signature ≠ holder</div>
          </div>
        </div>

        { }
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <input
            type="text"
            value={query}
            onChange={e => onSearch(e.target.value)}
            placeholder="Search by email, name, account header, or signature…"
            className="flex-1 min-w-[240px] sm:max-w-md px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-red-400"
          />
          <label className="flex items-center gap-2 text-xs text-slate-400">
            Per page
            <select
              value={pageSize}
              onChange={e => onPageSize(Number(e.target.value))}
              className="px-2 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white focus:outline-none focus:border-red-400"
            >
              {PAGE_SIZES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <span className="text-xs text-slate-500">
            {loading ? 'Loading…' : `${from}–${to} of ${pagination.filteredTotal.toLocaleString()}${query.trim() ? ' (filtered)' : ''}`}
          </span>
        </div>

        { }
        <section className="rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden">
          {agreements.length === 0 ? (
            <div className="text-sm text-slate-500 py-10 text-center">{loading ? 'Loading…' : 'No signed agreements found.'}</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-800/50 border-b border-slate-800">
                    <th className="text-left py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Signed (PT)</th>
                    <th className="text-left py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Trader</th>
                    <th className="text-left py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Account</th>
                    <th className="text-left py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Ver</th>
                    <th className="text-left py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Signature</th>
                    <th className="text-center py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Match</th>
                    <th className="text-left py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">IP</th>
                    <th className="text-right py-2.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">PDF</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {agreements.map(a => (
                    <tr key={a.id} className="hover:bg-slate-800/30">
                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-300">{fmtDate(a.acceptedAt)}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-white">{a.userName || '—'}</div>
                        <div className="text-xs text-slate-400 break-all">{a.userEmail || '—'}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-slate-200">{a.accountVolHeader || a.volumetricaAccountId || '—'}</div>
                        <div className="text-xs text-slate-400">
                          <span className={a.accountType === 'funded' ? 'text-emerald-300' : 'text-sky-300'}>{a.accountType || '—'}</span>
                          {' · '}{fmtSize(a.accountSize)}
                          {a.accountStatus ? <span className="text-slate-500"> · {a.accountStatus}</span> : null}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-400 font-mono text-xs">{a.agreementVersion}</td>
                      <td className="py-2.5 px-3 text-slate-200">{a.signatureName}</td>
                      <td className="py-2.5 px-3 text-center">
                        {a.signatureMatchedHolder ? (
                          <span className="text-emerald-400 font-bold" title="Signature matched account holder name">✓</span>
                        ) : (
                          <span className="text-rose-400 font-bold" title={`Did not match holder: ${a.accountHolderName || 'unknown'}`}>✗</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-500 font-mono text-xs">{a.ipAddress || '—'}</td>
                      <td className="py-2.5 px-3 text-right">
                        <a
                          href={`/api/accounts/${encodeURIComponent(a.accountId)}/agreement/pdf?id=${encodeURIComponent(a.id)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-block px-3 py-1.5 text-[11px] font-semibold rounded-md bg-slate-700 hover:bg-slate-600 transition-colors"
                        >
                          Download PDF ↗
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        { }
        {pagination.totalPages > 1 && (
          <div className="mt-4 flex items-center justify-between gap-3">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={pagination.page <= 1 || loading}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              ← Prev
            </button>
            <span className="text-xs text-slate-400">Page {pagination.page} of {pagination.totalPages}</span>
            <button
              onClick={() => setPage(p => Math.min(pagination.totalPages, p + 1))}
              disabled={pagination.page >= pagination.totalPages || loading}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next →
            </button>
          </div>
        )}

        <p className="text-[11px] text-slate-500 mt-4">
          Read-only. Each PDF is rendered on-demand from the frozen stored agreement record (verbatim text + signature stamp), so re-downloading any time produces the same legal document.
        </p>
      </div>
    </div>
  )
}
