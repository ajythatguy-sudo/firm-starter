'use client'

import { useState, useEffect, useRef } from 'react'

interface ParsedMentomStatement {
  processor: 'mentom'
  period: string
  grossSalesCents: number
  salesCount: number
  creditsCents: number
  creditsCount: number
  netSalesCents: number
  discountDueCents: number
  processorCostCents: number
  fees: {
    interchangeCents: number
    cardBrandCents: number
    authTxnCents: number
    otherCents: number
    totalFeesDueCents: number
    chargebackFeesCents: number
    prearbCents: number
    masReversalCents: number
  }
  chargebacks: {
    principalNetCents: number
    count: number
    reversalsCents: number
    reversalsCount: number
    feesCents: number
  }
  netDepositedCents: number
  amountDeductedCents: number
  adjustmentsCents: number
  reserve: {
    fundedCents: number
    releasedCents: number
    balanceCents: number
  }
  effectiveFeeRate: number
  warnings: Array<{ code: string; field: string; line?: number; severity: 'blocking' | 'warn' }>
  reconciliation: { ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string }> }
}

interface ParseResponse {
  parsed: ParsedMentomStatement
  sourceFilename: string | null
  text: string
}

interface StatementRecord {
  id: string
  processor: string
  period: string
  status: 'preview' | 'confirmed'
  grossSalesCents: number
  salesCount: number
  creditsCents: number
  netSalesCents: number
  discountDueCents: number
  totalFeesDueCents: number
  processorCostCents: number
  chargebacksCents: number
  chargebacksCount: number
  reversalsCents: number
  netDepositedCents: number
  amountDeductedCents: number
  reserveFundedCents: number
  reserveReleasedCents: number
  reserveBalanceCents: number
  effectiveFeeRate: number
  reconciles: boolean
  sourceFilename: string | null
  confirmedBy: string | null
  confirmedAt: string | null
  importedAt: string | null
  warnings: Array<{ code: string; field: string; severity: string }>
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

function formatMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  return `$${n.toFixed(2)}`
}

function formatRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—'
  return `${(rate * 100).toFixed(2)}%`
}

