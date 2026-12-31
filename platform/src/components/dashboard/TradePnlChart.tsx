'use client'

import {
  BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine,
} from 'recharts'

export interface TradePnlRow {
  id: string
  symbol: string | null
  side: string | null
  quantity: number | null
  pnl: number | null
  netPnl?: number | null
  closedAt: string | null
}

interface Props {
  trades: TradePnlRow[]

  chronological?: boolean
}

const currencyFull = (val: number) =>
  `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const dateShort = (d: string | null) => {
  if (!d) return ''
  const dt = new Date(d)
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function TooltipBox({ active, payload }: any) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload as TradePnlRow & { index: number; displayPnl: number }
  return (
    <div className="rounded-lg border border-slate-200 bg-white/95 backdrop-blur px-3 py-2 shadow-lg text-xs">
      <div className="font-semibold text-slate-900 mb-1">
        {row.symbol || 'Trade'} {row.side ? `· ${row.side}` : ''} {row.quantity ? `× ${row.quantity}` : ''}
      </div>
      <div className="flex justify-between gap-4">
        <span className="text-slate-500">P&L</span>
        <span className={`font-mono font-semibold ${row.displayPnl >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
          {row.displayPnl >= 0 ? '+' : ''}{currencyFull(row.displayPnl)}
        </span>
      </div>
      {row.closedAt && (
        <div className="flex justify-between gap-4"><span className="text-slate-500">Closed</span><span className="text-slate-700">{dateShort(row.closedAt)}</span></div>
      )}
    </div>
  )
}

export default function TradePnlChart({ trades, chronological = true }: Props) {
  if (!trades || trades.length === 0) return null

  const sorted = [...trades].sort((a, b) => {
    const ta = a.closedAt ? new Date(a.closedAt).getTime() : 0
    const tb = b.closedAt ? new Date(b.closedAt).getTime() : 0
    return chronological ? ta - tb : tb - ta
  })

  const data = sorted.map((t, i) => ({
    ...t,
    index: i + 1,
    displayPnl: Number(t.netPnl ?? t.pnl ?? 0),
  }))

  return (
    <ResponsiveContainer width="100%" height={280}>
      <BarChart data={data} margin={{ top: 10, right: 16, bottom: 0, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
        <XAxis
          dataKey="index"
          stroke="#64748b"
          fontSize={11}
          tickLine={false}
          label={{ value: 'Trade #', position: 'insideBottom', offset: -2, fill: '#64748b', fontSize: 11 }}
        />
        <YAxis
          stroke="#64748b"
          fontSize={11}
          tickLine={false}
          tickFormatter={(v: number) => `$${v >= 0 ? v : v}`}
        />
        <Tooltip content={<TooltipBox />} cursor={{ fill: 'rgba(148, 163, 184, 0.1)' }} />
        <ReferenceLine y={0} stroke="#94a3b8" />
        <Bar dataKey="displayPnl" radius={[2, 2, 0, 0]}>
          {data.map((row, i) => (
            <Cell key={i} fill={row.displayPnl >= 0 ? '#10b981' : '#ef4444'} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
