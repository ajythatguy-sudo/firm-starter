'use client'

import { useEffect, useState } from 'react'

interface Totals {
  ok: boolean
  totalAccounts: number
  byStatus: Record<string, number>
  byType: Record<string, number>
  totalFundingUsd: number
  inResetWindow: number
  stuckBatches: number
  lifecycle24h: Record<string, number>
}

export default function TradeseaKpiStrip({ onOpenPanel }: { onOpenPanel?: () => void }) {
  const [totals, setTotals] = useState<Totals | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/admin/tradesea/totals')
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return
        if (j.ok) setTotals(j)
        else setError(j.error || 'Failed to load Tradesea totals')
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err?.message || 'Failed')
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  if (loading) {
    return (
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-4 text-xs text-zinc-500">
        Loading Tradesea breakdown…
      </div>
    )
  }
  if (error || !totals) {
    return (
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-4 text-xs text-zinc-400">
        Tradesea breakdown unavailable{error ? ` — ${error}` : ''}
      </div>
    )
  }

  const active = totals.byStatus.active || 0
  const passed = totals.byStatus.passed || 0
  const awaiting = totals.byStatus.awaiting_activation || 0
  const failed = totals.byStatus.failed || 0
  const disabled = totals.byStatus.disabled || 0
  const evalCount = totals.byType.evaluation || 0
  const fundedCount = totals.byType.funded || 0
  const passes24h = totals.lifecycle24h.eval_passed || 0
  const fails24h = totals.lifecycle24h.eval_failed || 0
  const breaches24h = totals.lifecycle24h.funded_breached || 0

  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
      <div className="flex items-center justify-between px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/50">
        <div>
          <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Tradesea (Rithmic)</h3>
          <p className="text-xs text-zinc-500 mt-0.5">
            {totals.totalAccounts} accounts · {evalCount} eval · {fundedCount} funded
          </p>
        </div>
        {onOpenPanel && (
          <button
            onClick={onOpenPanel}
            className="text-xs text-red-400 hover:text-red-300 font-medium"
          >
            Open panel →
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 p-4">
        <Tile
          label="Active"
          value={active.toString()}
          sub={`${passed} passed · ${awaiting} awaiting activation`}
        />
        <Tile
          label="Tradesea funding"
          value={`$${(totals.totalFundingUsd / 1000).toFixed(0)}K`}
          sub="Active + passed + awaiting"
          color="brand"
        />
        <Tile
          label="In 72h reset window"
          value={totals.inResetWindow.toString()}
          color={totals.inResetWindow > 0 ? 'amber' : undefined}
          sub={`${failed} failed total · ${disabled} disabled`}
        />
        <Tile
          label="Stuck batches"
          value={totals.stuckBatches.toString()}
          color={totals.stuckBatches > 0 ? 'red' : 'green'}
          sub="Submitted > 10 min ago"
        />
        <Tile
          label="Lifecycle events 24h"
          value={(passes24h + fails24h + breaches24h).toString()}
          sub={`${passes24h} passed · ${fails24h} failed · ${breaches24h} breached`}
        />
      </div>
    </div>
  )
}

function Tile({
  label,
  value,
  sub,
  color,
}: {
  label: string
  value: string
  sub?: string
  color?: 'brand' | 'amber' | 'red' | 'green'
}) {
  const cls =
    color === 'brand' ? 'text-red-400' :
    color === 'amber' ? 'text-amber-400' :
    color === 'red' ? 'text-red-400' :
    color === 'green' ? 'text-emerald-400' :
    'text-white'
  return (
    <div className="bg-zinc-900/60 border border-zinc-800 rounded-lg p-3">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`text-xl font-black tabular-nums mt-1 ${cls}`}>{value}</div>
      {sub && <div className="text-xs text-zinc-500 mt-1 truncate">{sub}</div>}
    </div>
  )
}
