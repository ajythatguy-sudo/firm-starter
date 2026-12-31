'use client'

import { Fragment, useCallback, useEffect, useState } from 'react'
import {
  Card, SectionTitle, Badge, Button, TextInput, Table, Spinner,
  EmptyState, ErrorNote, decisionTone, fmtDate, fmtMoney,
} from './SupportUI'

interface SupportPayout {
  payoutId: string
  displayId: string
  traderName: string | null
  traderEmail: string | null
  accountId: string | null
  vendorAccountId: string | null
  accountProvider: string | null
  accountType: string | null
  accountSize: number | null
  requestedAmount: number
  status: string | null
  createdAt: string | null
  reviewedAt: string | null
  paidAt: string | null
  tradingDays: number
  winningDays: number
  complianceStatus: string | null
  complianceDecision: string | null
  complianceReasonCode: string | null
  complianceReasoning: string | null
  complianceTraderMessage: string | null
  complianceFlags: Array<{ severity: string; type: string; detail: string }>
  complianceEvaluatedAt: string | null
  reviewReason: string | null
  kycStatus: string | null
  purchaseBlocked: boolean
  sharedPayoutDestination: boolean
  sharedDestinationSeverity: string | null
  sharedBankCount: number
  sharedNameCount: number
  sharedAddressCount: number
}

interface SupportEvalCheck {
  key: string
  passed: boolean
  verifiable: boolean
  detail: string
}

interface SupportEvalReport {
  decision: string
  deterministicVerdict: string | null
  reviewReason: string | null
  reasonCode: string | null
  llmUnavailable: boolean
  payoutAmount: number
  accountGeneration: number | null
  accountStyle: string | null
  maeDenyPct: number | null
  checks: SupportEvalCheck[]
  holdsBanApplies: boolean
  overnightHoldCount: number
  weekendHoldCount: number
  gamblingFlags: Array<{ severity: string; type: string; detail: string }>
  reviewOnlyModelFlags: Array<{ severity: string; type: string; detail: string }>
  violationsSummary: string | null
  recommendedMessageToTrader: string | null
  coverageComplete: boolean | null
  coverageMissing: string[]
}

interface SupportEvalMeta {
  model: string | null
  evaluatedAt: string | null
  tradeCount: number
  snapshotCapturedAt: string | null
  evalGeneration: number | null
}

const STATUSES = ['', 'pending', 'pending_review', 'approved', 'awaiting_kyc', 'processing', 'rejected', 'paid']

