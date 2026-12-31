'use client'

import {
  ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine, Legend,
} from 'recharts'
import { buildCumulativePnlCurve, type TradeRow } from '@/lib/trade-stats'

export interface DailySnapshot {
  id?: string
  accountId?: string
  date: string
  balance: number
  equity: number
  pnl?: number
  highWaterMark?: number
  drawdown?: number
  tradesToday?: number
}

interface Props {
  snapshots: DailySnapshot[]
  trades?: TradeRow[]
  initialBalance: number
  profitTarget: number
  maxDrawdown: number
  accountType: string

  accent?: 'blue' | 'crimson'
}

const ACCENTS = {
  blue: { line: '#3b82f6', glow: '#3b82f6' },
  crimson: { line: '#DC143C', glow: '#ff2d55' },
} as const

const currency = (val: number) =>
  `$${Math.round(val).toLocaleString('en-US')}`

const currencyFull = (val: number) =>
  `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const dateShort = (d: string) => {
  const dt = new Date(d.length <= 10 ? d + 'T00:00:00' : d)
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

const dateTimeShort = (iso: string) => {
  const dt = new Date(iso)
  return dt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function GlassTooltip({ title, rows }: { title: string; rows: { label: string; value: string; tone?: 'pos' | 'neg' | 'mute' }[] }) {
  return (
    <div className="min-w-[160px] rounded-xl border border-white/10 bg-slate-900/90 backdrop-blur-md px-3.5 py-2.5 shadow-[0_8px_30px_rgba(0,0,0,0.4)] text-xs ring-1 ring-black/5">
      <div className="flex items-center gap-1.5 mb-2">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#DC143C] shadow-[0_0_6px_#DC143C]" />
        <span className="font-semibold text-slate-100 tracking-wide">{title}</span>
      </div>
      <div className="space-y-1">
        {rows.map((r, i) => (
          <div key={i} className="flex justify-between gap-5">
            <span className="text-slate-400">{r.label}</span>
            <span className={`font-mono font-semibold tabular-nums ${
              r.tone === 'pos' ? 'text-emerald-400' : r.tone === 'neg' ? 'text-[#ff5a76]' : 'text-slate-100'
            }`}>{r.value}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function SnapshotTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null
  const row = payload[0]?.payload as DailySnapshot
  const rows: { label: string; value: string; tone?: 'pos' | 'neg' | 'mute' }[] = [
    { label: 'Balance', value: currencyFull(row.balance) },
    { label: 'Equity', value: currencyFull(row.equity) },
  ]
  if (typeof row.pnl === 'number') {
    rows.push({ label: 'Daily P&L', value: `${row.pnl >= 0 ? '+' : ''}${currencyFull(row.pnl)}`, tone: row.pnl >= 0 ? 'pos' : 'neg' })
  }
  if (typeof row.drawdown === 'number' && row.drawdown > 0) {
    rows.push({ label: 'Drawdown', value: `-${currencyFull(row.drawdown)}`, tone: 'neg' })
  }
  return <GlassTooltip title={dateShort(String(label))} rows={rows} />
}

function CurveTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null
  const row = payload[0]?.payload
  const rows: { label: string; value: string; tone?: 'pos' | 'neg' | 'mute' }[] = [
    { label: 'Balance', value: currencyFull(row.balance) },
    { label: 'Cum. P&L', value: `${row.cumPnl >= 0 ? '+' : ''}${currencyFull(row.cumPnl)}`, tone: row.cumPnl >= 0 ? 'pos' : 'neg' },
  ]
  if (row.symbol) {
    rows.push({ label: 'Trade', value: `#${row.tradeIndex} ${row.symbol}`, tone: 'mute' })
  }
  return <GlassTooltip title={dateTimeShort(row.time)} rows={rows} />
}

function ChartDefs({ id, color, glow }: { id: string; color: string; glow: string }) {
  return (
    <defs>
      <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={color} stopOpacity={0.38} />
        <stop offset="45%" stopColor={color} stopOpacity={0.14} />
        <stop offset="100%" stopColor={color} stopOpacity={0} />
      </linearGradient>
      { }
      <filter id={`${id}-glow`} x="-30%" y="-60%" width="160%" height="220%">
        <feDropShadow dx="0" dy="0" stdDeviation="4" floodColor={glow} floodOpacity="0.55" />
      </filter>
      { }
      <filter id={`${id}-dotglow`} x="-150%" y="-150%" width="400%" height="400%">
        <feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor={glow} floodOpacity="0.9" />
      </filter>
    </defs>
  )
}

