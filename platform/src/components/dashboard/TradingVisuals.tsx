'use client'

import { useMemo } from 'react'

interface Trade {
  id: string
  symbol: string | null
  side: string | null
  quantity: number | null
  netPnl: number | null
  openedAt: string | null
  closedAt: string | null
  durationSeconds: number | null
  createdAt: string
}

interface Props {
  trades: Trade[]
  accountSize: number

  cycleStartDt?: string | null
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function HotZonesHeatmap({ trades }: { trades: Trade[] }) {
  const cells = useMemo(() => {

    const grid: Array<Array<{ pnl: number; count: number }>> = Array.from({ length: 7 }, () =>
      Array.from({ length: 24 }, () => ({ pnl: 0, count: 0 })),
    )
    for (const t of trades) {
      if (!t.closedAt || t.netPnl == null) continue
      const d = new Date(t.closedAt)
      if (isNaN(d.getTime())) continue
      const wd = d.getDay()
      const hr = d.getHours()
      grid[wd][hr].pnl += Number(t.netPnl) || 0
      grid[wd][hr].count += 1
    }
    return grid
  }, [trades])

  const maxAbs = useMemo(() => {
    let m = 0
    for (const row of cells) for (const c of row) m = Math.max(m, Math.abs(c.pnl))
    return m || 1
  }, [cells])

  const totalTrades = useMemo(
    () => cells.reduce((acc, row) => acc + row.reduce((a, c) => a + c.count, 0), 0),
    [cells],
  )

  return (
    <div className="glass-strong rounded-2xl p-6 lg:p-8 relative overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-br from-red-500/[0.03] via-transparent to-emerald-500/[0.03] pointer-events-none" />
      <div className="relative">
        <div className="flex items-center justify-between mb-5">
          <div>
            <div className="text-[10px] font-bold tracking-[0.18em] text-slate-500 uppercase">When you're hot</div>
            <h3 className="text-lg lg:text-xl font-black text-slate-900 dark:text-slate-100">
              Hour × Day P&amp;L Heat Map
            </h3>
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-500 dark:text-slate-400">{totalTrades.toLocaleString()} trades</div>
            <div className="text-[10px] text-slate-400 dark:text-slate-500">in your local time</div>
          </div>
        </div>

        {totalTrades === 0 ? (
          <div className="text-sm text-slate-500 dark:text-slate-400 py-12 text-center">
            Start trading to light this up.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto -mx-2 px-2">
              <div className="inline-block min-w-full">
                <div className="grid gap-[3px]" style={{ gridTemplateColumns: 'auto repeat(24, minmax(18px, 1fr))' }}>
                  <div />
                  {Array.from({ length: 24 }, (_, h) => (
                    <div key={h} className="text-[9px] text-center font-mono text-slate-400 dark:text-slate-500 tabular-nums">
                      {h % 3 === 0 ? h : ''}
                    </div>
                  ))}
                  {WEEKDAYS.map((wd, wdi) => (
                    <ContiguousRow key={wd} label={wd} row={cells[wdi]} maxAbs={maxAbs} />
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-center gap-2 mt-4 text-[10px] text-slate-500 dark:text-slate-400">
              <span>− Loss</span>
              <div className="flex gap-px">
                {[1, 0.6, 0.3, 0.1].map((i, idx) => (
                  <div key={`l${idx}`} className="w-3 h-3 rounded-sm" style={{
                    background: `rgba(239, 68, 68, ${i})`,
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.1)',
                  }} />
                ))}
                <div className="w-3 h-3 rounded-sm bg-slate-200 dark:bg-slate-800 mx-1" />
                {[0.1, 0.3, 0.6, 1].map((i, idx) => (
                  <div key={`g${idx}`} className="w-3 h-3 rounded-sm" style={{
                    background: `rgba(16, 185, 129, ${i})`,
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.1)',
                  }} />
                ))}
              </div>
              <span>+ Win</span>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function ContiguousRow({ label, row, maxAbs }: {
  label: string
  row: Array<{ pnl: number; count: number }>
  maxAbs: number
}) {
  return (
    <>
      <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 pr-2 flex items-center justify-end">
        {label}
      </div>
      {row.map((cell, h) => {
        const ratio = Math.min(1, Math.abs(cell.pnl) / maxAbs)
        const bg = cell.count === 0
          ? 'rgba(148,163,184,0.06)'
          : cell.pnl >= 0
          ? `rgba(16, 185, 129, ${Math.max(0.08, ratio)})`
          : `rgba(239, 68, 68, ${Math.max(0.08, ratio)})`
        return (
          <div
            key={h}
            className="aspect-square rounded-sm transition-all duration-200 hover:scale-150 hover:z-10 hover:ring-2 hover:ring-white/30 cursor-default relative group"
            style={{
              background: bg,
              boxShadow: cell.count > 0 ? 'inset 0 1px 0 rgba(255,255,255,0.1), 0 1px 2px rgba(0,0,0,0.1)' : undefined,
            }}
            title={cell.count === 0 ? '' : `${cell.count} trade${cell.count === 1 ? '' : 's'} · $${cell.pnl.toFixed(2)}`}
          />
        )
      })}
    </>
  )
}

function Symbol3DBars({ trades }: { trades: Trade[] }) {
  const data = useMemo(() => {
    const bySymbol = new Map<string, { trades: number; wins: number; netPnl: number }>()
    for (const t of trades) {
      const sym = (t.symbol || '?').toUpperCase()
      const cur = bySymbol.get(sym) || { trades: 0, wins: 0, netPnl: 0 }
      cur.trades += 1
      if ((t.netPnl ?? 0) > 0) cur.wins += 1
      cur.netPnl += Number(t.netPnl) || 0
      bySymbol.set(sym, cur)
    }
    return Array.from(bySymbol.entries())
      .map(([symbol, v]) => ({
        symbol,
        trades: v.trades,
        winRate: v.trades > 0 ? (v.wins / v.trades) * 100 : 0,
        netPnl: v.netPnl,
      }))
      .sort((a, b) => Math.abs(b.netPnl) - Math.abs(a.netPnl))
      .slice(0, 10)
  }, [trades])

  const maxAbs = useMemo(
    () => Math.max(...data.map(d => Math.abs(d.netPnl)), 1),
    [data],
  )

  return (
    <div className="glass-strong rounded-2xl p-6 lg:p-8 relative overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-tr from-purple-500/[0.04] via-transparent to-amber-500/[0.04] pointer-events-none" />
      <div className="relative">
        <div className="flex items-center justify-between mb-5">
          <div>
            <div className="text-[10px] font-bold tracking-[0.18em] text-slate-500 uppercase">By instrument</div>
            <h3 className="text-lg lg:text-xl font-black text-slate-900 dark:text-slate-100">
              Symbol Performance
            </h3>
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-500 dark:text-slate-400">Top 10 by |P&amp;L|</div>
          </div>
        </div>

        {data.length === 0 ? (
          <div className="text-sm text-slate-500 dark:text-slate-400 py-12 text-center">
            No closed trades yet.
          </div>
        ) : (
          <div className="h-72 flex items-end gap-3 px-2" style={{ perspective: '900px' }}>
            {data.map((d) => {
              const heightPct = (Math.abs(d.netPnl) / maxAbs) * 100
              const positive = d.netPnl >= 0
              const color = positive ? '16, 185, 129' : '239, 68, 68'
              return (
                <div key={d.symbol} className="flex-1 flex flex-col items-center justify-end h-full min-w-0">
                  <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mb-1 tabular-nums whitespace-nowrap">
                    {positive ? '+' : '−'}${Math.abs(d.netPnl).toLocaleString('en-US', { maximumFractionDigits: 0 })}
                  </div>
                  <div className="w-full relative" style={{
                    height: `${Math.max(4, heightPct)}%`,
                    transformStyle: 'preserve-3d',
                    transform: 'rotateX(8deg) rotateY(-12deg)',
                    transition: 'transform 0.4s ease',
                  }}>
                    { }
                    <div
                      className="absolute inset-0 rounded-t-md"
                      style={{
                        background: `linear-gradient(180deg, rgba(${color},0.95) 0%, rgba(${color},0.55) 100%)`,
                        boxShadow: `0 0 18px rgba(${color},0.45), inset 0 1px 0 rgba(255,255,255,0.25)`,
                      }}
                    />
                    { }
                    <div
                      className="absolute left-0 right-0 top-0 h-2"
                      style={{
                        background: `rgba(${color},1)`,
                        transform: 'rotateX(90deg) translateY(-50%)',
                        transformOrigin: 'top',
                        boxShadow: `0 0 8px rgba(${color},0.6)`,
                      }}
                    />
                    { }
                    <div
                      className="absolute top-0 bottom-0 right-0 w-1.5"
                      style={{
                        background: `rgba(${color},0.55)`,
                        transform: 'rotateY(90deg) translateX(50%)',
                        transformOrigin: 'right',
                      }}
                    />
                  </div>
                  <div className="mt-2 flex flex-col items-center text-center w-full">
                    <div className="text-xs font-mono font-bold text-slate-700 dark:text-slate-200 truncate w-full">{d.symbol}</div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {d.trades}t · {d.winRate.toFixed(0)}%
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function StreakStrip({ trades }: { trades: Trade[] }) {
  const stats = useMemo(() => {

    const closed = trades
      .filter(t => t.closedAt && t.netPnl != null)
      .sort((a, b) => new Date(a.closedAt!).getTime() - new Date(b.closedAt!).getTime())

    let curWinStreak = 0
    let curLossStreak = 0
    let maxWinStreak = 0
    let maxLossStreak = 0
    let totalDurationSec = 0
    let durationCount = 0

    for (const t of closed) {
      const w = (t.netPnl ?? 0) > 0
      const l = (t.netPnl ?? 0) < 0
      if (w) { curWinStreak += 1; curLossStreak = 0; if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak }
      else if (l) { curLossStreak += 1; curWinStreak = 0; if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak }

      if (t.durationSeconds != null && Number.isFinite(t.durationSeconds)) {
        totalDurationSec += t.durationSeconds
        durationCount += 1
      }
    }

    const lastTrade = closed[closed.length - 1]
    const currentLabel = !lastTrade
      ? ''
      : (lastTrade.netPnl ?? 0) > 0 ? `${curWinStreak}W` :
        (lastTrade.netPnl ?? 0) < 0 ? `${curLossStreak}L` : '—'

    const avgHoldSec = durationCount > 0 ? totalDurationSec / durationCount : 0
    return {
      current: currentLabel,
      currentTone: !lastTrade ? 'neutral' : (lastTrade.netPnl ?? 0) > 0 ? 'win' : (lastTrade.netPnl ?? 0) < 0 ? 'loss' : 'neutral',
      maxWinStreak,
      maxLossStreak,
      avgHoldSec,
      totalClosed: closed.length,
    }
  }, [trades])

  const formatHold = (sec: number) => {
    if (sec < 60) return `${sec.toFixed(0)}s`
    if (sec < 3600) return `${(sec / 60).toFixed(1)}m`
    if (sec < 86400) return `${(sec / 3600).toFixed(1)}h`
    return `${(sec / 86400).toFixed(1)}d`
  }

  const Tile = ({ label, value, tone, sub }: { label: string; value: string; tone: 'win' | 'loss' | 'neutral'; sub?: string }) => {
    const gradient =
      tone === 'win'  ? 'from-emerald-500/30 via-emerald-500/10 to-transparent' :
      tone === 'loss' ? 'from-red-500/30 via-red-500/10 to-transparent'         :
                        'from-slate-500/15 via-slate-500/5 to-transparent'
    const text =
      tone === 'win'  ? 'text-emerald-500' :
      tone === 'loss' ? 'text-red-500' :
                        'text-slate-700 dark:text-slate-200'
    return (
      <div className={`relative overflow-hidden rounded-2xl glass-strong p-5 group hover:scale-[1.02] transition-transform`}>
        <div className={`absolute inset-0 bg-gradient-to-br ${gradient} pointer-events-none`} />
        <div className="relative">
          <div className="text-[10px] font-bold tracking-[0.18em] text-slate-500 uppercase mb-2">{label}</div>
          <div className={`text-4xl font-black tabular-nums ${text}`} style={{
            textShadow: tone === 'win' ? '0 0 24px rgba(16,185,129,0.35)' : tone === 'loss' ? '0 0 24px rgba(239,68,68,0.35)' : undefined,
          }}>{value}</div>
          {sub && <div className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">{sub}</div>}
        </div>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-4">
      <Tile label="Current streak" value={stats.current || '—'} tone={stats.currentTone as any}
        sub={stats.totalClosed > 0 ? `out of ${stats.totalClosed} closed` : 'No trades yet'} />
      <Tile label="Longest win streak" value={stats.maxWinStreak > 0 ? `${stats.maxWinStreak}` : '—'} tone="win" sub="consecutive wins" />
      <Tile label="Longest loss streak" value={stats.maxLossStreak > 0 ? `${stats.maxLossStreak}` : '—'} tone="loss" sub="consecutive losses" />
      <Tile label="Avg hold time" value={stats.avgHoldSec > 0 ? formatHold(stats.avgHoldSec) : '—'} tone="neutral" sub="per closed trade" />
    </div>
  )
}

function EquityCurve3D({ trades, accountSize, cycleStartDt }: { trades: Trade[]; accountSize: number; cycleStartDt?: string | null }) {
  const series = useMemo(() => {
    const closed = trades
      .filter(t => t.closedAt && t.netPnl != null)
      .sort((a, b) => new Date(a.closedAt!).getTime() - new Date(b.closedAt!).getTime())
    let cum = 0
    return closed.map((t) => {
      cum += Number(t.netPnl) || 0
      return { t: new Date(t.closedAt!).getTime(), pnl: cum }
    })
  }, [trades])

  const cycleAnchorMs = cycleStartDt ? new Date(cycleStartDt).getTime() : null
  const cycleDd = useMemo(() => {

    const scopedTrades = trades
      .filter(t => t.closedAt && t.netPnl != null)
      .filter(t => cycleAnchorMs == null || !Number.isFinite(cycleAnchorMs)
        || new Date(t.closedAt!).getTime() >= cycleAnchorMs)
      .sort((a, b) => new Date(a.closedAt!).getTime() - new Date(b.closedAt!).getTime())
    let cum = 0, runPeak = 0, maxDd = 0
    for (const t of scopedTrades) {
      cum += Number(t.netPnl) || 0
      if (cum > runPeak) runPeak = cum
      const d = runPeak - cum
      if (d > maxDd) maxDd = d
    }
    return maxDd
  }, [trades, cycleAnchorMs])
  const ddIsCycleScoped = cycleAnchorMs != null && Number.isFinite(cycleAnchorMs)

  const { path, fillPath, max, min, last, peak } = useMemo(() => {
    if (series.length === 0) {
      return { path: '', fillPath: '', max: 0, min: 0, last: 0, peak: 0 }
    }
    const W = 800
    const H = 200
    const xs = series.map(s => s.t)
    const ys = series.map(s => s.pnl)
    const xMin = Math.min(...xs)
    const xMax = Math.max(...xs)
    const yMin = Math.min(0, ...ys)
    const yMax = Math.max(0, ...ys)
    const xSpan = xMax - xMin || 1
    const ySpan = yMax - yMin || 1
    const toX = (t: number) => ((t - xMin) / xSpan) * W
    const toY = (y: number) => H - ((y - yMin) / ySpan) * H
    const path = series.map((s, i) => `${i === 0 ? 'M' : 'L'} ${toX(s.t).toFixed(1)} ${toY(s.pnl).toFixed(1)}`).join(' ')
    const fillPath = `${path} L ${W} ${toY(0).toFixed(1)} L 0 ${toY(0).toFixed(1)} Z`

    let runPeak = -Infinity
    for (const s of series) {
      if (s.pnl > runPeak) runPeak = s.pnl
    }
    return {
      path,
      fillPath,
      max: yMax,
      min: yMin,
      last: ys[ys.length - 1],
      peak: runPeak,
    }
  }, [series])

  const positive = last >= 0
  return (
    <div className="glass-strong rounded-2xl p-6 lg:p-8 relative overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-br from-indigo-500/[0.05] via-transparent to-emerald-500/[0.05] pointer-events-none" />
      <div className="relative">
        <div className="flex items-start justify-between mb-5 gap-4 flex-wrap">
          <div>
            <div className="text-[10px] font-bold tracking-[0.18em] text-slate-500 uppercase">Cumulative net P&amp;L</div>
            <h3 className="text-lg lg:text-xl font-black text-slate-900 dark:text-slate-100">
              Equity Curve
            </h3>
          </div>
          <div className="grid grid-cols-3 gap-3 text-right">
            <div>
              <div className="text-[9px] uppercase tracking-wider text-slate-400">Current</div>
              <div className={`text-base font-bold tabular-nums ${positive ? 'text-emerald-500' : 'text-red-500'}`}>
                {positive ? '+' : '−'}${Math.abs(last).toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </div>
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-wider text-slate-400">Peak</div>
              <div className="text-base font-bold tabular-nums text-emerald-500">
                +${Math.max(0, peak).toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </div>
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-wider text-slate-400">
                Max DD{ddIsCycleScoped ? '' : ' · lifetime'}
              </div>
              <div className="text-base font-bold tabular-nums text-red-500">
                ${cycleDd.toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </div>
            </div>
          </div>
        </div>

        {series.length === 0 ? (
          <div className="text-sm text-slate-500 dark:text-slate-400 py-12 text-center">
            No closed trades yet — the curve lights up after your first close.
          </div>
        ) : (
          <div className="relative" style={{ perspective: '1200px' }}>
            <svg
              viewBox="0 0 800 200"
              className="w-full h-48 lg:h-64"
              preserveAspectRatio="none"
              style={{
                transformStyle: 'preserve-3d',
                transform: 'rotateX(14deg)',
                filter: 'drop-shadow(0 12px 24px rgba(0,0,0,0.25))',
              }}
            >
              <defs>
                <linearGradient id="eq-fill-pos" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="rgba(16,185,129,0.45)" />
                  <stop offset="100%" stopColor="rgba(16,185,129,0)" />
                </linearGradient>
                <linearGradient id="eq-fill-neg" x1="0" y1="1" x2="0" y2="0">
                  <stop offset="0%" stopColor="rgba(239,68,68,0.45)" />
                  <stop offset="100%" stopColor="rgba(239,68,68,0)" />
                </linearGradient>
                <linearGradient id="eq-stroke" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#DC143C" />
                  <stop offset="50%" stopColor={positive ? '#10B981' : '#EF4444'} />
                  <stop offset="100%" stopColor={positive ? '#10B981' : '#EF4444'} />
                </linearGradient>
                <filter id="eq-glow">
                  <feGaussianBlur stdDeviation="3" result="b" />
                  <feMerge>
                    <feMergeNode in="b" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>
              <path d={fillPath} fill={positive ? 'url(#eq-fill-pos)' : 'url(#eq-fill-neg)'} />
              <path d={path} fill="none" stroke="url(#eq-stroke)" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" filter="url(#eq-glow)" />
            </svg>
            <div className="absolute inset-x-0 bottom-0 text-[10px] text-slate-400 dark:text-slate-500 flex justify-between px-1">
              <span>{new Date(series[0].t).toLocaleDateString()}</span>
              <span>{new Date(series[series.length - 1].t).toLocaleDateString()}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default function TradingVisuals({ trades, accountSize, cycleStartDt }: Props) {
  if (!trades || trades.length === 0) {
    return null
  }

  return (
    <div className="space-y-4 lg:space-y-5">
      <StreakStrip trades={trades} />
      <EquityCurve3D trades={trades} accountSize={accountSize} cycleStartDt={cycleStartDt} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-5">
        <HotZonesHeatmap trades={trades} />
        <Symbol3DBars trades={trades} />
      </div>
    </div>
  )
}
