'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { accountMaxPayoutGross } from '@/lib/accountRules'

interface ProximityItem {
  accountId: string
  email: string
  name: string
  accountType: string
  accountSize: number
  volAccountId: string | null
  goal: 'funded_payout' | 'eval_pass'
  tradingDays: number
  winningDays: number
  cycleProfit: number
  profitTarget: number
  daysToGo: number | null
  amountToGo: number | null
  pace: number | null
  estEligibleDate: string | null
  eligibleNow: boolean
  kycStatus: string | null
  flags: string[]
  countSource: string
}
interface ProximityResponse {
  items: ProximityItem[]
  total: number
  lastComputed: string | null
  counts: { funded: number; eval: number; eligibleNow: number; eligibleAndKyc: number; readyKycPending: number }
}
interface RecentlyPaidItem {
  payoutId: string
  accountId: string
  email: string
  name: string
  accountType: string
  accountSize: number
  amount: number
  status: string
  provider: string | null
  tradingDays: number
  winningDays: number
  kycStatus: string | null
  rejectionReason: string | null
  paidAt: string | null
  reviewedAt: string | null
  createdAt: string | null
}
interface RecentlyPaidResponse {
  items: RecentlyPaidItem[]
  total: number
  windowDays: number
  counts: { paid: number; approved: number; totalPaidAmount: number }
}

type Tab = 'funded_payout' | 'eval_pass' | 'recently_paid'

