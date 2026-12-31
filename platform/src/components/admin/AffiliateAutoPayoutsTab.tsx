'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

type Disposition =
  | 'nothing_owed'
  | 'missing_bank'
  | 'self_deal_hold'
  | 'tax_gated'
  | 'over_cap'
  | 'in_flight'
  | 'held'
  | 'under_min'
  | 'will_pay'

interface RosterRow {
  affiliateUserId: string
  name: string | null
  surname: string | null
  email: string
  affiliateCode: string | null
  hasBankInfo: boolean
  method: 'ach' | 'international_wire' | 'wise' | null
  bankName: string | null
  bankCountry: string | null
  accountType: string | null
  maskedAccount: string | null
  bankUpdatedAt: string | null
  taxFormOnFile: boolean
  taxFormType: string | null
  hasTaxFormFile: boolean
  earnedCents: number
  inflightCents: number
  sendingCents: number
  heldCents: number
  owedCents: number
  lifetimePaidCents: number
  paidCount: number
  lastPaidAt: string | null
  heldCount: number
  lastHeldReason: string | null
  disposition: Disposition
  blockReason: string | null
  payable: boolean
}

interface RosterResponse {
  affiliates: RosterRow[]
  totals: {
    affiliates: number
    withBankInfo: number
    totalOwedCents: number
    totalNextRunCents: number
    nextRunCount: number
    totalLifetimePaidCents: number
    totalSendingCents: number
    totalHeldCents: number
  }
  schedule: { label: string; nextRunIso: string; nextRunLabel: string }
  lastRun: { runMonth: string; startedAt: string | null; finishedAt: string | null; summary: any } | null
  mercurySendEnabled: boolean
  caps: { perAffiliateUsd: number; minUsd: number; taxThresholdUsd: number }
}