export default function SupportPayoutsTab({ showToast }: { showToast: (t: 'success' | 'error', m: string) => void }) {
  const [rows, setRows] = useState<SupportPayout[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [truncated, setTruncated] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)

  const [evalRunning, setEvalRunning] = useState<string | null>(null)
  const [evalResult, setEvalResult] = useState<{
    payout: SupportPayout
    report: SupportEvalReport
    meta: SupportEvalMeta
  } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (status) params.set('status', status)
      if (appliedSearch) params.set('search', appliedSearch)
      const res = await fetch(`/api/support/payouts?${params}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Failed to load payouts')
      setRows(Array.isArray(data.payouts) ? data.payouts : [])
      setTruncated(data.truncated === true)
    } catch (err: any) {
      setError(err?.message || 'Failed to load payouts')
      showToast('error', err?.message || 'Failed to load payouts')
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [status, appliedSearch, showToast])

  useEffect(() => { load() }, [load])

  const runEval = useCallback(async (payout: SupportPayout) => {
    setEvalRunning(payout.payoutId)
    try {
      const res = await fetch(`/api/support/payouts/${payout.payoutId}/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Compliance evaluation failed')
      if (data.automaticAdjudicationQueued !== true) {
        throw new Error('Diagnostic completed, but automatic adjudication was not queued')
      }
      setEvalResult({ payout, report: data.report, meta: data.meta })
      showToast('success', 'Diagnostic complete — automatic adjudication queued')

      await load()
    } catch (err: any) {
      showToast('error', err?.message || 'Compliance evaluation failed')
    } finally {
      setEvalRunning(null)
    }
  }, [load, showToast])

  return (
    <div className="space-y-6">
      <Card>
        <SectionTitle>Payout review</SectionTitle>
        <div className="flex flex-wrap gap-2 items-center">
          <select
            value={status}
            onChange={e => setStatus(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200"
          >
            {STATUSES.map(s => <option key={s} value={s}>{s || 'All statuses'}</option>)}
          </select>
          <TextInput
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') setAppliedSearch(search.trim()) }}
            placeholder="Filter by trader email, name, or payout id"
            className="flex-1 min-w-[240px]"
          />
          <Button onClick={() => setAppliedSearch(search.trim())} disabled={loading}>
            {loading ? 'Loading…' : 'Search'}
          </Button>
          <Button onClick={load} disabled={loading}>Refresh</Button>
        </div>
        <p className="text-[11px] text-zinc-600 mt-2">
          Read-only. Support can inspect diagnostics; final compliance decisions are automatic. Mark-paid and
          payment-rail operations are not available here.
        </p>
      </Card>

      {error && <ErrorNote>{error}</ErrorNote>}
      {evalRunning && (
        <div className="text-[11px] text-sky-300/80">
          Compliance diagnostic running — this can take a few minutes. Leave this tab open.
        </div>
      )}
      {truncated && (
        <div className="text-[11px] text-amber-300/80">
          More payouts matched than were returned. Narrow the filter — older paid rows can fall outside the window.
        </div>
      )}

      <Card>
        {loading ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : rows.length === 0 ? (
          <EmptyState>No payouts match this filter.</EmptyState>
        ) : (
          <Table head={['Payout', 'Trader', 'Account', 'Amount', 'Status', 'Days', 'Compliance', 'Shared dest.', 'Requested', '']}>
            {rows.map(p => (
              <Fragment key={p.payoutId}>
                <tr className="text-zinc-300">
                  <td className="py-2 pr-4 font-mono text-[11px]">{p.displayId}</td>
                  <td className="py-2 pr-4">
                    <div>{p.traderName || '—'}</div>
                    <div className="text-[10px] text-zinc-500">{p.traderEmail}</div>
                  </td>
                  <td className="py-2 pr-4 font-mono text-[11px]">
                    <div>{p.vendorAccountId || p.accountId || '—'}</div>
                    <div className="text-[10px] text-zinc-600">
                      {p.accountProvider} {p.accountSize ? `· ${(p.accountSize / 1000).toFixed(0)}K` : ''}
                    </div>
                  </td>
                  <td className="py-2 pr-4 font-semibold text-white">{fmtMoney(p.requestedAmount)}</td>
                  <td className="py-2 pr-4">{p.status || '—'}</td>
                  <td className="py-2 pr-4">{p.tradingDays} / {p.winningDays}</td>
                  <td className="py-2 pr-4">
                    {p.complianceDecision
                      ? <Badge tone={decisionTone(p.complianceDecision)}>{p.complianceDecision}</Badge>
                      : <span className="text-zinc-600">{p.complianceStatus || '—'}</span>}
                    {p.reviewReason && <div className="text-[10px] text-amber-300/70 mt-1">{p.reviewReason}</div>}
                  </td>
                  <td className="py-2 pr-4">
                    { }
                    {p.sharedPayoutDestination
                      ? <Badge tone="error">shared ×{p.sharedBankCount}</Badge>
                      : p.sharedNameCount > 0 || p.sharedAddressCount > 0
                        ? <Badge tone="warning">name {p.sharedNameCount} / addr {p.sharedAddressCount}</Badge>
                        : <span className="text-zinc-600">no</span>}
                  </td>
                  <td className="py-2 pr-4">{fmtDate(p.createdAt)}</td>
                  <td className="py-2">
                    <div className="flex gap-1.5">
                      <Button onClick={() => setExpanded(expanded === p.payoutId ? null : p.payoutId)}>
                        {expanded === p.payoutId ? 'Hide' : 'Detail'}
                      </Button>
                      <Button
                        onClick={() => runEval(p)}
                        disabled={evalRunning !== null}
                      >
                        {evalRunning === p.payoutId ? 'Running…' : 'Run diagnostic'}
                      </Button>
                    </div>
                  </td>
                </tr>
                {expanded === p.payoutId && (
                  <tr key={`${p.payoutId}-detail`}>
                    <td colSpan={10} className="py-3 px-4 bg-zinc-900/60">
                      <div className="grid gap-4 md:grid-cols-2 text-xs">
                        <div>
                          <div className="text-zinc-500 mb-1">Compliance reasoning (internal)</div>
                          <div className="text-zinc-300 whitespace-pre-wrap">{p.complianceReasoning || '—'}</div>
                          {p.complianceReasonCode && (
                            <div className="mt-2 text-zinc-500">Reason code: <span className="text-zinc-300">{p.complianceReasonCode}</span></div>
                          )}
                          <div className="mt-2 text-zinc-500">
                            Evaluated: <span className="text-zinc-300">{fmtDate(p.complianceEvaluatedAt)}</span>
                            {' · '}KYC: <span className="text-zinc-300">{p.kycStatus || '—'}</span>
                            {p.purchaseBlocked && <span className="text-red-300"> · purchase blocked</span>}
                          </div>
                          <div className="mt-2 text-zinc-500">
                            Reviewed: <span className="text-zinc-300">{fmtDate(p.reviewedAt)}</span>
                            {' · '}Paid: <span className="text-zinc-300">{fmtDate(p.paidAt)}</span>
                          </div>
                        </div>
                        <div>
                          <div className="text-zinc-500 mb-1">Message shown to the trader</div>
                          <div className="text-zinc-300 whitespace-pre-wrap">{p.complianceTraderMessage || '—'}</div>
                          <div className="text-zinc-500 mt-3 mb-1">Flags ({p.complianceFlags.length})</div>
                          {p.complianceFlags.length === 0 ? (
                            <span className="text-zinc-600">none</span>
                          ) : (
                            <ul className="space-y-1">
                              {p.complianceFlags.map((f, i) => (
                                <li key={i}>
                                  <Badge tone={f.severity === 'severe' ? 'error' : 'warning'}>{f.severity}</Badge>
                                  <span className="ml-2 text-zinc-300">{f.type}</span>
                                  <span className="ml-2 text-zinc-500">{f.detail}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </Table>
        )}
      </Card>

      {

 }
      {evalResult && (
        <div
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-6 px-4"
          onClick={() => setEvalResult(null)}
        >
          <div
            className="bg-zinc-900 border border-zinc-700 rounded-xl max-w-3xl w-full shadow-2xl my-auto"
            onClick={e => e.stopPropagation()}
          >
            {(() => {
              const r = evalResult.report
              const decisionColor = r.decision === 'APPROVE'
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : r.decision === 'DENY'
                  ? 'bg-red-500/10 text-red-400 border-red-500/30'
                  : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
              return (
                <>
                  <div className="px-6 py-5 border-b border-zinc-700 flex items-center justify-between gap-4">
                    <div>
                      <h3 className="text-base font-semibold text-white">Compliance diagnostic</h3>
                      <p className="text-xs text-zinc-500 mt-0.5">
                        {evalResult.payout.displayId} · {fmtMoney(r.payoutAmount)} · {evalResult.meta.tradeCount} trades
                        {evalResult.meta.model ? ` · ${evalResult.meta.model}` : ''}
                      </p>
                      {r.accountGeneration != null && (
                        <div className="flex items-center gap-2 mt-2">
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${
                            r.accountGeneration >= 3
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                              : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                          }`}>
                            Gen {r.accountGeneration}
                          </span>
                          <span className="text-[11px] text-zinc-500">
                            {r.accountStyle === 'street' ? 'Electric/Diesel' : 'Gas'}
                            {r.maeDenyPct != null ? ` · ${r.maeDenyPct}% MAE` : ''}
                          </span>
                        </div>
                      )}
                    </div>
                    <span className={`px-3 py-1.5 rounded-md text-xs font-bold border ${decisionColor}`}>
                      Provisional: {r.decision}
                    </span>
                  </div>

                  <div className="px-6 py-5 max-h-[60vh] overflow-y-auto space-y-5 text-sm">
                    {(r.reviewReason || r.reasonCode || r.llmUnavailable) && (
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {r.reviewReason && (
                          <span className="px-2 py-1 rounded border border-amber-500/30 bg-amber-500/10 font-mono text-amber-300">
                            review reason: {r.reviewReason}
                          </span>
                        )}
                        {r.reasonCode && (
                          <span className="px-2 py-1 rounded border border-zinc-600 bg-zinc-800/60 font-mono text-zinc-300">
                            reason code: {r.reasonCode}
                          </span>
                        )}
                        {r.llmUnavailable && (
                          <span className="px-2 py-1 rounded border border-red-500/30 bg-red-500/10 font-mono text-red-300">
                            model unavailable — deterministic checks only
                          </span>
                        )}
                      </div>
                    )}

                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Hard-rule checks</div>
                      <div className="space-y-1.5">
                        {r.checks.map(c => (
                          <div key={c.key} className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                            <span className="font-mono text-zinc-400">{c.key}</span>
                            <span className={!c.verifiable ? 'text-amber-400' : c.passed ? 'text-emerald-400' : 'text-red-400'}>
                              {!c.verifiable ? '? unverifiable' : c.passed ? '✓ pass' : '✗ fail'}
                              {c.detail ? ` · ${c.detail}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {r.coverageComplete === false && r.coverageMissing.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-amber-400 mb-2">Missing provider evidence</div>
                        <div className="space-y-1.5">
                          {r.coverageMissing.map(token => (
                            <div key={token} className="text-xs bg-zinc-800/40 rounded-md px-3 py-2 font-mono text-[11px] text-amber-300">
                              {token}
                            </div>
                          ))}
                        </div>
                        <p className="text-[10px] text-zinc-500 mt-1.5">
                          The automatic adjudicator retries unresolved provider evidence; this diagnostic does not require or create a manual sign-off.
                        </p>
                      </div>
                    )}

                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">
                        {r.holdsBanApplies ? 'Contracted position-hold rule' : 'Position holds (informational)'}
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                          <span className="font-mono text-zinc-400">overnight_holds</span>
                          <span className="text-zinc-300">{r.overnightHoldCount} trade(s) held across a session close (16:00 CT)</span>
                        </div>
                        <div className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                          <span className="font-mono text-zinc-400">weekend_holds</span>
                          <span className="text-zinc-300">{r.weekendHoldCount} trade(s) spanning a weekend</span>
                        </div>
                      </div>
                    </div>

                    {r.gamblingFlags.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Gambling flags</div>
                        <div className="space-y-2">
                          {r.gamblingFlags.map((f, i) => (
                            <div
                              key={i}
                              className={`text-xs px-3 py-2 rounded-md border ${
                                f.severity === 'severe'
                                  ? 'bg-red-500/10 border-red-500/30 text-red-300'
                                  : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                              }`}
                            >
                              <div className="font-bold uppercase tracking-wider text-[10px] mb-1">
                                {f.severity} · {f.type}
                              </div>
                              <div>{f.detail}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {r.reviewOnlyModelFlags.length > 0 && (
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">
                          Model observations (review-only, not enforced)
                        </div>
                        <div className="space-y-2">
                          {r.reviewOnlyModelFlags.map((f, i) => (
                            <div key={i} className="text-xs px-3 py-2 rounded-md border bg-zinc-800/40 border-zinc-600 text-zinc-300">
                              <div className="font-bold uppercase tracking-wider text-[10px] mb-1">
                                {f.severity} · {f.type}
                              </div>
                              <div>{f.detail}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {r.violationsSummary && (
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Summary</div>
                        <p className="text-zinc-300 leading-relaxed">{r.violationsSummary}</p>
                      </div>
                    )}

                    {r.recommendedMessageToTrader && (
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Message to trader (evaluator draft)</div>
                        <p className="text-zinc-300 leading-relaxed whitespace-pre-wrap">{r.recommendedMessageToTrader}</p>
                      </div>
                    )}
                  </div>

                  <div className="px-6 py-4 border-t border-zinc-700 flex items-center justify-between gap-3">
                    <p className="text-[10px] text-zinc-500">
                      This report is provisional. The standard automatic adjudicator is queued and owns the final APPROVE or DENY.
                    </p>
                    <Button onClick={() => setEvalResult(null)}>Close</Button>
                  </div>
                </>
              )
            })()}
          </div>
        </div>
      )}
    </div>
  )
}