function kycPill(status: string | null) {
  const s = (status || '').toLowerCase()
  if (s === 'approved') return { label: 'KYC ✓', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' }
  if (s === 'rejected') return { label: 'KYC rejected', cls: 'bg-red-500/15 text-red-300 border-red-500/30' }
  if (s === 'in_review') return { label: 'KYC review', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' }
  if (s === 'pending') return { label: 'KYC pending', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' }
  return { label: 'no KYC', cls: 'bg-zinc-600/20 text-zinc-400 border-zinc-600/40' }
}

const usd = (n: number) => `$${Math.round(n).toLocaleString()}`
const FLAG_STYLE: Record<string, string> = {
  vol_failed: 'bg-red-500/15 text-red-300 border-red-500/30',
  under_min_profit: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  no_trades: 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30',
  cycle_reset: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  zero_trades_funded: 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30',
}
const FLAG_LABEL: Record<string, string> = {
  vol_failed: 'Vol: FAILED',
  under_min_profit: 'under $500',
  no_trades: 'no trades',
  cycle_reset: 'cycle reset',
  zero_trades_funded: 'no trades (this acct)',
}

function freshness(iso: string | null): string {
  if (!iso) return 'never'
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  return `${Math.round(mins / 60)} h ago`
}

export default function PayoutProximityTab() {
  const [goal, setGoal] = useState<Tab>('funded_payout')
  const [data, setData] = useState<ProximityResponse | null>(null)
  const [recent, setRecent] = useState<RecentlyPaidResponse | null>(null)
  const [recentDays, setRecentDays] = useState(7)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [onlyClose, setOnlyClose] = useState(false)
  const [sizeFilter, setSizeFilter] = useState<number | 'all'>('all')

  const load = useCallback(async (g: Tab, days: number) => {
    setLoading(true)
    setError(null)
    try {
      const url = g === 'recently_paid'
        ? `/api/admin/payout-proximity?goal=recently_paid&days=${days}`
        : `/api/admin/payout-proximity?goal=${g}`
      const res = await fetch(url, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json?.error || 'Failed to load')
      if (g === 'recently_paid') setRecent(json)
      else setData(json)
    } catch (e: any) {
      setError(e?.message || 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load(goal, recentDays) }, [goal, recentDays, load])

  const rows = useMemo(() => {
    let r = data?.items ?? []
    if (sizeFilter !== 'all') r = r.filter(i => i.accountSize === sizeFilter)
    if (onlyClose) {
      r = r.filter(i =>
        i.eligibleNow ||
        (i.goal === 'funded_payout' && i.daysToGo != null && i.daysToGo <= 2) ||
        (i.goal === 'eval_pass' && i.profitTarget > 0 && i.cycleProfit / i.profitTarget >= 0.7),
      )
    }
    return r
  }, [data, sizeFilter, onlyClose])

  const isFunded = goal === 'funded_payout'
  const isRecent = goal === 'recently_paid'

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Closest to Payout</h2>
          <p className="text-xs text-zinc-500 mt-1">
            {isRecent
              ? 'Accounts paid or approved recently, with the trading/winning days frozen at payout time — an accuracy audit (paid accounts drop off the live view once their cycle resets).'
              : 'Who is about to get paid (funded → 8 trading / 6 winning days) or pass (evals → profit target). Counts come from the same engine as the payout gate. '}
            {!isRecent && <>Snapshot updated {freshness(data?.lastComputed ?? null)}.</>}
          </p>
        </div>
        <button onClick={() => load(goal, recentDays)} className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-sm rounded-lg border border-zinc-700">
          Refresh
        </button>
      </div>

      { }
      {!isRecent && data && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <Stat label="Funded tracked" value={data.counts.funded} />
          <Stat label="Evals tracked" value={data.counts.eval} />
          <Stat label="Ready + KYC ✓" value={data.counts.eligibleAndKyc} accent />
          <Stat label="Ready, KYC pending" value={data.counts.readyKycPending} />
          <Stat label="Shown" value={rows.length} />
        </div>
      )}
      {isRecent && recent && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat label={`Paid (${recent.windowDays}d)`} value={recent.counts.paid} accent />
          <Stat label="Approved (not yet paid)" value={recent.counts.approved} />
          <Stat label="Total paid" value={recent.counts.totalPaidAmount} money />
          <Stat label="Shown" value={recent.items.length} />
        </div>
      )}

      { }
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-zinc-700 overflow-hidden">
          <TabBtn active={isFunded} onClick={() => setGoal('funded_payout')}>Funded → Payout</TabBtn>
          <TabBtn active={goal === 'eval_pass'} onClick={() => setGoal('eval_pass')}>Evals → Pass</TabBtn>
          <TabBtn active={isRecent} onClick={() => setGoal('recently_paid')}>Recently Paid</TabBtn>
        </div>
        {isRecent ? (
          <select
            value={recentDays}
            onChange={e => setRecentDays(Number(e.target.value))}
            className="px-2 py-1.5 bg-zinc-900 border border-zinc-700 text-zinc-300 text-sm rounded-lg"
          >
            {[1, 3, 7, 14, 30].map(d => <option key={d} value={d}>Last {d} {d === 1 ? 'day' : 'days'}</option>)}
          </select>
        ) : (
          <>
            <select
              value={sizeFilter}
              onChange={e => setSizeFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              className="px-2 py-1.5 bg-zinc-900 border border-zinc-700 text-zinc-300 text-sm rounded-lg"
            >
              <option value="all">All sizes</option>
              {[25000, 50000, 100000, 150000].map(s => <option key={s} value={s}>{usd(s)}</option>)}
            </select>
            <label className="flex items-center gap-1.5 text-sm text-zinc-400">
              <input type="checkbox" checked={onlyClose} onChange={e => setOnlyClose(e.target.checked)} className="accent-red-500" />
              {isFunded ? '≤ 2 days away' : '≥ 70% to target'}
            </label>
          </>
        )}
      </div>

      {error && <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg p-3">{error}</div>}
      {loading && <div className="text-sm text-zinc-500">Loading…</div>}

      {!loading && !error && !isRecent && (
        <div className="overflow-x-auto border border-zinc-800 rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-zinc-900/60 text-zinc-400 text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left px-3 py-2">Trader</th>
                <th className="text-left px-3 py-2">Size</th>
                {isFunded ? (
                  <>
                    <th className="text-center px-3 py-2">Trading</th>
                    <th className="text-center px-3 py-2">Winning</th>
                    <th className="text-center px-3 py-2">Days to go</th>
                    <th className="text-right px-3 py-2">Cycle profit</th>
                    <th className="text-right px-3 py-2" title="est. take (new-account 90% basis) — cycle profit clamped to the per-size gross cap; legacy 80/20 accounts run slightly lower">Est. take (90% basis)</th>
                  </>
                ) : (
                  <>
                    <th className="text-right px-3 py-2">Profit</th>
                    <th className="text-right px-3 py-2">Target</th>
                    <th className="text-center px-3 py-2">Progress</th>
                    <th className="text-right px-3 py-2">To go</th>
                  </>
                )}
                <th className="text-left px-3 py-2">KYC</th>
                <th className="text-left px-3 py-2">Pace</th>
                <th className="text-left px-3 py-2">Est. date</th>
                <th className="text-left px-3 py-2">Flags</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr><td colSpan={isFunded ? 11 : 10} className="px-3 py-6 text-center text-zinc-500">No accounts match.</td></tr>
              )}
              {rows.map(r => {
                const pct = r.profitTarget > 0 ? Math.min(100, Math.round((r.cycleProfit / r.profitTarget) * 100)) : 0
                const kycOk = (r.kycStatus || '').toLowerCase() === 'approved'
                const kyc = kycPill(r.kycStatus)

                const readyBlocked = r.eligibleNow && !kycOk
                return (
                  <tr key={r.accountId} className={`border-t border-zinc-800/70 ${r.eligibleNow ? (kycOk ? 'bg-emerald-500/5' : 'bg-amber-500/5') : ''}`}>
                    <td className="px-3 py-2">
                      <div className="text-zinc-200">{r.name || r.email}</div>
                      <div className="text-[11px] text-zinc-500">{r.email}</div>
                    </td>
                    <td className="px-3 py-2 text-zinc-400">{usd(r.accountSize)}</td>
                    {isFunded ? (
                      <>
                        <td className="px-3 py-2 text-center"><Pill v={r.tradingDays} max={8} /></td>
                        <td className="px-3 py-2 text-center"><Pill v={r.winningDays} max={6} /></td>
                        <td className="px-3 py-2 text-center font-semibold text-white">
                          {r.eligibleNow
                            ? (kycOk ? <span className="text-emerald-400">READY</span> : <span className="text-amber-400">READY*</span>)
                            : r.daysToGo}
                        </td>
                        <td className="px-3 py-2 text-right text-zinc-300">{usd(r.cycleProfit)}</td>
                        {

 }
                        <td className="px-3 py-2 text-right text-zinc-300">{usd(Math.min(Math.max(r.cycleProfit, 0), accountMaxPayoutGross(r.accountSize)) * 0.9)}</td>
                      </>
                    ) : (
                      <>
                        <td className="px-3 py-2 text-right text-zinc-300">{usd(r.cycleProfit)}</td>
                        <td className="px-3 py-2 text-right text-zinc-500">{usd(r.profitTarget)}</td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-1.5 bg-zinc-800 rounded-full overflow-hidden min-w-[60px]">
                              <div className={`h-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-red-500'}`} style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-xs text-zinc-400 w-9 text-right">{pct}%</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right text-zinc-300">{r.eligibleNow ? <span className="text-emerald-400 font-semibold">PASSED</span> : usd(r.amountToGo ?? 0)}</td>
                      </>
                    )}
                    <td className="px-3 py-2">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${kyc.cls}`}>{kyc.label}</span>
                    </td>
                    <td className="px-3 py-2 text-xs text-zinc-400">
                      {r.pace == null ? '—' : isFunded ? `${r.pace.toFixed(1)} win/wk` : `${usd(r.pace)}/day`}
                    </td>
                    <td className="px-3 py-2 text-xs text-zinc-300">{r.estEligibleDate ?? '—'}</td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {readyBlocked && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded border bg-amber-500/15 text-amber-300 border-amber-500/30">payout-blocked: KYC</span>
                        )}
                        {r.flags.map(f => (
                          <span key={f} className={`text-[10px] px-1.5 py-0.5 rounded border ${FLAG_STYLE[f] || 'bg-zinc-700/30 text-zinc-400 border-zinc-600'}`}>
                            {FLAG_LABEL[f] || f}
                          </span>
                        ))}
                        {r.countSource && r.countSource !== 'local_vol_id' && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded border bg-zinc-700/30 text-zinc-500 border-zinc-600">src: {r.countSource}</span>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {!loading && !error && isRecent && (
        <div className="overflow-x-auto border border-zinc-800 rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-zinc-900/60 text-zinc-400 text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left px-3 py-2">Trader</th>
                <th className="text-left px-3 py-2">Size</th>
                <th className="text-right px-3 py-2">Amount</th>
                <th className="text-center px-3 py-2">Status</th>
                <th className="text-center px-3 py-2">Trading*</th>
                <th className="text-center px-3 py-2">Winning*</th>
                <th className="text-left px-3 py-2">KYC</th>
                <th className="text-left px-3 py-2">When</th>
                <th className="text-left px-3 py-2">Note</th>
              </tr>
            </thead>
            <tbody>
              {(recent?.items.length ?? 0) === 0 && (
                <tr><td colSpan={9} className="px-3 py-6 text-center text-zinc-500">No payouts in this window.</td></tr>
              )}
              {recent?.items.map(r => {
                const kyc = kycPill(r.kycStatus)
                const gateMet = r.tradingDays >= 8 && r.winningDays >= 6
                const when = r.paidAt || r.reviewedAt || r.createdAt
                const stCls = r.status === 'paid'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : r.status === 'approved'
                    ? 'bg-blue-500/15 text-blue-300 border-blue-500/30'
                    : 'bg-zinc-600/20 text-zinc-400 border-zinc-600/40'
                return (
                  <tr key={r.payoutId} className="border-t border-zinc-800/70">
                    <td className="px-3 py-2">
                      <div className="text-zinc-200">{r.name || r.email}</div>
                      <div className="text-[11px] text-zinc-500">{r.email}</div>
                    </td>
                    <td className="px-3 py-2 text-zinc-400">{usd(r.accountSize)}</td>
                    <td className="px-3 py-2 text-right text-zinc-200 font-medium">{usd(r.amount)}</td>
                    <td className="px-3 py-2 text-center">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${stCls}`}>{r.status}</span>
                    </td>
                    <td className="px-3 py-2 text-center"><Pill v={r.tradingDays} max={8} /></td>
                    <td className="px-3 py-2 text-center"><Pill v={r.winningDays} max={6} /></td>
                    <td className="px-3 py-2">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${kyc.cls}`}>{kyc.label}</span>
                    </td>
                    <td className="px-3 py-2 text-xs text-zinc-400">{when ? new Date(when).toLocaleString() : '—'}</td>
                    <td className="px-3 py-2 text-[11px] text-zinc-500">
                      {!gateMet && <span className="text-amber-400">⚠ below 8/6 at payout</span>}
                      {gateMet && r.rejectionReason ? r.rejectionReason : ''}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-zinc-600">
        {isRecent
          ? '* Trading/Winning days are frozen at the moment the payout was requested — they show what justified the payout, not the post-reset counters. ⚠ flags any payout that went out below the 8/6 gate.'
          : 'READY* (amber) = hit the day-count/profit gate but KYC is not approved, so the payout gate will still block it. ETAs are estimates from recent pace, and day-counts inherit the current CME-session bucketing — treat borderline rows as approximate.'}
      </p>
    </div>
  )
}

function Stat({ label, value, accent, money }: { label: string; value: number; accent?: boolean; money?: boolean }) {
  return (
    <div className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-3">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className={`text-2xl font-bold ${accent ? 'text-emerald-400' : 'text-white'}`}>{money ? usd(value) : value}</div>
    </div>
  )
}
function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className={`px-3 py-1.5 text-sm ${active ? 'bg-red-600 text-white' : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200'}`}>
      {children}
    </button>
  )
}
function Pill({ v, max }: { v: number; max: number }) {
  const done = v >= max
  return <span className={`font-medium ${done ? 'text-emerald-400' : 'text-zinc-300'}`}>{v}<span className="text-zinc-600">/{max}</span></span>
}
