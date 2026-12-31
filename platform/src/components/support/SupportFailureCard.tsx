'use client'

import { Badge, Field, fmtDate } from './SupportUI'

export interface FailureRow {
  account: {
    accountId: string
    provider: string
    accountType: string | null
    accountSize: number
    accountStyle: string | null
    billingStyle: string | null
    status: string | null
    vendorAccountId: string | null
    volHeader: string | null
    createdAt: string | null
  }
  cause: string
  causeLabel: string
  confidence: string
  headline: string
  explanation: string
  limitation: string
  evidence: string[]
  rules: {
    styleLabel: string
    accountType: string | null
    drawdownType: string
    profitTarget: number
    maxDrawdown: number
    minWinningDayPnl: number
    evalContracts: number
    fundedContracts: number
    dailyLossLimit: number | null
    evalConsistencyPct: number | null
    fundedConsistencyPct: number | null
  }
  balance: {
    startingBalance: number
    currentBalance: number | null
    peakBalance: number | null
    netPnl: number | null
    targetProgressPct: number | null
    targetRemaining: number | null
    givenBackFromPeak: number | null
  }
  activity: {
    tradingDays: number | null
    winningDays: number | null
    tradeCount: number | null
    lastActivityAt: string | null
    daysSinceLastActivity: number | null
  }
  lifecycle: {
    status: string | null
    createdAt: string | null
    failedAt: string | null
    inactivityClosedAt: string | null
    refundedAt: string | null
    adminReactivatedAt: string | null
    resetCount: number | null
    resetEligibleUntil: string | null
    provisioningStatus: string | null
    provisioningError: string | null
    grantedBy: string | null
    grantReason: string | null
  }
  drawdown: {
    verdict: string
    floorKind: string
    maxLoss: number | null
    currentFloor: number | null
    currentRiskValue: number | null
    currentBuffer: number | null
    worst: { at: string; riskValue: number; floor: number; buffer: number } | null
    framesChecked: number
    framesSkipped: number
    truncated: boolean
    source: string
  } | null
}

function signedUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${value < 0 ? '−' : ''}$${abs}`
}

function causeTone(cause: string): 'success' | 'warning' | 'error' | 'neutral' | 'info' {
  if (cause === 'drawdown_breach' || cause === 'provider_liquidation') return 'error'

  if (cause === 'inactivity_forfeiture' || cause === 'refunded') return 'warning'
  if (cause === 'not_failed') return 'success'
  return 'neutral'
}

const CONFIDENCE_TONE: Record<string, 'success' | 'warning' | 'error' | 'neutral' | 'info'> = {
  proven: 'error',
  recorded: 'info',
  inferred: 'warning',
  none: 'neutral',
}

const CONFIDENCE_HINT: Record<string, string> = {
  proven: 'Backed by a provider sample — safe to quote to the trader.',
  recorded: 'A dedicated column states this outright.',
  inferred: 'A guess from the shape of the data. Confirm before quoting.',
  none: 'Nothing is established. Escalate.',
}

const DRAWDOWN_TYPE_LABEL: Record<string, string> = {
  eod: 'End-of-day trailing (floor moves up only at session close)',
  trailing: 'Trailing intraday (floor moves up with every new high)',
}

export default function SupportFailureCard({ row }: { row: FailureRow }) {
  const dd = row.drawdown
  const isEval = String(row.rules.accountType ?? '').toLowerCase() === 'evaluation'

  return (
    <div className="border border-zinc-800 rounded-lg p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="font-mono text-[11px] text-zinc-400">
          {row.account.volHeader || row.account.vendorAccountId || row.account.accountId}
          <span className="ml-2 text-zinc-600">
            {row.rules.styleLabel} · {row.account.accountType || '—'} ·{' '}
            {row.account.accountSize ? `${(row.account.accountSize / 1000).toFixed(0)}K` : '—'} · {row.account.provider}
          </span>
        </div>
        <div className="flex gap-1.5">
          <Badge tone={causeTone(row.cause)}>{row.causeLabel}</Badge>
          <Badge tone={CONFIDENCE_TONE[row.confidence] ?? 'neutral'}>{row.confidence}</Badge>
        </div>
      </div>

      <p className="text-sm text-white font-semibold mb-1.5">{row.headline}</p>
      <p className="text-xs text-zinc-300 mb-1 leading-relaxed">{row.explanation}</p>
      <p className="text-[11px] text-zinc-500 mb-4">{CONFIDENCE_HINT[row.confidence] ?? ''}</p>

      { }
      <div className="grid gap-x-8 md:grid-cols-2 mb-4">
        <div>
          <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-1">Rules in force</div>
          <Field label="Max loss" value={signedUsd(row.rules.maxDrawdown)} />
          <Field label="Drawdown type" value={
            <span className="text-[11px]">{DRAWDOWN_TYPE_LABEL[row.rules.drawdownType] ?? row.rules.drawdownType}</span>
          } />
          {isEval && <Field label="Profit target" value={signedUsd(row.rules.profitTarget)} />}
          <Field label="Contracts" value={
            row.rules.evalContracts === row.rules.fundedContracts
              ? `${row.rules.evalContracts} minis / ${row.rules.evalContracts * 10} micros`
              : `${row.rules.evalContracts} eval / ${row.rules.fundedContracts} funded`
          } />
          <Field label="Daily loss limit" value={
            row.rules.dailyLossLimit == null
              ? <span className="text-zinc-500">none on this product</span>
              : signedUsd(row.rules.dailyLossLimit)
          } />
          <Field label="Consistency" value={
            (isEval ? row.rules.evalConsistencyPct : row.rules.fundedConsistencyPct) == null
              ? <span className="text-zinc-500">none</span>
              : `${isEval ? row.rules.evalConsistencyPct : row.rules.fundedConsistencyPct}%`
          } />
        </div>

        { }
        <div>
          <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-1">The numbers</div>
          <Field label="Started at" value={signedUsd(row.balance.startingBalance)} />
          <Field label="Peak balance" value={signedUsd(row.balance.peakBalance)} />
          <Field label="Final balance" value={signedUsd(row.balance.currentBalance)} />
          <Field label="Net P&L" value={
            row.balance.netPnl == null ? '—' : (
              <span className={row.balance.netPnl < 0 ? 'text-red-300 font-semibold' : 'text-emerald-300'}>
                {signedUsd(row.balance.netPnl)}
              </span>
            )
          } />
          <Field label="Given back from peak" value={
            row.balance.givenBackFromPeak == null || row.balance.givenBackFromPeak <= 0
              ? '—'
              : <span className="text-amber-300">{signedUsd(row.balance.givenBackFromPeak)}</span>
          } />
          {isEval && (
            <Field label="Target progress" value={
              row.balance.targetProgressPct == null
                ? '—'
                : `${row.balance.targetProgressPct}%${row.balance.targetRemaining != null ? ` · ${signedUsd(row.balance.targetRemaining)} short` : ' · target met'}`
            } />
          )}
        </div>
      </div>

      { }
      {dd && (
        <div className="grid gap-x-8 md:grid-cols-2 mb-4 pt-3 border-t border-zinc-800/60">
          <div>
            <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-1">Floor</div>
            <Field label="Floor at last sample" value={signedUsd(dd.currentFloor)} />
            <Field label="Value at last sample" value={signedUsd(dd.currentRiskValue)} />
            <Field label="Room left" value={
              dd.currentBuffer == null ? '—' : (
                <span className={dd.currentBuffer <= 0 ? 'text-red-300 font-semibold' : 'text-emerald-300'}>
                  {signedUsd(dd.currentBuffer)}
                </span>
              )
            } />
          </div>
          <div>
            <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-1">Activity</div>
            <Field label="Trading / winning days" value={
              row.activity.tradingDays == null
                ? '—'
                : `${row.activity.tradingDays} / ${row.activity.winningDays ?? '—'} (lifetime)`
            } />
            <Field label="Trades seen" value={row.activity.tradeCount ?? '—'} />
            <Field label="Last activity" value={
              row.activity.lastActivityAt
                ? `${fmtDate(row.activity.lastActivityAt)}${row.activity.daysSinceLastActivity != null ? ` · ${row.activity.daysSinceLastActivity}d ago` : ''}`
                : '—'
            } />
            <Field label="Samples walked" value={
              `${dd.framesChecked}${dd.framesSkipped ? ` · ${dd.framesSkipped} unusable` : ''}${dd.truncated ? ' · capped' : ''}`
            } />
          </div>
        </div>
      )}

      {dd?.worst && (
        <div className="mb-3 text-[11px] text-zinc-400 bg-zinc-900/60 rounded-lg px-3 py-2">
          <span className="text-zinc-500">Worst point: </span>
          <span className="text-zinc-200">{signedUsd(dd.worst.riskValue)}</span> against a floor of{' '}
          <span className="text-zinc-200">{signedUsd(dd.worst.floor)}</span> on {fmtDate(dd.worst.at)} —{' '}
          <span className={dd.worst.buffer <= 0 ? 'text-red-300 font-semibold' : 'text-emerald-300'}>
            {signedUsd(dd.worst.buffer)}
          </span>{' '}
          {dd.worst.buffer <= 0 ? 'through the line' : 'of room'}.
        </div>
      )}

      { }
      <div className="grid gap-x-8 md:grid-cols-2 mb-3 pt-3 border-t border-zinc-800/60">
        <div>
          <Field label="Status" value={row.lifecycle.status || '—'} />
          <Field label="Opened" value={fmtDate(row.lifecycle.createdAt)} />
          <Field label="Marked failed" value={fmtDate(row.lifecycle.failedAt)} />
          <Field label="Resets used" value={row.lifecycle.resetCount ?? '—'} />
        </div>
        <div>
          <Field label="Inactivity forfeiture" value={
            row.lifecycle.inactivityClosedAt
              ? <span className="text-amber-300">{fmtDate(row.lifecycle.inactivityClosedAt)}</span>
              : '—'
          } />
          <Field label="Refunded" value={fmtDate(row.lifecycle.refundedAt)} />
          <Field label="Admin re-enabled" value={fmtDate(row.lifecycle.adminReactivatedAt)} />
          <Field label="Granted by" value={row.lifecycle.grantedBy || '—'} />
        </div>
      </div>

      {row.lifecycle.provisioningError && (
        <p className="text-[11px] text-red-300/80 mb-2">
          Provisioning error: {row.lifecycle.provisioningError}
        </p>
      )}

      {row.evidence.length > 0 && (
        <details className="mb-3">
          <summary className="text-[11px] text-zinc-400 cursor-pointer hover:text-zinc-200 select-none">
            Evidence ({row.evidence.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {row.evidence.map((e, i) => (
              <li key={i} className="text-[11px] text-zinc-400 pl-3 border-l border-zinc-800">{e}</li>
            ))}
          </ul>
        </details>
      )}

      { }
      <p className="text-[11px] text-zinc-500 leading-relaxed border-t border-zinc-800/60 pt-3">
        {row.limitation}
      </p>
      {dd && (
        <p className="mt-1 text-[10px] text-zinc-600">source: {dd.source}</p>
      )}
    </div>
  )
}
