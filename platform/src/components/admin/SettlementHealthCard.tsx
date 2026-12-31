'use client'

import { useEffect, useState, type ReactNode } from 'react'

interface AuthnetDay {
  date: string
  settledNetUsd: number
  chargeUsd: number
  chargeCount: number
  refundUsd: number
  refundCount: number
  declineCount: number
}

interface AuthnetSide {
  ok: boolean
  days: AuthnetDay[]
  last7: { settledNetUsd: number; chargeCount: number; declineCount: number; declineRatePct: number }
  yesterday: { date: string; settledNetUsd: number; declineCount: number } | null
}

interface MercurySide {
  ok: boolean
  cycleToDate: {
    depositsUsd: number
    chargebacksUsd: number
    chargebackCount: number
    chargebackReversalsUsd: number
    reserveReleasedUsd: number
    feesUsd: number
  }
  last7DepositsUsd: number
  lastDepositAt: string | null
  unknownDescriptorCount: number
}

interface Derived {

  impliedDeductionRatePct: number | null
  baselineRatePct: number | null
  rateAlert: boolean
  rateQualityIssue?: 'insufficient_pairs' | 'out_of_range' | null
  inFlightGrossUsd: number | null
  inFlightExpectedNetUsd: number | null
}

interface SettlementHealth {
  ok: boolean
  authnet: AuthnetSide | null
  mercury: MercurySide | null
  derived: Derived
}

function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

function businessDaysSince(iso: string): number {
  const d = new Date(iso)
  d.setHours(0, 0, 0, 0)
  const end = new Date()
  end.setHours(0, 0, 0, 0)
  let count = 0
  while (d < end) {
    d.setDate(d.getDate() + 1)
    const dow = d.getDay()
    if (dow !== 0 && dow !== 6) count++
  }
  return count
}

function depositAge(iso: string): string {
  const hours = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000)
  if (hours < 1) return '<1h ago'
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

const RATE_TOOLTIP =
  'Fees+reserve implied from deposits ÷ matched prior-business-day settlements (trailing 14d). ' +
  'Step-up began with 6/02 batches — suspected rolling reserve after the card-testing incident.'

