'use client'

import { useEffect, useState } from 'react'
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'

interface Bucket { usd: number; charges: number; buyers: number }
interface SeriesPoint { date: string; usd: number; charges: number; buyers: number }
interface TypeRow { type: string; charges: number; buyers: number; usd: number }
interface Lens { cardsCharged: number; ordersPlaced: number }
interface RevenueCards {
  summary: { today: Bucket; yesterday: Bucket; weekToDate: Bucket; monthToDate: Bucket }
  series: SeriesPoint[]
  byType: TypeRow[]
  lenses: { today: Lens; mtd: Lens }
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function formatDate(dateStr: string) {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return dateStr
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12) return dateStr
  return `${MONTH_NAMES[month - 1]} ${day}`
}

function formatUsd0(val: number) {
  return `$${Math.round(val).toLocaleString('en-US')}`
}

function formatUsd2(val: number) {
  return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function formatType(type: string) {
  if (type.startsWith('powerup_')) {
    return `Powerup: ${type.replace(/^powerup_/, '').replace(/_/g, ' ')}`
  }
  return type
    .split('_')
    .map(w => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ')
}

function CardsTooltip({ active, payload, label }: any) {
  if (!active || !payload || !payload.length) return null
  const p = payload[0]?.payload as SeriesPoint | undefined
  return (
    <div className="rounded-lg border border-slate-700/60 bg-[#0e1116]/95 backdrop-blur-md px-3 py-2 shadow-2xl">
      <div className="text-[10px] font-semibold tracking-[0.08em] uppercase text-slate-500 mb-1.5">{label}</div>
      <div className="flex items-center gap-3 text-xs">
        <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: '#DC143C' }} />
        <span className="text-slate-400 flex-1">Cards charged</span>
        <span className="font-mono tabular-nums text-slate-100">{formatUsd0(Number(p?.usd) || 0)}</span>
      </div>
      {p && (
        <div className="mt-1 text-[10px] text-slate-500 tabular-nums">
          {p.charges} {p.charges === 1 ? 'charge' : 'charges'} · {p.buyers} {p.buyers === 1 ? 'buyer' : 'buyers'}
        </div>
      )}
    </div>
  )
}

function SummaryTile({ label, bucket }: { label: string; bucket: Bucket }) {
  return (
    <div className="bg-zinc-800/80 p-4">
      <div className="text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">{label}</div>
      <div className="text-2xl font-bold tabular-nums text-emerald-400">{formatUsd2(bucket.usd)}</div>
      <div className="text-[11px] text-zinc-400 mt-1">
        ({bucket.charges} {bucket.charges === 1 ? 'charge' : 'charges'} · {bucket.buyers} {bucket.buyers === 1 ? 'buyer' : 'buyers'})
      </div>
    </div>
  )
}

export function CardsChargedPanel() {
  const [data, setData] = useState<RevenueCards | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/admin/revenue-cards')
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { if (!cancelled) setData(d) })
      .catch(err => { if (!cancelled) setError(err.message || 'Failed to load') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  if (loading && !data) {
    return <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-6 h-72 animate-pulse" />
  }

  if (error || !data) {
    return (
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/30">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Gross Card Charges</span>
        </div>
        <div className="px-5 py-2 text-[11px] text-red-400 bg-red-500/5">
          Cards-charged lookup failed{error ? `: ${error}` : ''}. Refresh; if it persists check /api/admin/revenue-cards.
        </div>
      </div>
    )
  }

  const chartData = data.series.map(d => ({ ...d, date: formatDate(d.date) }))
  const { summary, byType, lenses } = data

  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
      { }
      <div className="px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/30">
        <div className="flex items-baseline gap-3 flex-wrap">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Gross Card Charges</span>
          <span className="text-[11px] text-zinc-500 normal-case font-normal tracking-normal">
            Recorded successful card charges, Pacific day. Includes checkout, reset, activation, power-up and L2 charges; excludes crypto and duplicate allocations.
          </span>
        </div>
      </div>

      { }
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-zinc-700/30">
        <SummaryTile label="Today" bucket={summary.today} />
        <SummaryTile label="Yesterday" bucket={summary.yesterday} />
        <SummaryTile label="This Week" bucket={summary.weekToDate} />
        <SummaryTile label="This Month" bucket={summary.monthToDate} />
      </div>

      { }
      <div className="p-5 border-t border-zinc-700/50">
        <div className="text-[11px] text-zinc-500 uppercase tracking-wider mb-3">Cards charged per day · last 30 days (PT)</div>
        <svg width="0" height="0" style={{ position: 'absolute' }}>
          <defs>
            <linearGradient id="g-cards-brand" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="rgba(220, 20, 60, 0.30)" />
              <stop offset="100%" stopColor="rgba(220, 20, 60, 0.00)" />
            </linearGradient>
          </defs>
        </svg>
        <ResponsiveContainer width="100%" height={260}>
          <AreaChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.10)" />
            <XAxis dataKey="date" stroke="#64748b" fontSize={11} tickLine={false} />
            <YAxis stroke="#64748b" fontSize={11} tickLine={false} tickFormatter={formatUsd0} />
            <Tooltip content={<CardsTooltip />} />
            <Area type="monotone" dataKey="usd" stroke="#DC143C" strokeWidth={2} fill="url(#g-cards-brand)" name="Cards charged" />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      { }
      <div className="px-5 py-2.5 border-t border-zinc-700/50 flex flex-col gap-1 text-[11px] text-zinc-400">
        <span title="payments(succeeded) vs instasettle_orders money-moved, same clean Pacific day.">
          Today: cards charged{' '}
          <span className="text-emerald-400 font-medium tabular-nums">{formatUsd0(lenses.today.cardsCharged)}</span>
          {' '}· orders placed{' '}
          <span className="text-zinc-200 font-medium tabular-nums">{formatUsd0(lenses.today.ordersPlaced)}</span>
          <span className="text-zinc-500"> (account checkout only)</span>
        </span>
        <span>
          MTD: cards charged{' '}
          <span className="text-emerald-400 font-medium tabular-nums">{formatUsd0(lenses.mtd.cardsCharged)}</span>
          {' '}· orders placed{' '}
          <span className="text-zinc-200 font-medium tabular-nums">{formatUsd0(lenses.mtd.ordersPlaced)}</span>
          <span className="text-zinc-500"> (account checkout only)</span>
        </span>
      </div>

      { }
      <div className="px-5 py-3 border-t border-zinc-700/50">
        <div className="text-[11px] text-zinc-500 uppercase tracking-wider mb-2">What's selling (today)</div>
        {byType.length === 0 ? (
          <div className="text-[11px] text-zinc-500">No card charges yet today.</div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-zinc-700/40">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="bg-zinc-900/40 text-zinc-500 uppercase tracking-wider">
                  <th className="text-left font-medium px-3 py-1.5">Product</th>
                  <th className="text-right font-medium px-3 py-1.5">Charges</th>
                  <th className="text-right font-medium px-3 py-1.5">Amount</th>
                </tr>
              </thead>
              <tbody>
                {byType.map((row, i) => (
                  <tr key={`${row.type}-${i}`} className="border-t border-zinc-700/30">
                    <td className="text-left px-3 py-1.5 text-zinc-300">{formatType(row.type)}</td>
                    <td className="text-right px-3 py-1.5 text-zinc-400 tabular-nums">{row.charges}</td>
                    <td className="text-right px-3 py-1.5 text-emerald-400 font-medium tabular-nums">{formatUsd2(row.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
