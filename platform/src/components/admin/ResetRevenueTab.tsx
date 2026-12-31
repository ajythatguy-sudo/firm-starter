'use client'

import { useEffect, useState } from 'react'

interface GroupRow {
  line?: string
  type?: string
  size?: string
  platform?: string
  resets: number
  revenue: number
  avgFee?: number
}

interface WindowData {
  totalResets: number
  totalRevenue: number
  first: string | null
  last: string | null
  byType: GroupRow[]
  byPlatform: GroupRow[]
  detail: GroupRow[]
  funded: GroupRow[]
}

interface Payload {
  windows: { all: WindowData; d14: WindowData }
}

function money(n: number | undefined | null): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '-'
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtDate(iso: string | null): string {
  if (!iso) return '-'
  try {
    return new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

function revenueByType(w: WindowData, type: string): number {
  return w.byType.find((r) => r.type === type)?.revenue ?? 0
}

export default function ResetRevenueTab() {
  const [data, setData] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [range, setRange] = useState<'all' | 'd14'>('d14')

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const res = await fetch('/api/admin/reset-revenue', { cache: 'no-store' })
        const json = await res.json()
        if (!res.ok) throw new Error(json?.error || 'Failed to load')
        if (alive) setData(json)
      } catch (err: any) {
        if (alive) setError(err?.message || 'Failed to load reset revenue')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  if (loading) {
    return <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">Loading reset revenue...</div>
  }
  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300">
        {error}
      </div>
    )
  }
  if (!data) return null

  const w = data.windows[range]
  const cardCls =
    'rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900'
  const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400'
  const td = 'px-3 py-2 text-sm text-slate-800 dark:text-slate-100'
  const tdNum = 'px-3 py-2 text-sm tabular-nums text-slate-800 dark:text-slate-100'

  return (
    <div className="space-y-6">
      { }
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Reset Revenue</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Paid account resets (eval + funded). {w.first ? `${fmtDate(w.first)} to ${fmtDate(w.last)}` : 'No resets in range.'}
          </p>
        </div>
        <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
          {(['d14', 'all'] as const).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-3 py-1.5 text-xs font-semibold transition-colors ${
                range === r
                  ? 'bg-[#DC143C] text-white'
                  : 'bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {r === 'd14' ? 'Last 14 days' : 'All time'}
            </button>
          ))}
        </div>
      </div>

      { }
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className={cardCls}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Total resets</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{w.totalResets}</div>
        </div>
        <div className={cardCls}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Total revenue</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{money(w.totalRevenue)}</div>
        </div>
        <div className={cardCls}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Eval revenue</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{money(revenueByType(w, 'Evaluation'))}</div>
        </div>
        <div className={cardCls}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Funded revenue</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{money(revenueByType(w, 'Funded'))}</div>
        </div>
      </div>

      { }
      <div className={cardCls}>
        <div className="mb-1 flex items-center gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Funded resets</h3>
          <span className="rounded-full bg-[#DC143C]/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#DC143C]">Pricing view</span>
        </div>
        <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">Funded reset fee is flat per size. This is the split that the scaling decision affects.</p>
        {w.funded.length === 0 ? (
          <div className="py-4 text-sm text-slate-500 dark:text-slate-400">No funded resets in this range.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-700">
                  <th className={th}>Size</th>
                  <th className={th}>Line</th>
                  <th className={th}>Platform</th>
                  <th className={`${th} text-right`}>Resets</th>
                  <th className={`${th} text-right`}>Avg fee</th>
                  <th className={`${th} text-right`}>Revenue</th>
                </tr>
              </thead>
              <tbody>
                {w.funded.map((r, i) => (
                  <tr key={i} className="border-b border-slate-100 dark:border-slate-800">
                    <td className={`${td} font-semibold`}>{r.size}</td>
                    <td className={td}>{r.line}</td>
                    <td className={td}>{r.platform}</td>
                    <td className={`${tdNum} text-right`}>{r.resets}</td>
                    <td className={`${tdNum} text-right`}>{money(r.avgFee)}</td>
                    <td className={`${tdNum} text-right font-semibold`}>{money(r.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      { }
      <div className={cardCls}>
        <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">All resets by line / type / size / platform</h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700">
                <th className={th}>Line</th>
                <th className={th}>Type</th>
                <th className={th}>Size</th>
                <th className={th}>Platform</th>
                <th className={`${th} text-right`}>Resets</th>
                <th className={`${th} text-right`}>Avg fee</th>
                <th className={`${th} text-right`}>Revenue</th>
              </tr>
            </thead>
            <tbody>
              {w.detail.map((r, i) => (
                <tr key={i} className="border-b border-slate-100 dark:border-slate-800">
                  <td className={`${td} font-semibold`}>{r.line}</td>
                  <td className={td}>{r.type}</td>
                  <td className={td}>{r.size}</td>
                  <td className={td}>{r.platform}</td>
                  <td className={`${tdNum} text-right`}>{r.resets}</td>
                  <td className={`${tdNum} text-right`}>{money(r.avgFee)}</td>
                  <td className={`${tdNum} text-right font-semibold`}>{money(r.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      { }
      <div className={cardCls}>
        <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">By platform</h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[360px]">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700">
                <th className={th}>Platform</th>
                <th className={`${th} text-right`}>Resets</th>
                <th className={`${th} text-right`}>Revenue</th>
              </tr>
            </thead>
            <tbody>
              {w.byPlatform.map((r, i) => (
                <tr key={i} className="border-b border-slate-100 dark:border-slate-800">
                  <td className={`${td} font-semibold`}>{r.platform}</td>
                  <td className={`${tdNum} text-right`}>{r.resets}</td>
                  <td className={`${tdNum} text-right font-semibold`}>{money(r.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