function GlowDot(idBase: string, color: string) {
  return (props: any) => {
    const { cx, cy } = props
    if (cx == null || cy == null) return null
    return (
      <g filter={`url(#${idBase}-dotglow)`}>
        <circle cx={cx} cy={cy} r={5.5} fill={color} />
        <circle cx={cx} cy={cy} r={2.5} fill="#fff" fillOpacity={0.9} />
      </g>
    )
  }
}

const GRID_STROKE = 'rgba(148,163,184,0.16)'
const AXIS_TICK = { fill: '#94a3b8', fontSize: 11 }

export default function EquityCurveChart({ snapshots, trades, initialBalance, profitTarget, maxDrawdown, accountType, accent = 'blue' }: Props) {
  const isEval = accountType === 'evaluation'
  const targetLine = initialBalance + profitTarget
  const drawdownFloor = initialBalance - maxDrawdown
  const palette = ACCENTS[accent]
  const balanceColor = palette.line

  const idBase = `eq-${accent}`

  const useTradeCurve = Array.isArray(trades) && trades.length > 0

  if (useTradeCurve) {
    const curve = buildCumulativePnlCurve(trades!, initialBalance)
    if (curve.length < 2) {
      return (
        <div className="h-[280px] flex items-center justify-center text-center px-4 text-sm text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200 dark:border-slate-700">
          Curve appears after your second closed trade — one trade is just a dot.
        </div>
      )
    }

    const trailing = !isEval
    let runningPeak = initialBalance
    let runningFloor = drawdownFloor
    const enriched = curve.map(p => {
      if (trailing && p.balance > runningPeak) {
        runningPeak = p.balance
        runningFloor = Math.max(runningFloor, p.balance - maxDrawdown)
      }
      return { ...p, drawdownFloor: runningFloor }
    })

    const yMin = Math.min(drawdownFloor, ...enriched.map(p => Math.min(p.balance, p.drawdownFloor))) - 200
    const yMax = Math.max(isEval ? targetLine : initialBalance, ...enriched.map(p => p.balance)) + 200

    return (
      <ResponsiveContainer width="100%" height={320}>
        <ComposedChart data={enriched} margin={{ top: 12, right: 16, bottom: 0, left: 8 }}>
          <ChartDefs id={idBase} color={balanceColor} glow={palette.glow} />
          <CartesianGrid strokeDasharray="2 6" stroke={GRID_STROKE} vertical={false} />
          <XAxis dataKey="time" stroke="transparent" tick={AXIS_TICK} fontSize={11} tickLine={false} axisLine={false} tickMargin={8} tickFormatter={dateShort} minTickGap={40} />
          <YAxis stroke="transparent" tick={AXIS_TICK} fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={currency} domain={[yMin, yMax]} />
          <Tooltip
            content={<CurveTooltip />}
            cursor={{ stroke: palette.glow, strokeWidth: 1, strokeDasharray: '4 4', strokeOpacity: 0.5 }}
            allowEscapeViewBox={{ x: true, y: true }}
            isAnimationActive={false}
            wrapperStyle={{ outline: 'none' }}
          />
          <Legend wrapperStyle={{ fontSize: 12, opacity: 0.85 }} iconType="plainline" />

          <ReferenceLine
            y={initialBalance}
            stroke="#94a3b8"
            strokeOpacity={0.5}
            strokeDasharray="3 5"
            label={{ value: `Start ${currency(initialBalance)}`, position: 'insideTopRight', fill: '#94a3b8', fontSize: 10 }}
          />
          {isEval ? (
            <>
              <ReferenceLine
                y={targetLine}
                stroke="#10b981"
                strokeOpacity={0.65}
                strokeDasharray="5 4"
                label={{ value: `Target ${currency(targetLine)}`, position: 'insideTopRight', fill: '#10b981', fontSize: 10, fontWeight: 600 }}
              />
              <ReferenceLine
                y={drawdownFloor}
                stroke="#ef4444"
                strokeOpacity={0.6}
                strokeDasharray="5 4"
                label={{ value: `Floor ${currency(drawdownFloor)}`, position: 'insideBottomRight', fill: '#ef4444', fontSize: 10, fontWeight: 600 }}
              />
            </>
          ) : (
            <Line
              type="stepAfter"
              dataKey="drawdownFloor"
              name="Trailing floor"
              stroke="#ef4444"
              strokeOpacity={0.55}
              strokeWidth={1.5}
              strokeDasharray="5 4"
              dot={false}
              activeDot={false}
              isAnimationActive={false}
            />
          )}

          <Area
            type="monotone"
            dataKey="balance"
            name="Balance"
            stroke={balanceColor}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill={`url(#${idBase}-fill)`}
            filter={`url(#${idBase}-glow)`}
            dot={false}
            activeDot={GlowDot(idBase, balanceColor)}
            isAnimationActive
            animationDuration={1100}
            animationEasing="ease-out"
          />
        </ComposedChart>
      </ResponsiveContainer>
    )
  }

  if (!snapshots || snapshots.length === 0) {
    return (
      <div className="h-[280px] flex items-center justify-center text-center px-4 text-sm text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200 dark:border-slate-700">
        Fresh cycle — your equity curve will plot as trades close.
      </div>
    )
  }

  const trailing = !isEval
  let runningPeak = initialBalance
  let runningFloor = drawdownFloor
  const data = [...snapshots]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(s => {
      if (trailing && s.balance > runningPeak) {
        runningPeak = s.balance
        runningFloor = Math.max(runningFloor, s.balance - maxDrawdown)
      }
      return { ...s, drawdownFloor: runningFloor }
    })

  const yMin = Math.min(drawdownFloor, ...data.map(d => Math.min(d.balance, d.equity, d.drawdownFloor))) - 200
  const yMax = Math.max(isEval ? targetLine : initialBalance, ...data.map(d => Math.max(d.balance, d.equity))) + 200

  return (
    <ResponsiveContainer width="100%" height={320}>
      <ComposedChart data={data} margin={{ top: 12, right: 16, bottom: 0, left: 8 }}>
        <ChartDefs id={idBase} color={balanceColor} glow={palette.glow} />
        <CartesianGrid strokeDasharray="2 6" stroke={GRID_STROKE} vertical={false} />
        <XAxis dataKey="date" stroke="transparent" tick={AXIS_TICK} fontSize={11} tickLine={false} axisLine={false} tickMargin={8} tickFormatter={dateShort} minTickGap={40} />
        <YAxis stroke="transparent" tick={AXIS_TICK} fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={currency} domain={[yMin, yMax]} />
        <Tooltip
          content={<SnapshotTooltip />}
          cursor={{ stroke: palette.glow, strokeWidth: 1, strokeDasharray: '4 4', strokeOpacity: 0.5 }}
          allowEscapeViewBox={{ x: true, y: true }}
          isAnimationActive={false}
          wrapperStyle={{ outline: 'none' }}
        />
        <Legend wrapperStyle={{ fontSize: 12, opacity: 0.85 }} iconType="plainline" />

        <ReferenceLine
          y={initialBalance}
          stroke="#94a3b8"
          strokeOpacity={0.5}
          strokeDasharray="3 5"
          label={{ value: `Start ${currency(initialBalance)}`, position: 'insideTopRight', fill: '#94a3b8', fontSize: 10 }}
        />
        {isEval ? (
          <>
            <ReferenceLine
              y={targetLine}
              stroke="#10b981"
              strokeOpacity={0.65}
              strokeDasharray="5 4"
              label={{ value: `Target ${currency(targetLine)}`, position: 'insideTopRight', fill: '#10b981', fontSize: 10, fontWeight: 600 }}
            />
            <ReferenceLine
              y={drawdownFloor}
              stroke="#ef4444"
              strokeOpacity={0.6}
              strokeDasharray="5 4"
              label={{ value: `Floor ${currency(drawdownFloor)}`, position: 'insideBottomRight', fill: '#ef4444', fontSize: 10, fontWeight: 600 }}
            />
          </>
        ) : (
          <Line
            type="stepAfter"
            dataKey="drawdownFloor"
            name="Trailing floor"
            stroke="#ef4444"
            strokeOpacity={0.55}
            strokeWidth={1.5}
            strokeDasharray="5 4"
            dot={false}
            activeDot={false}
            isAnimationActive={false}
          />
        )}

        <Area
          type="monotone"
          dataKey="balance"
          name="Balance"
          stroke={balanceColor}
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill={`url(#${idBase}-fill)`}
          filter={`url(#${idBase}-glow)`}
          dot={false}
          activeDot={GlowDot(idBase, balanceColor)}
          isAnimationActive
          animationDuration={1100}
          animationEasing="ease-out"
        />
        <Line
          type="monotone"
          dataKey="equity"
          name="Equity"
          stroke="#818cf8"
          strokeOpacity={0.7}
          strokeWidth={1.5}
          strokeDasharray="3 3"
          dot={false}
          isAnimationActive
          animationDuration={1100}
          animationEasing="ease-out"
        />
      </ComposedChart>
    </ResponsiveContainer>
  )
}
