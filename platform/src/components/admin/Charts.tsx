'use client'

import { useState, useEffect, useCallback } from 'react'
import {
  AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'

const CHART_COLORS = {
  crypto: '#f59e0b',
  card: '#3b82f6',
  green: '#10b981',
  red: '#ef4444',
  blue: '#6366f1',
  slate: '#64748b',
  brand: '#DC143C',

  brandSoft: 'rgba(220, 20, 60, 0.30)',
  brandFade: 'rgba(220, 20, 60, 0.00)',
  greenSoft: 'rgba(16, 185, 129, 0.25)',
  greenFade: 'rgba(16, 185, 129, 0.00)',
  redSoft: 'rgba(239, 68, 68, 0.25)',
  redFade: 'rgba(239, 68, 68, 0.00)',
  amberSoft: 'rgba(245, 158, 11, 0.25)',
  amberFade: 'rgba(245, 158, 11, 0.00)',
  cardSoft: 'rgba(59, 130, 246, 0.25)',
  cardFade: 'rgba(59, 130, 246, 0.00)',
  cryptoSoft: 'rgba(245, 158, 11, 0.25)',
  cryptoFade: 'rgba(245, 158, 11, 0.00)',
  slateSoft: 'rgba(100, 116, 139, 0.25)',
  slateFade: 'rgba(100, 116, 139, 0.00)',
  brandFull: 'rgba(220, 20, 60, 0.30)',

  grid: 'rgba(148, 163, 184, 0.10)',
}

const RANGES = [
  { label: 'MTD', value: 'mtd' },
  { label: '7D', value: '7d' },
  { label: '30D', value: '30d' },
  { label: '90D', value: '90d' },
  { label: 'YTD', value: 'ytd' },
]

function ChartCard({ title, subtitle, children, range, onRangeChange, headerRight }: {
  title: string
  subtitle?: string
  children: React.ReactNode
  range?: string
  onRangeChange?: (r: string) => void
  headerRight?: React.ReactNode
}) {
  return (
    <div className="bg-slate-800/50 border border-slate-700/50 rounded-xl p-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
        <div className="flex items-baseline gap-3">
          <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">{title}</h3>
          {subtitle && <span className="text-[11px] text-slate-500 normal-case font-normal tracking-normal">{subtitle}</span>}
          {headerRight}
        </div>
        {range && onRangeChange && (
          <div className="flex gap-1 flex-wrap">
            {RANGES.map(r => (
              <button
                key={r.value}
                onClick={() => onRangeChange(r.value)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  range === r.value ? 'bg-red-600 text-white' : 'bg-slate-700 text-slate-400 hover:text-white'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {children}
    </div>
  )
}

function AccountsSoldCard({ label, bucket }: { label: string; bucket: { total: number; size25k: number; size50k: number; size100k: number; size150k: number } }) {
  return (
    <div className="bg-slate-800/50 border border-slate-700/50 rounded-xl p-5">
      <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">{label}</div>
      <div className="text-2xl font-bold text-white tabular-nums">
        {bucket.total.toLocaleString('en-US')}
      </div>
      <div className="mt-2 flex gap-3 flex-wrap text-[11px] text-slate-500">
        <span>
          <span className="inline-block w-2 h-2 rounded-sm align-middle mr-1" style={{ backgroundColor: '#a855f7' }} />
          25K {bucket.size25k}
        </span>
        <span>
          <span className="inline-block w-2 h-2 rounded-sm align-middle mr-1" style={{ backgroundColor: '#3b82f6' }} />
          50K {bucket.size50k}
        </span>
        <span>
          <span className="inline-block w-2 h-2 rounded-sm align-middle mr-1" style={{ backgroundColor: '#10b981' }} />
          100K {bucket.size100k}
        </span>
        <span>
          <span className="inline-block w-2 h-2 rounded-sm align-middle mr-1" style={{ backgroundColor: '#f59e0b' }} />
          150K {bucket.size150k}
        </span>
      </div>
    </div>
  )
}

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
function formatDate(dateStr: string) {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return dateStr
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12) return dateStr
  return `${MONTH_NAMES[month - 1]} ${day}`
}

function DarkTooltip({ active, payload, label, currency }: any) {
  if (!active || !payload || !payload.length) return null
  return (
    <div className="rounded-lg border border-slate-700/60 bg-[#0e1116]/95 backdrop-blur-md px-3 py-2 shadow-2xl">
      <div className="text-[10px] font-semibold tracking-[0.08em] uppercase text-slate-500 mb-1.5">{label}</div>
      <div className="space-y-1">
        {payload.map((p: any, i: number) => (
          <div key={`${p.dataKey}-${i}`} className="flex items-center gap-3 text-xs">
            <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: p.color || p.stroke || p.fill }} />
            <span className="text-slate-400 flex-1">{p.name}</span>
            <span className="font-mono tabular-nums text-slate-100">
              {typeof p.value === 'number' && currency && p.value >= 1
                ? `$${Math.round(p.value).toLocaleString('en-US')}`
                : typeof p.value === 'number'
                ? p.value.toLocaleString('en-US')
                : String(p.value ?? '')}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

const tooltipStyle = {
  contentStyle: { backgroundColor: '#0e1116', border: '1px solid rgba(148,163,184,0.2)', borderRadius: '10px', fontSize: '12px' },
  labelStyle: { color: '#94a3b8', marginBottom: '4px' },
}

const GRADIENT_DEFS = (
  <svg width="0" height="0" style={{ position: 'absolute' }}>
    <defs>
      <linearGradient id="g-brand" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="rgba(220, 20, 60, 0.30)" />
        <stop offset="100%" stopColor="rgba(220, 20, 60, 0.00)" />
      </linearGradient>
      <linearGradient id="g-green" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="rgba(16, 185, 129, 0.25)" />
        <stop offset="100%" stopColor="rgba(16, 185, 129, 0.00)" />
      </linearGradient>
      <linearGradient id="g-red" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="rgba(239, 68, 68, 0.25)" />
        <stop offset="100%" stopColor="rgba(239, 68, 68, 0.00)" />
      </linearGradient>
      <linearGradient id="g-amber" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="rgba(245, 158, 11, 0.30)" />
        <stop offset="100%" stopColor="rgba(245, 158, 11, 0.00)" />
      </linearGradient>
      <linearGradient id="g-card" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="rgba(59, 130, 246, 0.30)" />
        <stop offset="100%" stopColor="rgba(59, 130, 246, 0.00)" />
      </linearGradient>
      <linearGradient id="g-slate" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stopColor="rgba(100, 116, 139, 0.25)" />
        <stop offset="100%" stopColor="rgba(100, 116, 139, 0.00)" />
      </linearGradient>
    </defs>
  </svg>
)

interface AccountsSoldBucket { total: number; size25k: number; size50k: number; size100k: number; size150k: number }
interface ChartData {
  users: { date: string; newUsers: number; cumulative: number }[]
  accounts: { date: string; evaluations: number; funded: number; passed: number; failed: number }[]
  visits: {
    date: string
    visits: number
    checkouts: number
    newVisitors?: number
    returningVisitors?: number
    uniqueVisitors?: number
    newCheckouts?: number
  }[]
  accountsSold?: { date: string; size25k: number; size50k: number; size100k: number; size150k: number; total: number }[]
  accountsSoldTotals?: {
    selected: AccountsSoldBucket
    mtd: AccountsSoldBucket
    last30: AccountsSoldBucket
    last90: AccountsSoldBucket
    allTime: AccountsSoldBucket
  }
}

export function AdminCharts() {
  const [range, setRange] = useState('30d')
  const [data, setData] = useState<ChartData | null>(null)
  const [loading, setLoading] = useState(true)

  const fetchData = useCallback(async () => {
    setLoading(true)
    try {

      const res = await fetch(`/api/admin/chart-data?range=${range}`)
      if (res.ok) {
        const d = await res.json()
        setData(d)
      }
    } catch (err) {
      console.error('Chart data fetch error:', err)
    } finally {
      setLoading(false)
    }
  }, [range])

  useEffect(() => { fetchData() }, [fetchData])

  if (loading && !data) {
    return (
      <div className="grid gap-4">
        {[1, 2, 3].map(i => (
          <div key={i} className="bg-slate-800/50 border border-slate-700/50 rounded-xl p-5 h-64 animate-pulse" />
        ))}
      </div>
    )
  }

  if (!data) return null

  const userData = data.users.map(d => ({ ...d, date: formatDate(d.date) }))
  const accountData = data.accounts.map(d => ({ ...d, date: formatDate(d.date) }))

  const accountsSoldData = (data.accountsSold || []).map(d => ({ ...d, date: formatDate(d.date) }))
  const accountsSoldTotals = data.accountsSoldTotals

  const selectedAccountsSoldNode = accountsSoldTotals ? (
    <span className="text-xs text-slate-400 tabular-nums">
      Total{' '}
      <span className="text-white font-semibold">
        {accountsSoldTotals.selected.total.toLocaleString('en-US')}
      </span>
      <span className="text-slate-500">
        {' '}· 25K {accountsSoldTotals.selected.size25k}
      </span>
      <span className="text-slate-500">
        {' '}· 50K {accountsSoldTotals.selected.size50k}
      </span>
      <span className="text-slate-500">
        {' '}· 100K {accountsSoldTotals.selected.size100k}
      </span>
      <span className="text-slate-500">
        {' '}· 150K {accountsSoldTotals.selected.size150k}
      </span>
    </span>
  ) : null

  return (
    <div className="space-y-4">
      { }
      {GRADIENT_DEFS}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        { }
        <ChartCard title="User Growth">
          <ResponsiveContainer width="100%" height={240}>
            <AreaChart data={userData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.10)" />
              <XAxis dataKey="date" stroke="#64748b" fontSize={11} tickLine={false} />
              <YAxis stroke="#64748b" fontSize={11} tickLine={false} />
              <Tooltip content={<DarkTooltip />} />
              <Area type="monotone" dataKey="cumulative" stroke={CHART_COLORS.green} strokeWidth={2} fill="url(#g-green)" name="Total Users" />
              <Bar dataKey="newUsers" fill={CHART_COLORS.blue} opacity={0.6} name="New Users" />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        { }
        <ChartCard title="Account Status by Purchase Date">
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={accountData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.10)" />
              <XAxis dataKey="date" stroke="#64748b" fontSize={11} tickLine={false} />
              <YAxis stroke="#64748b" fontSize={11} tickLine={false} allowDecimals={false} />
              <Tooltip content={<DarkTooltip />} />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
              <Bar dataKey="evaluations" fill={CHART_COLORS.blue} name="Evaluations" radius={[2, 2, 0, 0]} />
              <Bar dataKey="funded" fill={CHART_COLORS.green} name="Funded" radius={[2, 2, 0, 0]} />
              <Bar dataKey="passed" fill="#22d3ee" name="Passed" radius={[2, 2, 0, 0]} />
              <Bar dataKey="failed" fill={CHART_COLORS.red} name="Failed" radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      {

 }

      { }
      {accountsSoldTotals && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <AccountsSoldCard label="Sold This Month (MTD)" bucket={accountsSoldTotals.mtd} />
          <AccountsSoldCard label="Sold Last 30 Days" bucket={accountsSoldTotals.last30} />
          <AccountsSoldCard label="Sold Last 90 Days" bucket={accountsSoldTotals.last90} />
          <AccountsSoldCard label="Sold All Time" bucket={accountsSoldTotals.allTime} />
        </div>
      )}

      {
 }
      <ChartCard
        title="Accounts Sold Over Time"
        range={range}
        onRangeChange={setRange}
        headerRight={selectedAccountsSoldNode}
      >
        <ResponsiveContainer width="100%" height={280}>
          <BarChart data={accountsSoldData}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.10)" />
            <XAxis dataKey="date" stroke="#64748b" fontSize={11} tickLine={false} />
            <YAxis stroke="#64748b" fontSize={11} tickLine={false} allowDecimals={false} />
            <Tooltip
              {...tooltipStyle}
              formatter={(val: any, name: any) => {
                const label =
                  name === 'size25k'  ? '25K'  :
                  name === 'size50k'  ? '50K'  :
                  name === 'size100k' ? '100K' :
                  name === 'size150k' ? '150K' :
                  String(name)
                return [Number(val).toLocaleString(), label]
              }}
              labelFormatter={(l: any) => String(l)}
            />
            <Legend wrapperStyle={{ fontSize: '12px' }} />
            <Bar dataKey="size25k"  stackId="sold" fill="#a855f7" name="25K"  radius={[0, 0, 0, 0]} />
            <Bar dataKey="size50k"  stackId="sold" fill="#3b82f6" name="50K"  radius={[0, 0, 0, 0]} />
            <Bar dataKey="size100k" stackId="sold" fill="#10b981" name="100K" radius={[0, 0, 0, 0]} />
            <Bar dataKey="size150k" stackId="sold" fill="#f59e0b" name="150K" radius={[2, 2, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

    </div>
  )
}