export default function ProcessorStatementsTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [statements, setStatements] = useState<StatementRecord[]>([])
  const [loadingList, setLoadingList] = useState(false)

  const [preview, setPreview] = useState<ParseResponse | null>(null)
  const [parsing, setParsing] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [saving, setSaving] = useState(false)

  const [busyPeriod, setBusyPeriod] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    void loadStatements()

  }, [])

  async function loadStatements() {
    setLoadingList(true)
    try {
      const r = await fetch('/api/admin/processor-statements')
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Failed to load statements')
      setStatements(Array.isArray(j.statements) ? j.statements : [])
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load statements')
      setStatements([])
    } finally {
      setLoadingList(false)
    }
  }

  async function parseFile(file: File) {
    if (!file) return
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      showToast('error', 'Please drop a Mentom statement PDF')
      return
    }
    setParsing(true)
    setPreview(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const r = await fetch('/api/admin/processor-statements/parse', {
        method: 'POST',
        body: fd,
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Failed to parse statement')
      setPreview(j as ParseResponse)
      if (j?.parsed?.reconciliation?.ok === false) {
        showToast('error', 'Parsed, but the statement does not reconcile')
      }
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to parse statement')
      setPreview(null)
    } finally {
      setParsing(false)
    }
  }

  function onFilePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) void parseFile(file)

    e.target.value = ''
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void parseFile(file)
  }

  async function saveDraft() {
    if (!preview) return
    setSaving(true)
    try {
      const r = await fetch('/api/admin/processor-statements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: preview.text,
          sourceFilename: preview.sourceFilename ?? undefined,
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Failed to save draft')
      showToast('success', `Saved draft for ${j?.record?.period || preview.parsed.period}`)
      setPreview(null)
      await loadStatements()
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to save draft')
    } finally {
      setSaving(false)
    }
  }

  async function confirmStatement(period: string) {
    setBusyPeriod(period)
    try {
      const r = await fetch(`/api/admin/processor-statements/${encodeURIComponent(period)}/confirm`, {
        method: 'POST',
      })
      const j = await r.json().catch(() => ({}))
      if (r.status === 409 || j?.reason === 'does_not_reconcile') {
        showToast('error', 'Does not reconcile')
        if (j?.record) {
          setStatements(prev => prev.map(s => (s.period === period ? j.record : s)))
        }
        return
      }
      if (r.status === 404 || j?.reason === 'not_found') {
        showToast('error', 'Statement not found')
        await loadStatements()
        return
      }
      if (!r.ok || !j?.ok) throw new Error(j?.error || 'Failed to confirm statement')
      showToast('success', `Confirmed ${period} — KPIs now use these figures`)
      await loadStatements()
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to confirm statement')
    } finally {
      setBusyPeriod(null)
    }
  }

  async function deleteStatement(period: string) {
    if (!confirm(`Delete the ${period} processor statement? This removes the imported figures for that month.`)) return
    setBusyPeriod(period)
    try {
      const r = await fetch(`/api/admin/processor-statements/${encodeURIComponent(period)}`, {
        method: 'DELETE',
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || j?.ok === false) throw new Error(j?.error || 'Failed to delete statement')
      showToast('success', `Deleted ${period}`)
      await loadStatements()
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to delete statement')
    } finally {
      setBusyPeriod(null)
    }
  }

  const p = preview?.parsed
  const reconciles = p?.reconciliation?.ok === true

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white mb-1">Processor Statements — Mentom</h2>
        <p className="text-sm text-zinc-400">
          Import the monthly Mentom processor statement PDF. We parse the figures, reconcile them against the totals printed on the statement, and once you <span className="text-zinc-300">confirm</span> a month, the closed-month KPIs use the exact statement numbers.
        </p>
      </div>

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-xs text-zinc-400">
        <span className="text-zinc-300 font-semibold">How this drives KPIs:</span>{' '}
        Confirmed statements drive the closed-month KPIs exactly. Months without a confirmed statement use a calibrated estimate.
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <label className="block text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Import statement PDF</label>
        <div
          onDragOver={e => { e.preventDefault(); setDragging(true) }}
          onDragLeave={e => { e.preventDefault(); setDragging(false) }}
          onDrop={onDrop}
          onClick={() => !parsing && fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !parsing) fileInputRef.current?.click() }}
          className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-10 text-center cursor-pointer transition-colors ${
            dragging ? 'border-red-500/70 bg-red-950/20' : 'border-zinc-700 hover:border-zinc-600 bg-zinc-950'
          } ${parsing ? 'opacity-60 cursor-wait' : ''}`}
        >
          <svg className="w-8 h-8 text-zinc-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
          </svg>
          <div className="text-sm text-zinc-300">
            {parsing ? 'Parsing statement…' : <><span className="font-semibold text-white">Drop the Mentom statement PDF</span> here, or click to browse</>}
          </div>
          <div className="text-xs text-zinc-500">PDF only · nothing is saved until you click “Save draft”</div>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={onFilePicked}
            disabled={parsing}
          />
        </div>
      </div>

      { }
      {p && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-lg font-semibold text-white">
                Preview — {p.period}
                <span className="ml-2 text-xs font-medium px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 uppercase">{p.processor}</span>
              </h3>
              <div className="text-xs text-zinc-500 mt-0.5">{preview?.sourceFilename || 'uploaded statement'}</div>
            </div>
            <div className="text-right">
              <div className="text-xs text-zinc-500 uppercase tracking-wide">Processor cost</div>
              <div className="text-2xl font-bold text-white">{formatMoney(p.processorCostCents / 100)}</div>
              <div className="text-xs text-zinc-400">Effective fee rate {formatRate(p.effectiveFeeRate)}</div>
            </div>
          </div>

          <div className="px-6 py-5 grid grid-cols-1 md:grid-cols-2 gap-5">
            { }
            <PreviewGroup title="Revenue">
              <Row label="Gross sales" value={formatMoney(p.grossSalesCents / 100)} sub={`${p.salesCount} sales`} />
              <Row label="Credits / refunds" value={formatMoney(p.creditsCents / 100)} sub={`${p.creditsCount} credits`} />
              <Row label="Net sales" value={formatMoney(p.netSalesCents / 100)} emphasize />
            </PreviewGroup>

            { }
            <PreviewGroup title="Cost (fees)">
              <Row label="Discount / MDR due" value={formatMoney(p.discountDueCents / 100)} />
              <Row label="Interchange" value={formatMoney(p.fees.interchangeCents / 100)} />
              <Row label="Card brand" value={formatMoney(p.fees.cardBrandCents / 100)} />
              <Row label="Auth / transaction" value={formatMoney(p.fees.authTxnCents / 100)} />
              <Row label="Other fees" value={formatMoney(p.fees.otherCents / 100)} />
              <Row label="Total fees due" value={formatMoney(p.fees.totalFeesDueCents / 100)} emphasize />
              <Row label="Processor cost" value={formatMoney(p.processorCostCents / 100)} emphasize accent />
            </PreviewGroup>

            { }
            <PreviewGroup title="Chargebacks">
              <Row label="Count" value={String(p.chargebacks.count)} />
              <Row label="Principal (net)" value={formatMoney(p.chargebacks.principalNetCents / 100)} />
              <Row label="Reversals" value={formatMoney(p.chargebacks.reversalsCents / 100)} sub={`${p.chargebacks.reversalsCount} reversals`} />
              <Row label="Chargeback fees" value={formatMoney(p.chargebacks.feesCents / 100)} />
              <Row label="Pre-arbitration" value={formatMoney(p.fees.prearbCents / 100)} />
              <Row label="MAS reversal" value={formatMoney(p.fees.masReversalCents / 100)} />
            </PreviewGroup>

            { }
            <PreviewGroup title="Cash">
              <Row label="Net deposited" value={formatMoney(p.netDepositedCents / 100)} emphasize />
              <Row label="Amount deducted" value={formatMoney(p.amountDeductedCents / 100)} />
              <Row label="Adjustments" value={formatMoney(p.adjustmentsCents / 100)} />
            </PreviewGroup>

            { }
            <PreviewGroup title="Reserve">
              <Row label="Funded this period" value={formatMoney(p.reserve.fundedCents / 100)} />
              <Row label="Released this period" value={formatMoney(p.reserve.releasedCents / 100)} />
              <Row label="Balance held" value={formatMoney(p.reserve.balanceCents / 100)} emphasize />
            </PreviewGroup>
          </div>

          { }
          <div className="px-6 py-5 border-t border-zinc-800">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">Reconciliation</h4>
              <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${reconciles ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-800/50' : 'bg-red-950/50 text-red-300 border border-red-800/50'}`}>
                {reconciles ? '✓ Reconciles' : '✗ Does not reconcile'}
              </span>
            </div>
            <ul className="space-y-1.5">
              {p.reconciliation.checks.map((c, i) => (
                <li key={i} className="flex items-start gap-2 text-sm">
                  <span className={c.ok ? 'text-emerald-400' : 'text-red-400'}>{c.ok ? '✓' : '✗'}</span>
                  <span className="text-zinc-300">
                    <span className="font-medium text-zinc-200">{c.name}</span>
                    <span className="text-zinc-500"> — {c.detail}</span>
                  </span>
                </li>
              ))}
              {p.reconciliation.checks.length === 0 && (
                <li className="text-sm text-zinc-500">No reconciliation checks reported.</li>
              )}
            </ul>

            {p.warnings.length > 0 && (
              <div className="mt-4">
                <h5 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 mb-2">Warnings</h5>
                <ul className="space-y-1.5">
                  {p.warnings.map((w, i) => (
                    <li
                      key={i}
                      className={`flex items-start gap-2 text-xs rounded-md px-2.5 py-1.5 ${
                        w.severity === 'blocking'
                          ? 'bg-red-950/30 border border-red-800/40 text-red-200'
                          : 'bg-amber-950/30 border border-amber-800/40 text-amber-200'
                      }`}
                    >
                      <span className="font-semibold uppercase">{w.severity}</span>
                      <span>
                        <span className="font-mono">{w.code}</span>
                        <span className="opacity-70"> · {w.field}{w.line ? ` (line ${w.line})` : ''}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!reconciles && (
              <div className="mt-4 bg-red-950/30 border border-red-800/50 rounded-lg px-3 py-2 text-xs text-red-200">
                Statement does not reconcile — cannot confirm. You can still save it as a draft to review, but it will not drive KPIs until it reconciles.
              </div>
            )}
          </div>

          <div className="px-6 py-4 border-t border-zinc-800 flex justify-end gap-2">
            <button
              onClick={() => setPreview(null)}
              disabled={saving}
              className="px-4 py-2 text-sm text-zinc-300 hover:text-white disabled:opacity-50"
            >
              Discard
            </button>
            <button
              onClick={saveDraft}
              disabled={saving}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-zinc-700 disabled:cursor-not-allowed text-white rounded-lg text-sm font-semibold transition-colors"
            >
              {saving ? 'Saving…' : 'Save draft'}
            </button>
          </div>
        </div>
      )}

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-white">Imported statements</h3>
          <button
            onClick={() => void loadStatements()}
            disabled={loadingList}
            className="text-xs text-zinc-400 hover:text-white disabled:opacity-50"
          >
            {loadingList ? 'Loading…' : 'Refresh'}
          </button>
        </div>

        {statements.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-zinc-500">
            {loadingList ? 'Loading statements…' : 'No statements imported yet. Drop a Mentom PDF above to begin.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">Period</th>
                  <th className="px-4 py-3 text-left font-semibold">Status</th>
                  <th className="px-4 py-3 text-right font-semibold">Gross</th>
                  <th className="px-4 py-3 text-right font-semibold">Processor cost</th>
                  <th className="px-4 py-3 text-right font-semibold">Chargebacks</th>
                  <th className="px-4 py-3 text-right font-semibold">Reserve bal.</th>
                  <th className="px-4 py-3 text-right font-semibold">Eff. rate</th>
                  <th className="px-4 py-3 text-center font-semibold">Reconciles</th>
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {statements.map(s => {
                  const busy = busyPeriod === s.period
                  const confirmed = s.status === 'confirmed'
                  return (
                    <tr key={s.id} className="hover:bg-zinc-800/40">
                      <td className="px-4 py-3 text-zinc-200 font-medium whitespace-nowrap">
                        {s.period}
                        {s.sourceFilename && (
                          <div className="text-xs text-zinc-500 font-normal">{s.sourceFilename}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full ${
                          confirmed
                            ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-800/50'
                            : 'bg-amber-950/50 text-amber-300 border border-amber-800/50'
                        }`}>
                          {confirmed ? 'confirmed' : 'preview'}
                        </span>
                        {confirmed && s.confirmedAt && (
                          <div className="text-xs text-zinc-500 mt-0.5" title={s.confirmedBy || undefined}>
                            {formatDate(s.confirmedAt)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right text-zinc-200">{formatMoney(s.grossSalesCents / 100)}</td>
                      <td className="px-4 py-3 text-right text-zinc-200 font-semibold">{formatMoney(s.processorCostCents / 100)}</td>
                      <td className="px-4 py-3 text-right text-zinc-300 whitespace-nowrap">
                        {s.chargebacksCount > 0 ? (
                          <span><span className="text-amber-400">{s.chargebacksCount}</span> · {formatMoney(s.chargebacksCents / 100)}</span>
                        ) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right text-zinc-300">{formatMoney(s.reserveBalanceCents / 100)}</td>
                      <td className="px-4 py-3 text-right text-zinc-300">{formatRate(s.effectiveFeeRate)}</td>
                      <td className="px-4 py-3 text-center">
                        <span className={s.reconciles ? 'text-emerald-400' : 'text-red-400'}>{s.reconciles ? '✓' : '✗'}</span>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="flex justify-end gap-2">
                          <button
                            onClick={() => void confirmStatement(s.period)}
                            disabled={busy || confirmed || !s.reconciles}
                            title={
                              confirmed ? 'Already confirmed'
                                : !s.reconciles ? 'Statement does not reconcile — cannot confirm'
                                : 'Confirm so KPIs use these figures'
                            }
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-zinc-700 disabled:cursor-not-allowed text-white rounded-md text-xs font-semibold transition-colors"
                          >
                            {busy ? '…' : confirmed ? 'Confirmed' : 'Confirm'}
                          </button>
                          <button
                            onClick={() => void deleteStatement(s.period)}
                            disabled={busy}
                            className="px-3 py-1.5 bg-zinc-800 hover:bg-red-900/60 disabled:bg-zinc-700 disabled:cursor-not-allowed text-zinc-300 hover:text-red-200 rounded-md text-xs font-semibold transition-colors"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function PreviewGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-4">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 mb-3">{title}</h4>
      <dl className="space-y-1.5">{children}</dl>
    </div>
  )
}

function Row({
  label,
  value,
  sub,
  emphasize,
  accent,
}: {
  label: string
  value: string
  sub?: string
  emphasize?: boolean
  accent?: boolean
}) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${emphasize ? 'border-t border-zinc-800 pt-1.5 mt-1.5' : ''}`}>
      <dt className="text-sm text-zinc-400">
        {label}
        {sub && <span className="block text-xs text-zinc-600">{sub}</span>}
      </dt>
      <dd className={`text-sm tabular-nums ${accent ? 'text-white font-bold' : emphasize ? 'text-zinc-100 font-semibold' : 'text-zinc-200'}`}>
        {value}
      </dd>
    </div>
  )
}
