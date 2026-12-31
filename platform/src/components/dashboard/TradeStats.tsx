'use client'

import { computeStats, formatPnl, formatDuration, type TradeRow } from '@/lib/trade-stats'

interface Props {
  trades: TradeRow[]

  cycleStartDt?: string | null

  drawdownLimit?: number
}

function StatCell({
  label, value, sublabel, valueClass = 'text-slate-900',
}: {
  label: string
  value: string
  sublabel?: string
  valueClass?: string
}) {
  return (
    <div className="px-4 py-3 bg-white rounded-lg border border-slate-100">
      <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">{label}</div>
      <div className={`mt-1 font-mono text-base font-bold tabular-nums ${valueClass}`}>{value}</div>
      {sublabel && <div className="text-[10px] text-slate-400 mt-0.5 font-normal">{sublabel}</div>}
    </div>
  )
}

export default function TradeStats({ trades, cycleStartDt, drawdownLimit }: Props) {
  const s = computeStats(trades)

  if (s.totalTrades === 0) {
    return (
      <div className="bg-slate-50 rounded-lg border border-slate-200 p-6 text-center text-sm text-slate-500">
        No trades yet. Stats appear once you close your first position.
      </div>
    )
  }

  const cycleAnchorMs = cycleStartDt ? new Date(cycleStartDt).getTime() : null
  const cycleTrades = cycleAnchorMs != null && Number.isFinite(cycleAnchorMs)
    ? trades.filter(t => {
        const closed = t.closedAt ? new Date(t.closedAt).getTime() : null
        return closed != null && closed >= cycleAnchorMs
      })
    : trades
  const cs = computeStats(cycleTrades)
  let worstMae: number | null = null
  for (const t of cycleTrades) {
    if (typeof t.maxAdverseExcursion === 'number') {
      if (worstMae == null || t.maxAdverseExcursion < worstMae) worstMae = t.maxAdverseExcursion
    }
  }
  const cycleScopeLabel = cycleStartDt ? 'This cycle' : 'Lifetime'
  const cycleSubLabel = cycleStartDt
    ? `Since ${new Date(cycleStartDt).toLocaleDateString()}`
    : 'No prior payout'

  const worstMaeMagnitude = worstMae != null ? Math.abs(worstMae) : null
  const singleTradePct = (worstMaeMagnitude != null && drawdownLimit && drawdownLimit > 0)
    ? (worstMaeMagnitude / drawdownLimit) * 100
    : null

  const singleTradeColor = singleTradePct == null
    ? 'text-slate-900'
    : singleTradePct >= 50 ? 'text-red-600'
    : singleTradePct >= 35 ? 'text-amber-600'
    : 'text-slate-900'

  const winRateColor = s.winRate >= 60 ? 'text-emerald-600' : s.winRate >= 50 ? 'text-blue-600' : 'text-amber-600'
  const profitColor = s.totalPnl >= 0 ? 'text-emerald-600' : 'text-red-600'
  const pfDisplay = s.profitFactor == null ? '∞' : s.profitFactor.toFixed(2)
  const pfColor = s.profitFactor == null
    ? 'text-emerald-600'
    : s.profitFactor >= 2 ? 'text-emerald-600'
    : s.profitFactor >= 1.25 ? 'text-blue-600'
    : s.profitFactor >= 1 ? 'text-amber-600' : 'text-red-600'
  const expectancyColor = s.expectancy >= 0 ? 'text-emerald-600' : 'text-red-600'
  const streakColor = s.currentStreak >= 0 ? 'text-emerald-600' : 'text-red-600'
  const streakLabel = s.currentStreak >= 0
    ? `${s.currentStreak} W in a row`
    : `${Math.abs(s.currentStreak)} L in a row`

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
      <StatCell
        label="Lifetime P&L"
        value={formatPnl(s.totalPnl)}
        sublabel={`${s.totalTrades} trades`}
        valueClass={profitColor}
      />
      <StatCell
        label="Win Rate"
        value={`${s.winRate.toFixed(1)}%`}
        sublabel={`${s.winners}W / ${s.losers}L${s.breakeven > 0 ? ` / ${s.breakeven}BE` : ''}`}
        valueClass={winRateColor}
      />
      <StatCell
        label="Profit Factor"
        value={pfDisplay}
        sublabel={`${formatPnl(s.grossWin)} / ${formatPnl(s.grossLoss)}`}
        valueClass={pfColor}
      />
      <StatCell
        label="Expectancy"
        value={formatPnl(s.expectancy)}
        sublabel="Per trade"
        valueClass={expectancyColor}
      />
      <StatCell
        label="Avg Win"
        value={formatPnl(s.avgWin)}
        sublabel={`Best ${formatPnl(s.bestTrade)}`}
        valueClass="text-emerald-600"
      />
      <StatCell
        label="Avg Loss"
        value={formatPnl(s.avgLoss)}
        sublabel={`Worst ${formatPnl(s.worstTrade)}`}
        valueClass="text-red-600"
      />
      <StatCell
        label="Avg Trade"
        value={formatPnl(s.avgTrade)}
        sublabel={s.netCommission > 0 ? `Comm ${formatPnl(-s.netCommission).replace('+', '')}` : undefined}
        valueClass={s.avgTrade >= 0 ? 'text-emerald-600' : 'text-red-600'}
      />
      <StatCell
        label="Win Streak"
        value={`${s.longestWinStreak}`}
        sublabel="Longest"
        valueClass="text-emerald-600"
      />
      <StatCell
        label="Loss Streak"
        value={`${s.longestLossStreak}`}
        sublabel="Longest"
        valueClass="text-red-600"
      />
      <StatCell
        label="Current"
        value={streakLabel}
        valueClass={streakColor}
      />
      <StatCell
        label="Avg Hold"
        value={formatDuration(s.avgDurationSeconds)}
        sublabel="Per trade"
      />
      <StatCell
        label="Max DD"
        value={formatPnl(-cs.maxDrawdownDollars).replace('+', '')}
        sublabel={`${cycleScopeLabel} · ${cycleSubLabel}`}
        valueClass="text-red-600"
      />
      <StatCell
        label="Worst Trade MAE"
        value={worstMae != null ? formatPnl(worstMae) : '—'}
        sublabel={cycleStartDt ? 'This cycle · single trade' : 'Lifetime · single trade'}
        valueClass="text-red-600"
      />
      {drawdownLimit && drawdownLimit > 0 && (
        <StatCell
          label="Single-trade risk"
          value={singleTradePct != null ? `${singleTradePct.toFixed(0)}%` : '—'}
          sublabel={
            worstMaeMagnitude != null
              ? `$${worstMaeMagnitude.toLocaleString(undefined, { maximumFractionDigits: 0 })} of $${drawdownLimit.toLocaleString()} limit`
              : `Limit $${drawdownLimit.toLocaleString()}`
          }
          valueClass={singleTradeColor}
        />
      )}
      {s.avgMfe != null && (
        <StatCell
          label="Avg MFE"
          value={formatPnl(s.avgMfe)}
          sublabel="Best unrealized"
          valueClass="text-emerald-600"
        />
      )}
      {s.avgMae != null && (
        <StatCell
          label="Avg MAE"
          value={formatPnl(s.avgMae)}
          sublabel="Worst unrealized"
          valueClass="text-red-600"
        />
      )}
    </div>
  )
}
