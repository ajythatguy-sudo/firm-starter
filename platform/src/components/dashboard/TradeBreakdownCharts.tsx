'use client'

import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Cell, ResponsiveContainer, ReferenceLine,
} from 'recharts'
import { pnlBySymbol, pnlByHourOfDay, pnlByDayOfWeek, pnlByDay, formatPnl, type TradeRow } from '@/lib/trade-stats'

const POSITIVE = '#10b981'
const NEGATIVE = '#ef4444'
const ZERO = '#94a3b8'

const fmtCompact = (val: number) => {
  const abs = Math.abs(val)
  if (abs >= 1000) return `${val < 0 ? '−' : ''}$${(abs / 1000).toFixed(1)}k`
  return `${val < 0 ? '−' : ''}$${Math.round(abs)}`
}

function pnlColor(v: number) {
  if (v > 0) return POSITIVE
  if (v < 0) return NEGATIVE
  return ZERO
}

function PnlTooltip({ active, payload, label, accessor = 'pnl' }: any) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return (
    <div className="rounded-lg border border-slate-200 bg-white/95 backdrop-blur px-3 py-2 shadow-lg text-xs">
      <div className="font-semibold text-slate-900 mb-1">{label}</div>
      <div className="flex justify-between gap-4">
        <span className="text-slate-500">P&L</span>
        <span className={`font-mono font-semibold ${row[accessor] >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
          {formatPnl(row[accessor])}
        </span>
      </div>
      {typeof row.trades === 'number' && (
        <div className="flex justify-between gap-4">
          <span className="text-slate-500">Trades</span>
          <span className="font-mono font-semibold">{row.trades}</span>
        </div>
      )}
      {typeof row.winRate === 'number' && (
        <div className="flex justify-between gap-4">
          <span className="text-slate-500">Win Rate</span>
          <span className="font-mono font-semibold">{row.winRate.toFixed(1)}%</span>
        </div>
      )}
    </div>
  )
}

export function PnlBySymbolChart({ trades }: { trades: TradeRow[] }) {
  const data = pnlBySymbol(trades).slice(0, 8)
  if (data.length === 0) {
    return <div className="h-[260px] flex items-center justify-center text-sm text-slate-500">No trades yet.</div>
  }
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 10, right: 16, bottom: 4, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
        <XAxis dataKey="symbol" stroke="#64748b" fontSize={11} tickLine={false} interval={0} angle={-15} textAnchor="end" height={50} />
        <YAxis stroke="#64748b" fontSize={11} tickLine={false} tickFormatter={fmtCompact} />
        <Tooltip content={<PnlTooltip />} />
        <ReferenceLine y={0} stroke="#94a3b8" />
        <Bar dataKey="pnl" radius={[4, 4, 0, 0]}>
          {data.map((d, i) => <Cell key={i} fill={pnlColor(d.pnl)} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

export function HourOfDayChart({ trades }: { trades: TradeRow[] }) {
  const all = pnlByHourOfDay(trades)

  const firstActive = all.findIndex(b => b.trades > 0)
  const lastActive = all.length - 1 - [...all].reverse().findIndex(b => b.trades > 0)
  const data = firstActive === -1 ? all : all.slice(Math.max(0, firstActive - 1), Math.min(all.length, lastActive + 2))
  if (data.every(d => d.trades === 0)) {
    return <div className="h-[220px] flex items-center justify-center text-sm text-slate-500">No trades yet.</div>
  }
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 10, right: 16, bottom: 4, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
        <XAxis dataKey="label" stroke="#64748b" fontSize={10} tickLine={false} interval="preserveStartEnd" />
        <YAxis stroke="#64748b" fontSize={11} tickLine={false} tickFormatter={fmtCompact} />
        <Tooltip content={<PnlTooltip />} />
        <ReferenceLine y={0} stroke="#94a3b8" />
        <Bar dataKey="pnl" radius={[3, 3, 0, 0]}>
          {data.map((d, i) => <Cell key={i} fill={pnlColor(d.pnl)} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

export function DayOfWeekChart({ trades }: { trades: TradeRow[] }) {
  const data = pnlByDayOfWeek(trades)
  if (data.every(d => d.trades === 0)) {
    return <div className="h-[220px] flex items-center justify-center text-sm text-slate-500">No trades yet.</div>
  }
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 10, right: 16, bottom: 4, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} />
        <YAxis stroke="#64748b" fontSize={11} tickLine={false} tickFormatter={fmtCompact} />
        <Tooltip content={<PnlTooltip />} />
        <ReferenceLine y={0} stroke="#94a3b8" />
        <Bar dataKey="pnl" radius={[3, 3, 0, 0]}>
          {data.map((d, i) => <Cell key={i} fill={pnlColor(d.pnl)} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}

export function DailyPnlChart({ trades }: { trades: TradeRow[] }) {
  const data = pnlByDay(trades)
  if (data.length === 0) {
    return <div className="h-[220px] flex items-center justify-center text-sm text-slate-500">No trades yet.</div>
  }
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 10, right: 16, bottom: 4, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
        <XAxis dataKey="date" stroke="#64748b" fontSize={10} tickLine={false} tickFormatter={(d: string) => {
          const dt = new Date(d + 'T00:00:00')
          return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        }} />
        <YAxis stroke="#64748b" fontSize={11} tickLine={false} tickFormatter={fmtCompact} />
        <Tooltip content={<PnlTooltip />} />
        <ReferenceLine y={0} stroke="#94a3b8" />
        <Bar dataKey="pnl" radius={[3, 3, 0, 0]}>
          {data.map((d, i) => <Cell key={i} fill={pnlColor(d.pnl)} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
