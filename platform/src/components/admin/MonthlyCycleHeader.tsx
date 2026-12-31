'use client'

import { useEffect, useMemo, useState } from 'react'

interface MercuryCashFlow {

  ok: boolean
  source?: 'mirror' | 'live'
  verifiedAt?: string | null
  latestTransactionAt?: string | null
  unbucketedSentCount?: number
  creditsUsd: number
  debitsUsd: number
  pendingCreditsUsd?: number
  pendingDebitsUsd?: number
  processorSettlementsUsd?: number
  reserveReleasesUsd?: number
  chargebackReversalsUsd?: number
  cashbackUsd?: number
  otherCreditsUsd?: number
  adsUsd: number
  volumetricaUsd: number
  tradeseaUsd: number
  wcUsd: number
  payoutsUsd: number
  otherUsd: number
  netUsd: number
}

const ZERO_FLOW: MercuryCashFlow = {
  ok: false,
  source: 'mirror',
  verifiedAt: null,
  latestTransactionAt: null,
  unbucketedSentCount: 0,
  creditsUsd: 0,
  debitsUsd: 0,
  pendingCreditsUsd: 0,
  pendingDebitsUsd: 0,
  processorSettlementsUsd: 0,
  reserveReleasesUsd: 0,
  chargebackReversalsUsd: 0,
  cashbackUsd: 0,
  otherCreditsUsd: 0,
  adsUsd: 0,
  volumetricaUsd: 0,
  tradeseaUsd: 0,
  wcUsd: 0,
  payoutsUsd: 0,
  otherUsd: 0,
  netUsd: 0,
}

interface CycleEntry {
  start: string
  end: string
  isCurrent: boolean

  mercury?: MercuryCashFlow
}

interface MercurySyncHealth {
  lastSyncedAt: string | null
  lastTxCreatedAt: string | null
  cycleAdsCount: number
  cycleUncategorized: number
  recentUncategorized: Array<{ counterpartyName: string | null; amount: number; txCreatedAt: string | null }>
}

interface ExpenseReport {

  cashOnHandUsd?: number | null

  affiliatesOwedCents?: number | null

  mercurySync?: MercurySyncHealth | null

  mercuryDataStartsAt?: string | null
  currentCycle: {
    start: string
    end: string
    daysElapsed: number
    daysInCycle: number
    mercury?: MercuryCashFlow
  }
  cycles: CycleEntry[]
}

function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

function formatRange(startYmd: string, endYmd: string): string {

  const fmt = (d: Date) =>
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const s = new Date(startYmd + 'T00:00:00Z')
  const eExclusive = new Date(endYmd + 'T00:00:00Z')
  const eInclusive = new Date(eExclusive.getTime() - 86_400_000)
  return `${fmt(s)} → ${fmt(eInclusive)}`
}