const usd = (cents: number) =>
  `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const fmtDate = (iso: string | null) => {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
  } catch {
    return '—'
  }
}

const DISPOSITION_STYLE: Record<Disposition, { label: string; cls: string }> = {
  will_pay: { label: 'Will pay', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  under_min: { label: 'Accruing', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  in_flight: { label: 'Sending', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  held: { label: 'Held', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
  tax_gated: { label: 'Tax form', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/30' },
  over_cap: { label: 'Over cap', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
  self_deal_hold: { label: 'Self-deal', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
  missing_bank: { label: 'No bank', cls: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30' },
  nothing_owed: { label: 'Nothing owed', cls: 'bg-zinc-500/10 text-zinc-400 border-zinc-600/30' },
}

function Stat({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4">
      <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${accent ?? 'text-white'}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-zinc-500">{sub}</div>}
    </div>
  )
}

export default function AffiliateAutoPayoutsTab() {
  const [data, setData] = useState<RosterResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [payingId, setPayingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  const [revealFor, setRevealFor] = useState<string | null>(null)
  const [revealBusy, setRevealBusy] = useState<string | null>(null)
  const [revealData, setRevealData] = useState<any | null>(null)
  const [revealError, setRevealError] = useState<string | null>(null)

  const revealBank = useCallback(async (affiliateUserId: string) => {
    setRevealBusy(affiliateUserId)
    setRevealError(null)
    setRevealData(null)
    try {
      const res = await fetch(`/api/admin/affiliate-payment-method/${affiliateUserId}`)
      const json = await res.json()
      if (!res.ok) {
        setRevealError(json?.error || 'Could not load payout details')
        setRevealFor(affiliateUserId)
        return
      }
      setRevealData(json)
      setRevealFor(affiliateUserId)
    } catch {
      setRevealError('Could not load payout details')
      setRevealFor(affiliateUserId)
    } finally {
      setRevealBusy(null)
    }
  }, [])

  const closeReveal = useCallback(() => {
    setRevealFor(null)
    setRevealData(null)
    setRevealError(null)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/affiliate-auto-payouts', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json?.error || 'Failed to load')
      setData(json)
    } catch (e: any) {
      setError(e?.message || 'Failed to load roster')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const payNow = useCallback(
    async (row: RosterRow) => {
      const railLabel =
        row.method === 'wise' ? 'Wise (international)'
          : row.method === 'international_wire' ? 'international wire'
          : 'ACH'
      const gateNote =
        row.method === 'wise'
          ? 'This hands the send to Wise — it completes after the SCA-signed fund call and Wise processing.'
          : 'This hands the send to Mercury — a second approver must still confirm it with 2FA in the Mercury app.'
      const ok = window.confirm(
        `Pay ${row.name || row.email} their full owed balance of ${usd(row.owedCents)} now via ${railLabel}?\n\n${gateNote}`,
      )
      if (!ok) return
      setPayingId(row.affiliateUserId)
      setNotice(null)
      try {
        const res = await fetch(`/api/admin/affiliate-auto-payouts/${row.affiliateUserId}/pay-now`, { method: 'POST' })
        const json = await res.json()
        if (!res.ok) throw new Error(json?.error || 'Pay Now failed')
        setNotice({ kind: 'success', text: `${row.email}: ${json.message || 'Sent.'}` })
        await load()
      } catch (e: any) {
        setNotice({ kind: 'error', text: `${row.email}: ${e?.message || 'Pay Now failed'}` })
      } finally {
        setPayingId(null)
      }
    },
    [load],
  )

  const rows = data?.affiliates ?? []
  const totals = data?.totals
  const lastRunSummary = data?.lastRun?.summary

  const sortedRows = useMemo(() => rows, [rows])

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Affiliate Auto Payouts</h2>
        <p className="text-xs text-zinc-500 mt-1">
          Affiliates are paid <span className="text-zinc-300">100% of owed commission</span> (no 80/20 split) on the 1st
          of each month via Mercury, but only once they&apos;re owed{' '}
          <span className="text-zinc-300">≥ {data ? usd(data.caps.minUsd * 100) : '$300'}</span> — smaller balances
          accrue until they clear that floor. Pay Now overrides only the schedule; the {data ? usd(data.caps.minUsd * 100) : '$300'}{' '}
          minimum, self-deal screen, W-9 gate, and {data ? usd(data.caps.perAffiliateUsd * 100) : '$7,500'} cap still
          apply, and Mercury 2FA is the final gate.
        </p>
      </div>

      {notice && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            notice.kind === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {notice.text}
        </div>
      )}

      { }
      <div className="grid gap-4 md:grid-cols-3">
        <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4 md:col-span-1">
          <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Next auto-pay run</div>
          <div className="mt-1 text-xl font-semibold text-white">{data?.schedule.nextRunLabel ?? '—'}</div>
          <div className="mt-0.5 text-xs text-zinc-500">{data?.schedule.label ?? '1st of every month · 3:00 PM PT'}</div>
          <div className="mt-3 flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                data?.mercurySendEnabled
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${data?.mercurySendEnabled ? 'bg-emerald-400' : 'bg-rose-400'}`} />
              {data?.mercurySendEnabled ? 'Auto-send ON' : 'Auto-send OFF (kill switch)'}
            </span>
          </div>
        </div>

        <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4 md:col-span-2">
          <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Last run</div>
          {data?.lastRun ? (
            <div className="mt-1 text-sm text-zinc-300">
              <span className="font-semibold text-white">{data.lastRun.runMonth}</span>
              {lastRunSummary && typeof lastRunSummary.totalPaidUsd === 'number' && (
                <>
                  {' '}
                  · paid{' '}
                  <span className="text-emerald-300">
                    ${lastRunSummary.totalPaidUsd.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </span>{' '}
                  to {lastRunSummary.paidCount ?? 0} affiliate{(lastRunSummary.paidCount ?? 0) === 1 ? '' : 's'}
                </>
              )}
              <div className="mt-1 text-xs text-zinc-500">
                {data.lastRun.finishedAt ? `finished ${new Date(data.lastRun.finishedAt).toLocaleString()}` : 'in progress'}
                {lastRunSummary && (
                  <>
                    {Array.isArray(lastRunSummary.held) && lastRunSummary.held.length > 0 && ` · ${lastRunSummary.held.length} held`}
                    {Array.isArray(lastRunSummary.missingBankInfo) && lastRunSummary.missingBankInfo.length > 0 && ` · ${lastRunSummary.missingBankInfo.length} missing bank`}
                    {Array.isArray(lastRunSummary.taxGated) && lastRunSummary.taxGated.length > 0 && ` · ${lastRunSummary.taxGated.length} tax-gated`}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="mt-1 text-sm text-zinc-500">No runs recorded yet.</div>
          )}
        </div>
      </div>

      { }
      {totals && (
        <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Going to pay next run"
            value={usd(totals.totalNextRunCents)}
            sub={`${totals.nextRunCount} affiliate${totals.nextRunCount === 1 ? '' : 's'}`}
            accent="text-emerald-300"
          />
          <Stat label="Paid to date" value={usd(totals.totalLifetimePaidCents)} sub="lifetime, all affiliates" />
          <Stat
            label="Sending"
            value={usd(totals.totalSendingCents)}
            sub={totals.totalHeldCents > 0 ? `+ ${usd(totals.totalHeldCents)} held for review` : 'awaiting Mercury 2FA'}
            accent="text-amber-300"
          />
          <Stat
            label="Bank info on file"
            value={`${totals.withBankInfo} / ${totals.affiliates}`}
            sub="affiliates enrolled"
          />
        </div>
      )}

      { }
      <div>
        <div className="flex items-center justify-between mb-3">
          <div className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Affiliate Roster</div>
          <button
            onClick={load}
            disabled={loading}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 transition-colors disabled:opacity-40"
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {error ? (
          <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-6 text-sm text-rose-300">{error}</div>
        ) : loading && !data ? (
          <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-12 text-center text-sm text-zinc-500">
            Loading roster…
          </div>
        ) : sortedRows.length === 0 ? (
          <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-12 text-center text-sm text-zinc-500">
            No affiliates with bank info or commission history yet.
          </div>
        ) : (
          <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-zinc-700/50">
                  {['Affiliate', 'Bank on file', 'Owed (next run)', 'Paid to date', 'Sending / held', 'Tax', 'Status', ''].map(h => (
                    <th key={h} className="text-left py-3 px-4 text-[11px] font-medium uppercase tracking-wider text-zinc-500 whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedRows.map(row => {
                  const ds = DISPOSITION_STYLE[row.disposition]
                  const busy = payingId === row.affiliateUserId
                  return (
                    <tr key={row.affiliateUserId} className="border-b border-zinc-800/60 last:border-0 hover:bg-zinc-800/20">
                      { }
                      <td className="py-3 px-4 align-top">
                        <div className="text-sm font-medium text-white">
                          {[row.name, row.surname].filter(Boolean).join(' ') || row.email}
                        </div>
                        <div className="text-xs text-zinc-500">{row.email}</div>
                        {row.affiliateCode && (
                          <div className="text-[11px] text-zinc-600 font-mono mt-0.5">{row.affiliateCode}</div>
                        )}
                      </td>

                      { }
                      <td className="py-3 px-4 align-top">
                        {row.hasBankInfo ? (
                          <div className="text-xs space-y-0.5">
                            <div className="text-zinc-300 uppercase font-medium">
                              {row.method === 'wise' ? 'Wise' : row.method === 'international_wire' ? 'Wire' : 'ACH'}
                              {row.accountType ? ` · ${row.accountType}` : ''}
                            </div>
                            <div className="font-mono text-zinc-400">{row.maskedAccount || '••••'}</div>
                            <div className="text-zinc-600">
                              {[row.bankName, row.bankCountry].filter(Boolean).join(' · ') || '—'}
                            </div>
                            <button
                              type="button"
                              onClick={() => revealBank(row.affiliateUserId)}
                              disabled={revealBusy === row.affiliateUserId}
                              className="mt-1 text-[11px] text-sky-400 hover:text-sky-300 underline underline-offset-2 disabled:opacity-50"
                            >
                              {revealBusy === row.affiliateUserId ? 'Loading…' : 'Show full details'}
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-zinc-600">— none —</span>
                        )}
                      </td>

                      { }
                      <td className="py-3 px-4 align-top">
                        <div className={`text-sm font-semibold ${row.owedCents > 0 ? 'text-emerald-300' : 'text-zinc-500'}`}>
                          {usd(row.owedCents)}
                        </div>
                        {row.earnedCents !== row.owedCents && (
                          <div className="text-[11px] text-zinc-600">earned {usd(row.earnedCents)}</div>
                        )}
                      </td>

                      { }
                      <td className="py-3 px-4 align-top">
                        <div className="text-sm text-zinc-200">{usd(row.lifetimePaidCents)}</div>
                        <div className="text-[11px] text-zinc-600">
                          {row.paidCount > 0 ? `${row.paidCount} payout${row.paidCount === 1 ? '' : 's'} · last ${fmtDate(row.lastPaidAt)}` : 'never paid'}
                        </div>
                      </td>

                      { }
                      <td className="py-3 px-4 align-top">
                        {row.sendingCents > 0 && (
                          <div
                            className="text-sm text-amber-300"
                            title={
                              row.method === 'wise'
                                ? 'Handed to Wise — completes after SCA + Wise processing'
                                : 'Handed to Mercury — completes automatically once 2FA is approved'
                            }
                          >
                            {usd(row.sendingCents)} <span className="text-[11px] text-zinc-500">sending</span>
                          </div>
                        )}
                        {row.heldCents > 0 && (
                          <div className="text-sm text-rose-300" title="Parked for manual review — does not auto-send">
                            {usd(row.heldCents)} <span className="text-[11px] text-zinc-500">held</span>
                          </div>
                        )}
                        {row.sendingCents === 0 && row.heldCents === 0 && <span className="text-sm text-zinc-600">—</span>}
                      </td>

                      { }
                      <td className="py-3 px-4 align-top">
                        {row.taxFormOnFile ? (
                          <div className="space-y-0.5">
                            <span className="text-[11px] text-emerald-300 uppercase">{row.taxFormType || 'on file'}</span>
                            {row.hasTaxFormFile && (
                              <a
                                href={`/api/admin/affiliate-tax-form/${row.affiliateUserId}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="block text-[11px] text-sky-400 hover:text-sky-300 underline"
                              >
                                View form
                              </a>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-zinc-600">—</span>
                        )}
                      </td>

                      { }
                      <td className="py-3 px-4 align-top">
                        <span
                          title={row.blockReason || undefined}
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${ds.cls}`}
                        >
                          {ds.label}
                        </span>
                        {(row.disposition === 'self_deal_hold' || row.disposition === 'held') && row.lastHeldReason && (
                          <div className="text-[11px] text-rose-400/80 mt-1 max-w-[180px]">{row.lastHeldReason}</div>
                        )}
                      </td>

                      { }
                      <td className="py-3 px-4 align-top text-right">
                        <button
                          onClick={() => payNow(row)}
                          disabled={!row.payable || busy}
                          title={row.payable ? 'Pay full owed balance now' : row.blockReason || 'Cannot pay'}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-30 disabled:cursor-not-allowed whitespace-nowrap"
                        >
                          {busy ? 'Sending…' : 'Pay Now'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[11px] text-zinc-600 mt-3">
          Account numbers show as ••last4 until you press <span className="text-zinc-400">Show full details</span>, which
          reveals the full payout details for manual sending and records who viewed them. Pay Now sends the full owed
          balance and creates one approved payout row (visible in the <span className="text-zinc-400">Aff Payouts</span>{' '}
          tab) — Mercury&apos;s second-approver 2FA must still confirm it before money moves.
        </p>
      </div>

      {revealFor && (
        <BankDetailsModal data={revealData} error={revealError} onClose={closeReveal} />
      )}

      <WalletRedemptionsSection />
    </div>
  )
}

function CopyRow({ label, value }: { label: string; value: string | null | undefined }) {
  const [copied, setCopied] = useState(false)
  if (!value) return null
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-zinc-800/60 last:border-0">
      <span className="text-[11px] uppercase tracking-wide text-zinc-500 shrink-0 pt-0.5">{label}</span>
      <span className="flex items-center gap-2 min-w-0">
        <span className="font-mono text-sm text-zinc-100 break-all text-right">{value}</span>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(value).then(
              () => { setCopied(true); setTimeout(() => setCopied(false), 1200) },
              () => {},
            )
          }}
          className="text-[10px] text-sky-400 hover:text-sky-300 shrink-0"
        >
          {copied ? 'copied' : 'copy'}
        </button>
      </span>
    </div>
  )
}

function BankDetailsModal({
  data, error, onClose,
}: { data: any | null; error: string | null; onClose: () => void }) {
  const isWise = data?.method === 'wise'
  const isWire = data?.method === 'international_wire'
  const addr = data?.address ?? {}
  const addrLine = [addr.line1, addr.line2, addr.city, addr.state, addr.postalCode, addr.country]
    .filter(Boolean).join(', ')

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Payout details</h3>
            {data?.affiliate && (
              <p className="text-xs text-zinc-500 mt-0.5">
                {data.affiliate.name || data.affiliate.email}
                {data.affiliate.affiliateCode ? ` · ${data.affiliate.affiliateCode}` : ''}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} className="text-zinc-500 hover:text-zinc-300 text-lg leading-none">
            ×
          </button>
        </div>

        {error ? (
          <p className="text-sm text-amber-300">{error}</p>
        ) : !data ? (
          <p className="text-sm text-zinc-500">Loading…</p>
        ) : (
          <>
            <div className="rounded-lg bg-zinc-950/60 px-3 py-1">
              <CopyRow label="Method" value={isWise ? 'Wise' : isWire ? 'International wire' : 'ACH'} />
              <CopyRow label="Account holder" value={data.accountHolderName} />
              <CopyRow label="Bank" value={data.bankName} />
              {isWise ? (
                <>
                  <CopyRow label="Wise email" value={data.wiseEmail} />
                  <CopyRow label="Currency" value={data.wiseCurrency} />
                  <CopyRow label="Country" value={data.wiseCountry} />
                </>
              ) : isWire ? (
                <>
                  <CopyRow label="IBAN" value={data.iban} />
                  <CopyRow label="SWIFT/BIC" value={data.swiftBic} />
                  <CopyRow label="Bank country" value={data.bankCountry} />
                </>
              ) : (
                <>
                  <CopyRow label="Routing" value={data.routingNumber} />
                  <CopyRow label="Account" value={data.accountNumber} />
                  <CopyRow label="Type" value={data.accountType} />
                </>
              )}
              <CopyRow label="Address" value={addrLine || null} />
            </div>
            <p className="text-[11px] text-zinc-600 mt-3">
              This view is recorded in the admin audit log. Nothing here sends money — create the payee in Mercury and
              send from there, then log the payment in the Aff Payouts tab.
            </p>
          </>
        )}
      </div>
    </div>
  )
}

function WalletRedemptionsSection() {
  const [data, setData] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const res = await fetch('/api/admin/affiliate-redemptions', { cache: 'no-store' })
        const json = await res.json()
        if (!res.ok) throw new Error(json?.error || 'Failed to load')
        if (alive) setData(json)
      } catch (e: any) {
        if (alive) setError(e?.message || 'Failed to load redemptions')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [])

  const providerName = (p?: string | null) =>
    p === 'wealthcharts' ? 'WealthCharts' : p === 'volumetrica' ? 'DeepCharts' : '—'
  const stats = data?.stats
  const rows: any[] = data?.redemptions ?? []

  return (
    <div className="bg-zinc-900/50 border border-zinc-800 rounded-2xl p-5">
      <div>
        <h3 className="text-base font-semibold text-white">Wallet Redemptions</h3>
        <p className="text-xs text-zinc-500 mt-1">
          Affiliates spending commission credit on evaluations — tracked from{' '}
          <span className="text-zinc-300">July 21, 2026</span> forward. Full sticker price, platform chosen by the
          affiliate, account stamped <span className="text-zinc-300">Affiliate Redemption</span>. A failed row charged
          nothing (the consume is all-or-nothing).
        </p>
      </div>

      {loading ? (
        <div className="mt-4 text-sm text-zinc-500">Loading redemptions…</div>
      ) : error ? (
        <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">{error}</div>
      ) : (
        <>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Accounts granted" value={String(stats?.granted ?? 0)} accent="text-emerald-300" />
            <Stat label="Credit redeemed" value={usd(stats?.grantedCents ?? 0)} sub="deducted from commission" />
            <Stat label="Failed attempts" value={String(stats?.failed ?? 0)} sub="nothing charged" accent={stats?.failed ? 'text-rose-300' : undefined} />
            <Stat label="In flight" value={String(stats?.processing ?? 0)} />
          </div>

          {rows.length === 0 ? (
            <div className="mt-4 text-sm text-zinc-500">No redemptions recorded yet.</div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-800 text-[11px] uppercase tracking-wider text-zinc-500">
                    <th className="py-2 pr-4 font-medium">Date</th>
                    <th className="py-2 pr-4 font-medium">Affiliate</th>
                    <th className="py-2 pr-4 font-medium">Account</th>
                    <th className="py-2 pr-4 font-medium">Platform</th>
                    <th className="py-2 pr-4 font-medium text-right">Credit</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const s = String(r.status)
                    const pill =
                      s === 'paid'
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : s === 'failed'
                          ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                          : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    return (
                      <tr key={r.id} className="border-b border-zinc-800/60">
                        <td className="py-2.5 pr-4 whitespace-nowrap text-zinc-400">
                          {new Date(r.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                        </td>
                        <td className="py-2.5 pr-4 text-zinc-200">{r.affiliateEmail || r.affiliateUserId}</td>
                        <td className="py-2.5 pr-4 text-zinc-300">
                          {(r.accountSize || '—').toUpperCase()} {r.billingStyle || ''}
                          {r.grantedAccountId && (
                            <span className="block text-[11px] text-zinc-600">{r.grantedAccountId}{r.accountStatus ? ` · ${r.accountStatus}` : ''}</span>
                          )}
                        </td>
                        <td className="py-2.5 pr-4 text-zinc-300">{providerName(r.provider)}</td>
                        <td className="py-2.5 pr-4 text-right font-medium text-white">{usd(r.amountCents)}</td>
                        <td className="py-2.5 pr-4">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${pill}`}>
                            {s === 'paid' ? 'Granted' : s === 'failed' ? 'Failed' : 'Processing'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}