export function SettlementHealthCard() {
  const [data, setData] = useState<SettlementHealth | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/admin/settlement-health')
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { if (!cancelled) setData(d) })
      .catch(err => { if (!cancelled) setError(err.message || 'Failed to load') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  if (loading && !data) {
    return <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-6 h-40 animate-pulse" />
  }
  if (error || !data) {
    return (
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/30">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Card Settlement Health</span>
        </div>
        <div className="px-5 py-2 text-[11px] text-red-400 bg-red-500/5 border-b border-zinc-700/50">
          Settlement health lookup failed{error ? `: ${error}` : ''} — no settlement data shown. Refresh; if it persists check /api/admin/settlement-health.
        </div>
      </div>
    )
  }

  const an = data.authnet?.ok ? data.authnet : null
  const me = data.mercury?.ok ? data.mercury : null

  const dv: Derived = data.derived ?? {
    impliedDeductionRatePct: null,
    baselineRatePct: null,
    rateAlert: false,
    rateQualityIssue: null,
    inFlightGrossUsd: null,
    inFlightExpectedNetUsd: null,
  }

  const failures: string[] = []
  if (!an) failures.push('Authorize.net lookup failed')
  if (!me) failures.push('Mercury ledger lookup failed')

  const depositStale = me?.lastDepositAt ? businessDaysSince(me.lastDepositAt) > 2 : true

  const declineAlert = !!an && an.last7.declineRatePct > 20

  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
      { }
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-3 border-b border-zinc-700/50 bg-zinc-900/30">
        <div className="flex items-baseline gap-3 flex-wrap">
          <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">Card Settlement Health</span>
          <span className="text-[10px] text-zinc-500 bg-zinc-800/60 px-2 py-0.5 rounded uppercase tracking-wider">
            Authnet → Mentom → Mercury
          </span>
        </div>
        {me && (
          <span
            className={`text-[11px] ${depositStale ? 'text-red-400 font-medium' : 'text-zinc-400'}`}
            title={me.lastDepositAt ? new Date(me.lastDepositAt).toLocaleString('en-US') : undefined}
          >
            {me.lastDepositAt
              ? `Last deposit ${depositAge(me.lastDepositAt)}${depositStale ? ' — over 2 business days' : ''}`
              : 'No Mentom deposit found'}
          </span>
        )}
      </div>

      {(!data.ok || failures.length > 0) && (
        <div className="px-5 py-2 text-[11px] text-red-400 bg-red-500/5 border-b border-zinc-700/50">
          {failures.length > 0 ? failures.join(' · ') : 'Settlement health degraded'} — numbers below are partial, NOT a clean $0.
        </div>
      )}

      { }
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-px bg-zinc-700/30">
        <Tile
          label="Settled last 7d"
          value={an ? formatUsd(an.last7.settledNetUsd) : '—'}
          valueClass="text-emerald-400"
          sub={an ? `${an.last7.chargeCount.toLocaleString()} charges` : 'Authnet side unavailable'}
        />
        <Tile
          label="Deposited last 7d"
          value={me ? formatUsd(me.last7DepositsUsd) : '—'}
          valueClass="text-emerald-400"
          sub={me ? 'Mentom → Mercury, CR CD DEP only' : 'Mercury side unavailable'}
        />
        <Tile
          label="In flight"
          value={dv.inFlightExpectedNetUsd != null ? formatUsd(dv.inFlightExpectedNetUsd) : '—'}
          valueClass="text-cyan-400"
          sub={dv.inFlightExpectedNetUsd != null && dv.inFlightGrossUsd != null
            ? `settled at Authnet, not yet in bank · ${formatUsd(dv.inFlightGrossUsd)} gross`
            : 'needs both Authnet + Mercury sides'}
        />
        <Tile
          label="Deduction rate"
          value={dv.impliedDeductionRatePct != null ? `${dv.impliedDeductionRatePct.toFixed(1)}%` : '—'}
          valueClass={dv.rateAlert ? 'text-red-400' : 'text-white'}
          badge={dv.rateAlert ? (
            <span
              className="text-[10px] font-semibold text-red-400 bg-red-500/10 border border-red-500/20 px-1.5 py-0.5 rounded cursor-help"
              title={RATE_TOOLTIP}
            >
              {dv.rateQualityIssue === 'out_of_range'
                ? 'INVALID PAIRING'
                : `ELEVATED vs ~${dv.baselineRatePct != null ? dv.baselineRatePct.toFixed(1) : '5.1'}% baseline`}
            </span>
          ) : undefined}
          sub={dv.rateQualityIssue === 'out_of_range'
            ? 'matched deposits produced an impossible rate; net estimate withheld'
            : dv.impliedDeductionRatePct == null
            ? 'insufficient matched days; net estimate withheld'
            : dv.rateAlert
              ? 'fees + suspected rolling reserve'
              : dv.baselineRatePct != null
                ? `vs ~${dv.baselineRatePct.toFixed(1)}% baseline`
                : 'fees + reserve implied from deposits'}
          hint={RATE_TOOLTIP}
        />
        <Tile
          label="Chargebacks this cycle"
          value={me ? formatUsd(me.cycleToDate.chargebacksUsd) : '—'}
          valueClass="text-red-400"
          badge={me && me.cycleToDate.chargebackCount > 0 ? (
            <span className="text-[10px] font-medium text-zinc-400 bg-zinc-700/40 px-1.5 py-0.5 rounded">
              {me.cycleToDate.chargebackCount}×
            </span>
          ) : undefined}
          sub={me
            ? `+${formatUsd(me.cycleToDate.chargebackReversalsUsd)} won reversals · bank ledger — Authnet batch stats always show $0`
            : 'Mercury side unavailable'}
        />
        <Tile
          label="Declines"
          value={an?.yesterday ? an.yesterday.declineCount.toLocaleString() : '—'}
          valueClass={declineAlert ? 'text-amber-400' : 'text-white'}
          sub={an
            ? `yesterday · ${an.last7.declineRatePct.toFixed(1)}% rate last 7d · card-testing canary`
            : 'Authnet side unavailable'}
        />
      </div>

      { }
      {me && (
        <div className="px-5 py-2.5 border-t border-zinc-700/50 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-zinc-400">
          <span title="Mentom rolling-reserve funds returned to the Mercury account this cycle.">
            Reserve released this cycle: <span className="text-zinc-200 font-medium tabular-nums">{formatUsd(me.cycleToDate.reserveReleasedUsd)}</span>
          </span>
          <span title="Mentom processor fee debits on the Mercury ledger this cycle.">
            Mentom monthly fees this cycle: <span className="text-zinc-200 font-medium tabular-nums">{formatUsd(me.cycleToDate.feesUsd)}</span>
          </span>
          {me.unknownDescriptorCount > 0 && (
            <span className="text-amber-400">
              {me.unknownDescriptorCount} Mentom transaction{me.unknownDescriptorCount === 1 ? '' : 's'} with unrecognized bank descriptors — totals above may undercount
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function Tile({ label, value, valueClass, sub, badge, hint }: {
  label: string
  value: string
  valueClass: string
  sub?: string
  badge?: ReactNode
  hint?: string
}) {
  return (
    <div className="bg-zinc-800/80 p-4" title={hint}>
      <div className="text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">{label}</div>
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className={`text-2xl font-bold tabular-nums ${valueClass}`}>{value}</span>
        {badge}
      </div>
      {sub && <div className="text-[11px] text-zinc-400 mt-1">{sub}</div>}
    </div>
  )
}
