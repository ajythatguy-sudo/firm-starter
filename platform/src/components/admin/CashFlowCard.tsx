'use client'

import { useCallback, useEffect, useState } from 'react'

interface PendingPayout {
  id: string
  email: string
  amountGrossUsd: number
  amountCashUsd: number
  status: string
  requestedAt: string | null
}

interface CashFlowReport {
  asOf: string
  mercuryBalanceUsd: number | null
  mercuryCurrentUsd: number | null
  incoming: { pendingSettlementUsd: number; pendingSettlementNetUsd: number; ordersCount: number; windowDays: number }
  outgoing: { pendingPayoutsGrossUsd: number; pendingPayoutsCashUsd: number; pendingCount: number }
  affiliateOwedUsd: number
  pendingPayouts: PendingPayout[]
  projectedCashUsd: number
}

interface SettlementHealthSummary {
  ok: boolean
  derived?: {
    impliedDeductionRatePct: number | null
    baselineRatePct: number
    inFlightGrossUsd: number | null
    inFlightExpectedNetUsd: number | null
  }
}

function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

export function CashFlowCard() {
  const [report, setReport] = useState<CashFlowReport | null>(null)
  const [settlement, setSettlement] = useState<SettlementHealthSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    Promise.all([
      fetch('/api/admin/cashflow').then(r => r.ok ? r.json() : Promise.reject(new Error(`cashflow HTTP ${r.status}`))),
      fetch('/api/admin/settlement-health').then(r => r.ok ? r.json() : null).catch(() => null),
    ])
      .then(([cash, settlementHealth]) => {
        if (cancelled) return
        setReport(cash)
        setSettlement(settlementHealth)
      })
      .catch(err => { if (!cancelled) setError(err?.message || 'Failed to load') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const cleanup = load()
    return cleanup
  }, [load])

  if (loading && !report) {
    return <div className="bg-zinc-900 border border-zinc-700/50 rounded-xl p-6 h-40 animate-pulse" />
  }
  if (error || !report) {
    return (
      <div className="bg-zinc-900 border border-zinc-700/50 rounded-xl p-6 flex items-center justify-between gap-3">
        <span className="text-sm text-zinc-300">
          {error ? `Failed to load cash flow: ${error}` : 'No cash-flow data.'}
        </span>
        <button
          type="button"
          onClick={() => load()}
          className="text-[11px] text-red-400 hover:text-red-300 shrink-0"
        >
          Retry
        </button>
      </div>
    )
  }

  const { outgoing, pendingPayouts } = report

  const currentVal = report.mercuryCurrentUsd ?? report.mercuryBalanceUsd
  const spendableVal = report.mercuryBalanceUsd
  const bothBalancesNull = report.mercuryCurrentUsd == null && report.mercuryBalanceUsd == null
  const inFlightGrossUsd = settlement?.ok && typeof settlement.derived?.inFlightGrossUsd === 'number'
    ? settlement.derived.inFlightGrossUsd
    : null
  const inFlightNetUsd = settlement?.ok && typeof settlement.derived?.inFlightExpectedNetUsd === 'number'
    ? settlement.derived.inFlightExpectedNetUsd
    : null
  const settlementRate = settlement?.derived?.impliedDeductionRatePct ?? settlement?.derived?.baselineRatePct ?? null
  const projectedCashUsd = inFlightNetUsd != null && currentVal != null
    ? currentVal + inFlightNetUsd - outgoing.pendingPayoutsCashUsd - report.affiliateOwedUsd
    : null
  const projectedPositive = projectedCashUsd != null && projectedCashUsd >= 0

  const PAYOUTS_VISIBLE = 8
  const visiblePayouts = pendingPayouts.slice(0, PAYOUTS_VISIBLE)
  const hiddenPayoutCount = pendingPayouts.length - visiblePayouts.length

  return (
    <div className="bg-zinc-900 border border-zinc-700/60 rounded-xl overflow-hidden">
      { }
      <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-zinc-700/50 bg-zinc-900">
        <div className="flex items-baseline gap-3 flex-wrap">
          <span className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">Cash Flow</span>
          <span className="text-[11px] text-zinc-400">
            as of {new Date(report.asOf).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
        <button
          type="button"
          onClick={() => load()}
          disabled={loading}
          className="text-[11px] text-zinc-300 hover:text-white disabled:opacity-50 disabled:cursor-default flex items-center gap-1.5"
          aria-label="Refresh cash flow"
        >
          <svg
            className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
            fill="none" stroke="currentColor" viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Refresh
        </button>
      </div>

      { }
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x divide-zinc-700/50">
        { }
        <div className="p-5">
          <div className="text-xs font-semibold text-zinc-300 uppercase tracking-wider mb-2">Expected In</div>
          <div className="text-2xl font-bold text-emerald-400 tabular-nums">
            {inFlightNetUsd == null ? '—' : formatUsd(inFlightNetUsd)}
          </div>
          <div className="text-[11px] text-zinc-400 mt-2 leading-relaxed">
            {inFlightNetUsd == null
              ? 'Unavailable until Authnet batches and live Mercury deposits both reconcile'
              : <>
                  settled Authnet batches not yet seen at Mercury
                  {settlementRate != null && <span> · net of {settlementRate.toFixed(1)}%</span>}
                  {inFlightGrossUsd != null && <span className="text-zinc-500"> · {formatUsd(inFlightGrossUsd)} gross</span>}
                </>}
          </div>
        </div>

        { }
        <div className="p-5">
          <div className="text-xs font-semibold text-zinc-300 uppercase tracking-wider mb-2">In Bank</div>
          <div className="text-2xl font-bold text-sky-300 tabular-nums">
            {bothBalancesNull ? '-' : formatUsd(currentVal as number)}
          </div>
          <div className="text-[11px] text-zinc-400 mt-2 leading-relaxed">
            {bothBalancesNull ? 'Mercury balance unavailable' : 'Mercury posted balance'}
          </div>
        </div>

        { }
        <div className="p-5">
          <div className="text-xs font-semibold text-zinc-300 uppercase tracking-wider mb-2">Spendable</div>
          <div className="text-2xl font-bold text-sky-300 tabular-nums">
            {spendableVal == null ? '-' : formatUsd(spendableVal)}
          </div>
          <div className="text-[11px] text-zinc-400 mt-2 leading-relaxed">
            {spendableVal == null ? 'Mercury balance unavailable' : 'available after holds'}
          </div>
        </div>

        { }
        <div className="p-5">
          <div className="text-xs font-semibold text-zinc-300 uppercase tracking-wider mb-2">Open Payout Requests</div>
          <div className="text-2xl font-bold text-amber-400 tabular-nums">
            {formatUsd(outgoing.pendingPayoutsCashUsd)}
          </div>
          <div className="text-[11px] text-zinc-400 mt-2 leading-relaxed">
            {outgoing.pendingCount.toLocaleString('en-US')} open requests · cash upper bound
            {outgoing.pendingPayoutsGrossUsd > 0 && (
              <span className="text-zinc-500"> · {formatUsd(outgoing.pendingPayoutsGrossUsd)} gross</span>
            )}
          </div>
          <div className="text-[11px] text-zinc-400 mt-1.5 leading-relaxed">
            Affiliate owed: <span className="font-semibold text-amber-300 tabular-nums">{formatUsd(report.affiliateOwedUsd)}</span>
          </div>
          <div className="text-[11px] text-zinc-400 mt-1 leading-relaxed">
            Total out: <span className="font-semibold tabular-nums">{formatUsd(outgoing.pendingPayoutsCashUsd + report.affiliateOwedUsd)}</span>
            <span className="text-zinc-500"> (trader cash + affiliate owed)</span>
          </div>
        </div>
      </div>

      { }
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-t border-zinc-700/50 bg-zinc-900">
        <div className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">
          Cash After Open Obligations
          <span className="block text-[11px] font-normal text-zinc-400 normal-case tracking-normal mt-0.5">
            conservative scenario: bank + measured net incoming − all open trader requests − affiliate liability
          </span>
        </div>
        <div className={`text-3xl font-bold tabular-nums ${projectedCashUsd == null ? 'text-zinc-500' : projectedPositive ? 'text-emerald-400' : 'text-red-400'}`}>
          {projectedCashUsd == null ? '—' : <>{projectedPositive ? '' : '-'}{formatUsd(Math.abs(projectedCashUsd))}</>}
        </div>
      </div>

      { }
      {pendingPayouts.length > 0 && (
        <div className="border-t border-zinc-700/50 bg-zinc-900">
          <div className="px-5 pt-3 pb-2 text-xs font-semibold text-zinc-300 uppercase tracking-wider">
            Open payout requests ({outgoing.pendingCount.toLocaleString('en-US')})
          </div>
          <div className="max-h-72 overflow-y-auto">
            {visiblePayouts.map(p => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-3 px-5 py-2 border-t border-zinc-800/80 first:border-t-0"
              >
                <span className="text-[12px] text-zinc-300 truncate min-w-0 flex-1" title={p.email}>
                  {p.email}
                </span>
                <span className="text-[10px] font-medium uppercase tracking-wide text-amber-300 bg-amber-400/10 border border-amber-400/20 rounded px-1.5 py-0.5 shrink-0">
                  {p.status}
                </span>
                <span className="text-[12px] font-semibold text-amber-400 tabular-nums shrink-0 text-right">
                  {formatUsd(p.amountCashUsd)}
                  {p.amountGrossUsd > 0 && (
                    <span className="block text-[10px] font-normal text-zinc-500">{formatUsd(p.amountGrossUsd)} gross</span>
                  )}
                </span>
              </div>
            ))}
          </div>
          {hiddenPayoutCount > 0 && (
            <div className="px-5 py-2 text-[11px] text-zinc-400 border-t border-zinc-800/80">
              +{hiddenPayoutCount.toLocaleString('en-US')} more
            </div>
          )}
        </div>
      )}

      { }
      <div className="px-5 py-3 text-[11px] text-zinc-400 border-t border-zinc-700/50 bg-zinc-900 leading-relaxed">
        Expected In uses settled Authnet batches that have not yet appeared in the live Mercury feed. If either source is unavailable, it is hidden instead of estimated from recent orders.
      </div>
    </div>
  )
}