export function MonthlyCycleHeader() {
  const [report, setReport] = useState<ExpenseReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedStart, setSelectedStart] = useState<string | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sp = new URLSearchParams(window.location.search)
    const c = sp.get('cycle')
    if (c && /^\d{4}-\d{2}-\d{2}$/.test(c)) setSelectedStart(c)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetch('/api/admin/expenses')
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { if (!cancelled) setReport(d) })
      .catch(err => { if (!cancelled) setError(err.message || 'Failed to load') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const view = useMemo(() => {
    if (!report) return null
    if (selectedStart) {
      const found = report.cycles.find(c => c.start === selectedStart)
      if (found) {
        return {
          start: found.start,
          end: found.end,
          isCurrent: found.isCurrent,
          mercury: found.mercury ?? ZERO_FLOW,
          daysElapsed: found.isCurrent ? report.currentCycle.daysElapsed : null,
          daysInCycle: found.isCurrent ? report.currentCycle.daysInCycle : null,
        }
      }
    }
    const cur = report.currentCycle
    return {
      start: cur.start,
      end: cur.end,
      isCurrent: true,
      mercury: cur.mercury ?? ZERO_FLOW,
      daysElapsed: cur.daysElapsed,
      daysInCycle: cur.daysInCycle,
    }
  }, [report, selectedStart])

  const onPickCycle = (start: string) => {
    setSelectedStart(start)
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      if (start) url.searchParams.set('cycle', start)
      else url.searchParams.delete('cycle')
      window.history.replaceState({}, '', url.toString())
    }
  }

  if (loading && !report) {
    return <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-6 h-40 animate-pulse" />
  }
  if (error || !report || !view) {
    return (
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-6 text-sm text-zinc-400">
        {error ? `Failed to load cycle totals: ${error}` : 'No cycle data yet.'}
      </div>
    )
  }

  const m = view.mercury
  const netPositive = m.netUsd >= 0
  const cycleOptions = report.cycles.slice().reverse()

  const historyIncomplete = !!report.mercuryDataStartsAt &&
    new Date(view.start + 'T00:00:00Z').getTime() < new Date(report.mercuryDataStartsAt).getTime()

  return (
    <div className="bg-gradient-to-br from-zinc-800/70 to-zinc-800/40 border border-zinc-700/60 rounded-xl overflow-hidden">
      { }
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/30">
        <div className="flex items-baseline gap-3 flex-wrap">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">
            {view.isCurrent ? 'Current Cycle' : 'Cycle'}
          </span>
          <span className="text-sm text-white font-medium">
            {formatRange(view.start, view.end)}
          </span>
          {view.isCurrent && view.daysElapsed != null && view.daysInCycle != null && (
            <span className="text-[11px] text-zinc-400 bg-zinc-800/60 px-2 py-0.5 rounded">
              Day {view.daysElapsed} of {view.daysInCycle}
            </span>
          )}
          <span className="text-[10px] text-zinc-500 bg-zinc-800/60 px-2 py-0.5 rounded uppercase tracking-wider">
            {m.source === 'live' ? 'Mercury live read' : 'Mercury ledger mirror'}
          </span>
          {m.source === 'live' && m.verifiedAt && (
            <span className="text-[10px] text-emerald-400">
              verified {new Date(m.verifiedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </span>
          )}
          {!view.isCurrent && (
            <button
              type="button"
              onClick={() => onPickCycle('')}
              className="text-[11px] text-red-400 hover:text-red-300"
            >
              ← back to current
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label className="text-[11px] text-zinc-400">Cycle:</label>
          <select
            value={selectedStart || (view.isCurrent ? view.start : '')}
            onChange={(e) => onPickCycle(e.target.value)}
            className="bg-zinc-800 border border-zinc-700 rounded text-xs text-white px-2 py-1 focus:outline-none focus:ring-1 focus:ring-red-500/50"
          >
            {cycleOptions.map(c => (
              <option key={c.start} value={c.start}>
                {formatRange(c.start, c.end)}{c.isCurrent ? ' (current)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!m.ok && (
        <div className="px-5 py-2 text-[11px] text-red-400 bg-red-500/5 border-b border-zinc-700/50">
          Mercury cash-flow is unavailable — the numbers below show $0 and are NOT real.
          {(m.unbucketedSentCount ?? 0) > 0
            ? ` ${m.unbucketedSentCount} sent transaction${m.unbucketedSentCount === 1 ? '' : 's'} lacked a postedAt timestamp and were withheld.`
            : ' Refresh, and check the Mercury live read or mirror freshness if it persists.'}
        </div>
      )}
      {view.isCurrent && m.ok && m.source !== 'live' && (
        <div className="px-5 py-2 text-[11px] text-amber-400 bg-amber-500/5 border-b border-zinc-700/50">
          Live Mercury verification is unavailable. These current-cycle values come from the mirror
          {m.latestTransactionAt ? ` through ${new Date(m.latestTransactionAt).toLocaleString('en-US')}` : ''} and may be incomplete.
        </div>
      )}
      {historyIncomplete && (
        <div className="px-5 py-2 text-[11px] text-amber-400 bg-amber-500/5 border-b border-zinc-700/50">
          Mercury history starts {new Date(report.mercuryDataStartsAt!).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} — this cycle&apos;s bank data is incomplete.
        </div>
      )}

      { }
      <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-zinc-700/50">
        { }
        <div className="p-5">
          <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">Money In</div>
          <div className="text-3xl font-bold text-emerald-400 tabular-nums">
            {formatUsd(m.creditsUsd)}
          </div>
          <div className="mt-3 space-y-1.5 text-[12px]">
            <Row label="Processor settlements" value={m.processorSettlementsUsd ?? 0} color="text-emerald-300" hint="Posted Mentom CR CD DEP credits." />
            {(m.reserveReleasesUsd ?? 0) > 0 && <Row label="Reserve released" value={m.reserveReleasesUsd ?? 0} color="text-sky-300" />}
            {(m.chargebackReversalsUsd ?? 0) > 0 && <Row label="Chargebacks won" value={m.chargebackReversalsUsd ?? 0} color="text-sky-300" />}
            {(m.cashbackUsd ?? 0) > 0 && <Row label="Cashback" value={m.cashbackUsd ?? 0} color="text-sky-300" />}
            <Row label="Other / capital in" value={m.otherCreditsUsd ?? 0} color="text-zinc-300" hint="Posted credits that are not processor settlements, reserve releases, chargeback reversals or cashback." />
            {(m.pendingCreditsUsd ?? 0) > 0 && <Row label="Pending (excluded)" value={m.pendingCreditsUsd ?? 0} color="text-amber-300" hint="Not included in Money In or Net Cash until Mercury marks it sent." />}
          </div>
          <div className="text-[11px] text-zinc-400 mt-3">
            Posted Mercury credits only. Internal transfers and pending deposits are excluded.
          </div>
        </div>

        { }
        <div className="p-5">
          <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">Money Out</div>
          <div className="text-3xl font-bold text-red-400 tabular-nums">
            {formatUsd(m.debitsUsd)}
          </div>
          <div className="mt-3 space-y-1.5 text-[12px]">
            <Row label="Ads" value={m.adsUsd} color="text-fuchsia-400" hint="Mercury debits tagged as ad spend (Google, Meta, etc.)" />
            {view.isCurrent && m.source !== 'live' && <MercuryMirrorInfo sync={report.mercurySync ?? null} />}
            <Row
              label="Volumetrica"
              value={m.volumetricaUsd}
              color="text-orange-400"
              hint="Mercury Devexperts debits this cycle. Vol bills for the previous month, so this is what actually left the bank."
            />
            <div className="text-[10px] text-zinc-400 -mt-0.5 pl-1">
              cash paid to Devexperts this cycle (Vol bills for the previous month)
            </div>
            <Row
              label="Tradesea"
              value={m.tradeseaUsd}
              color="text-cyan-400"
              hint="Mercury Tradium/Tradesea debits this cycle."
            />
            <Row
              label="WealthCharts"
              value={m.wcUsd}
              color="text-violet-400"
              hint="Mercury WealthCharts debits this cycle."
            />
            <Row
              label="People & transfers"
              value={m.payoutsUsd}
              color="text-amber-300"
              hint="Posted outbound transfers categorized by counterparty/rail. This can include trader payouts, affiliate payouts, and other person-to-person transfers; it is not a trader-payout ledger."
            />
            <div className="text-[10px] text-zinc-400 -mt-0.5 pl-1">
              transfer heuristic — reconcile trader and affiliate ledgers below
            </div>
            <Row label="Other" value={m.otherUsd} color="text-zinc-300" hint="All remaining Mercury debits — tech stack, processor fees/chargebacks, G-Suite, hosting, uncategorized." />
            {(m.pendingDebitsUsd ?? 0) > 0 && <Row label="Pending (excluded)" value={m.pendingDebitsUsd ?? 0} color="text-amber-300" />}
          </div>
        </div>

        { }
        <div className="p-5">
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Net Cash Movement</div>
          </div>
          <div className={`text-3xl font-bold tabular-nums ${netPositive ? 'text-emerald-400' : 'text-red-400'}`}>
            {netPositive ? '+' : '−'}{formatUsd(Math.abs(m.netUsd))}
          </div>
          <div className="text-[11px] text-zinc-400 mt-2 leading-relaxed">
            Posted Mercury money in − posted Mercury money out. This is cash movement, not sales revenue or accounting profit.
          </div>

          {

 }
          {(report.affiliatesOwedCents != null || report.cashOnHandUsd != null) && (
            <div className="mt-4 pt-3 border-t border-zinc-700/50 space-y-1.5 text-[12px]">
              {report.affiliatesOwedCents != null && (
                <Row
                  label="Owed to affiliates"
                  value={report.affiliatesOwedCents / 100}
                  color="text-amber-300"
                  hint="Commissions in 'pending' or 'approved' status — not yet paid out."
                />
              )}
              {report.cashOnHandUsd != null && (
                <Row
                  label="Cash on hand"
                  value={report.cashOnHandUsd}
                  color="text-emerald-300"
                  hint="Sum of availableBalance across non-deleted Mercury accounts (live via Mercury Read API)."
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Row({ label, value, color, hint }: { label: string; value: number; color: string; hint?: string }) {
  return (
    <div className="flex items-center justify-between gap-2" title={hint}>
      <span className="text-zinc-400">{label}</span>
      <span className={`font-semibold tabular-nums ${color}`}>{formatUsd(value)}</span>
    </div>
  )
}

function MercuryMirrorInfo({ sync }: { sync: MercurySyncHealth | null }) {
  if (!sync) {
    return (
      <div className="text-[10px] pl-1 text-zinc-500">
        Sync health unavailable.
      </div>
    )
  }

  const tooltip = [
    sync.lastSyncedAt ? `Last mirrored row write: ${new Date(sync.lastSyncedAt).toLocaleString('en-US')}` : null,
    sync.lastTxCreatedAt ? `Most recent tx in DB: ${new Date(sync.lastTxCreatedAt).toLocaleString('en-US')}` : null,
    `Ads tagged this cycle: ${sync.cycleAdsCount.toLocaleString()}`,
    sync.cycleUncategorized > 0
      ? `Uncategorized debits this cycle: ${sync.cycleUncategorized.toLocaleString()} (may include missed ad vendors)`
      : null,
    sync.recentUncategorized.length > 0
      ? `\nRecent uncategorized counterparties:\n` +
        sync.recentUncategorized
          .map(r => `  • ${r.counterpartyName || '(blank)'} — $${Math.abs(r.amount).toLocaleString()}`)
          .join('\n')
      : null,
  ].filter(Boolean).join('\n')

  return (
    <div className="text-[10px] pl-1 text-zinc-400" title={tooltip}>
      Mirror activity: {sync.lastTxCreatedAt ? new Date(sync.lastTxCreatedAt).toLocaleString('en-US') : 'no transaction timestamp'}
      {sync.cycleUncategorized > 0 && (
        <span className="text-amber-400 ml-1.5">
          · {sync.cycleUncategorized} uncategorized debit{sync.cycleUncategorized === 1 ? '' : 's'} this cycle (hover for vendors)
        </span>
      )}
    </div>
  )
}
