'use client'

import { useState } from 'react'
import {
  classifyStyleBrand,
  STYLE_BRAND_LABEL,
  STYLE_BRAND_TAGLINE,
  STYLE_BRAND_BADGE_CLASS,
  classifyGeneration,
  GENERATION_LABEL,
  GENERATION_TAGLINE,
  GENERATION_BADGE_CLASS,
} from '@/components/admin/accountStyleDisplay'
import { AccountTierBadge } from '@/components/admin/AccountTierBadge'

interface LinkedUser {
  id: string
  email: string
  name: string | null
  surname: string | null
  phone: string | null
  country: string | null
  discord_id: string | null
  affiliate_code: string | null
  referred_by: string | null
  trader_agreement_ip_address: string | null
  created_at: string
  kyc_status: string | null
  link_reasons: string[]
}

interface AccountRow {
  id: string
  user_id: string
  volumetrica_account_id: string | null
  account_type: string
  account_size: number
  status: string
  billing_style: string | null
  account_style: string | null

  split_basis_at: string | null
  created_at: string

  legacy_migration_bonus: boolean | null
}

interface OrderRow {
  id: string
  user_id: string
  amount_usd: number
  product_id: string | null
  payment_method: string | null
  authnet_trans_id: string | null
  status: string
  created_at: string
}

interface PayoutRow {
  id: string
  user_id: string
  account_id: string
  amount: number
  status: string
  payment_method: string | null
  payment_details: any
  ai_eval_decision: string | null
  ai_eval_flags: any
  ai_eval_reasoning: string | null
  created_at: string
}

interface RecipientRow {
  user_id: string
  payment_method: string
  routing_number: string | null
  account_number_last4: string | null
  created_at: string
}

interface Cluster { key: string; userIds: string[] }
interface GamblingFlag { userId: string; payoutId: string; severity: string; type: string; detail: string; createdAt: string }

interface InvestigationData {
  query: string
  asOf: string
  summary?: {
    seedUserCount: number
    linkedUserCount: number
    accountCount: number
    orderCount: number
    payoutCount: number
    severeGamblingFlagCount: number
    moderateGamblingFlagCount: number
    totalOrderValueUsd: number
    totalPayoutRequestedUsd: number
    totalPayoutPaidUsd: number
  }
  users?: LinkedUser[]
  accounts?: AccountRow[]
  orders?: OrderRow[]
  payouts?: PayoutRow[]
  recipients?: RecipientRow[]
  clusters?: {
    phone: Cluster[]
    registerIp: Cluster[]
    discordId: Cluster[]
    wiseEmail: Cluster[]
    bank: Cluster[]
  }
  gamblingFlags?: GamblingFlag[]
  matchCount?: number
  message?: string
  error?: string
}

interface AiVerdict {
  verdict: string
  confidence: number | null
  headline: string
  keyFindings: string[]
  recommendedActions: string[]
  dataGaps: string[]
  model: string
}

const fmtUSD = (n: number) => `$${(Math.round(n || 0)).toLocaleString('en-US')}`
const fmtDate = (iso: string) => {
  try { return new Date(iso).toLocaleString() } catch { return iso }
}

function ReasonChip({ reason }: { reason: string }) {
  const cls =
    reason === 'seed' ? 'bg-blue-900/40 text-blue-300 ring-blue-700' :
    reason === 'bank_routing' || reason === 'wise_email' ? 'bg-red-900/40 text-red-300 ring-red-700' :
    reason === 'discord_id' || reason === 'phone'        ? 'bg-amber-900/40 text-amber-300 ring-amber-700' :
                                                            'bg-slate-800/60 text-slate-300 ring-slate-700'
  return (
    <span className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded ring-1 ${cls} mr-1`}>{reason}</span>
  )
}

function StatPill({ label, value, tone }: { label: string; value: string | number; tone?: 'good' | 'warn' | 'bad' }) {
  const t =
    tone === 'good' ? 'text-emerald-400' :
    tone === 'warn' ? 'text-amber-400' :
    tone === 'bad'  ? 'text-red-400' :
                      'text-white'
  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-lg p-3">
      <div className="text-[11px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`text-lg font-bold tabular-nums mt-0.5 ${t}`}>{value}</div>
    </div>
  )
}

export function TraderInvestigation() {
  const [q, setQ] = useState('')
  const [data, setData] = useState<InvestigationData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [aiLoading, setAiLoading] = useState(false)
  const [aiVerdict, setAiVerdict] = useState<AiVerdict | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)

  async function runInvestigation(e?: React.FormEvent) {
    e?.preventDefault()
    const term = q.trim()
    if (term.length < 2) {
      setError('Enter at least 2 characters'); return
    }
    setLoading(true)
    setError(null)
    setData(null)
    setAiVerdict(null)
    setAiError(null)
    try {
      const res = await fetch(`/api/admin/investigate?q=${encodeURIComponent(term)}`, { cache: 'no-store' })
      const body = await res.json()
      if (!res.ok) { setError(body.error || `HTTP ${res.status}`); return }
      setData(body)
    } catch (err: any) {
      setError(err?.message || 'Request failed')
    } finally {
      setLoading(false)
    }
  }

  async function runAiVerdict() {
    if (!data || !data.users || data.users.length === 0) return
    setAiLoading(true)
    setAiError(null)
    setAiVerdict(null)
    try {
      const res = await fetch('/api/admin/investigate/ai-summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: data.query, dossier: data }),
      })
      const body = await res.json()
      if (!res.ok) { setAiError(body.error || `HTTP ${res.status}`); return }
      setAiVerdict(body)
    } catch (err: any) {
      setAiError(err?.message || 'AI call failed')
    } finally {
      setAiLoading(false)
    }
  }

  const usersById = new Map((data?.users || []).map(u => [u.id, u]))
  const userLabel = (id: string) => {
    const u = usersById.get(id); if (!u) return id.slice(0, 12)
    const nm = [u.name, u.surname].filter(Boolean).join(' ')
    return nm ? `${nm} (${u.email})` : u.email
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-white">Trader Investigation</h2>
        <p className="text-xs text-zinc-500 mt-1">
          Search by email, Discord ID, phone (digits only), partial name, or user ID.
          Returns linked accounts that share any fingerprint we capture
          (phone, registration IP, Discord, affiliate code, Wise email, bank routing+last4).
          Login IPs and device fingerprints are <strong>not</strong> tracked today — those gaps
          are surfaced in the AI verdict.
        </p>
      </div>

      <form onSubmit={runInvestigation} className="flex gap-2">
        <input
          type="text"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="panda@example.com, discord ID, phone, …"
          className="flex-1 px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-white text-sm placeholder-zinc-500 focus:outline-none focus:border-red-500"
        />
        <button
          type="submit"
          disabled={loading || q.trim().length < 2}
          className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg"
        >
          {loading ? 'Searching…' : 'Investigate'}
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-lg bg-red-900/30 border border-red-700/50 text-sm text-red-300">{error}</div>
      )}

      {data && data.matchCount === 0 && (
        <div className="p-3 rounded-lg bg-zinc-800/40 border border-zinc-700/50 text-sm text-zinc-300">
          {data.message || 'No matches.'}
        </div>
      )}

      {data && data.summary && (
        <div className="space-y-6">
          { }
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatPill label="Linked users" value={data.summary.linkedUserCount}
              tone={data.summary.linkedUserCount > 1 ? 'warn' : 'good'} />
            <StatPill label="Accounts" value={data.summary.accountCount} />
            <StatPill label="Total spend" value={fmtUSD(data.summary.totalOrderValueUsd)} />
            <StatPill label="Severe gambling flags" value={data.summary.severeGamblingFlagCount}
              tone={data.summary.severeGamblingFlagCount > 0 ? 'bad' : 'good'} />
          </div>

          { }
          <div className="flex items-center justify-between bg-zinc-800/40 border border-zinc-700/50 rounded-lg p-3">
            <div className="text-xs text-zinc-400">
              Want a narrative verdict + recommended actions? Sends the dossier to Opus 4.7 (~$0.10–0.50 per run).
            </div>
            <button
              onClick={runAiVerdict}
              disabled={aiLoading}
              className="px-3 py-1.5 bg-purple-700 hover:bg-purple-600 disabled:opacity-50 text-white text-xs font-medium rounded-md"
            >
              {aiLoading ? 'Thinking…' : (aiVerdict ? 'Re-run AI verdict' : 'Generate AI verdict')}
            </button>
          </div>

          {aiError && (
            <div className="p-3 rounded-lg bg-red-900/30 border border-red-700/50 text-sm text-red-300">
              AI verdict failed: {aiError}
            </div>
          )}

          {aiVerdict && (
            <div className="bg-purple-950/30 border border-purple-700/40 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className={`text-[10px] uppercase tracking-wider px-2 py-0.5 rounded ring-1 ${
                    aiVerdict.verdict === 'sock_puppet_likely'    ? 'bg-red-900/50 text-red-300 ring-red-700' :
                    aiVerdict.verdict === 'sock_puppet_possible'  ? 'bg-amber-900/50 text-amber-300 ring-amber-700' :
                    aiVerdict.verdict === 'unrelated_accounts'    ? 'bg-emerald-900/50 text-emerald-300 ring-emerald-700' :
                                                                    'bg-slate-800/60 text-slate-300 ring-slate-700'
                  }`}>{aiVerdict.verdict}</span>
                  {aiVerdict.confidence != null && (
                    <span className="text-xs text-zinc-400">confidence {(aiVerdict.confidence * 100).toFixed(0)}%</span>
                  )}
                </div>
                <span className="text-[11px] text-zinc-500">{aiVerdict.model}</span>
              </div>
              <div className="text-sm text-white font-medium">{aiVerdict.headline}</div>
              {aiVerdict.keyFindings.length > 0 && (
                <div>
                  <div className="text-xs text-zinc-400 uppercase tracking-wider mb-1">Key findings</div>
                  <ul className="list-disc list-inside text-xs text-zinc-200 space-y-0.5">
                    {aiVerdict.keyFindings.map((f, i) => <li key={i}>{f}</li>)}
                  </ul>
                </div>
              )}
              {aiVerdict.recommendedActions.length > 0 && (
                <div>
                  <div className="text-xs text-zinc-400 uppercase tracking-wider mb-1">Recommended actions</div>
                  <ul className="list-disc list-inside text-xs text-zinc-200 space-y-0.5">
                    {aiVerdict.recommendedActions.map((a, i) => <li key={i}>{a}</li>)}
                  </ul>
                </div>
              )}
              {aiVerdict.dataGaps.length > 0 && (
                <div>
                  <div className="text-xs text-zinc-400 uppercase tracking-wider mb-1">Data gaps</div>
                  <ul className="list-disc list-inside text-xs text-zinc-500 space-y-0.5">
                    {aiVerdict.dataGaps.map((g, i) => <li key={i}>{g}</li>)}
                  </ul>
                </div>
              )}
            </div>
          )}

          { }
          <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
            <div className="px-4 py-2 border-b border-zinc-700/50 text-xs font-semibold text-zinc-300 uppercase tracking-wider">
              Linked users ({data.users?.length || 0})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-zinc-900/40 text-zinc-500">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Email</th>
                    <th className="text-left px-3 py-2 font-medium">Name</th>
                    <th className="text-left px-3 py-2 font-medium">Phone</th>
                    <th className="text-left px-3 py-2 font-medium">Discord</th>
                    <th className="text-left px-3 py-2 font-medium">Reg IP</th>
                    <th className="text-left px-3 py-2 font-medium">KYC</th>
                    <th className="text-left px-3 py-2 font-medium">Created</th>
                    <th className="text-left px-3 py-2 font-medium">Linked by</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.users || []).map(u => (
                    <tr key={u.id} className="border-t border-zinc-700/30">
                      <td className="px-3 py-2 text-white font-mono">{u.email}</td>
                      <td className="px-3 py-2 text-zinc-300">{[u.name, u.surname].filter(Boolean).join(' ') || '—'}</td>
                      <td className="px-3 py-2 text-zinc-400 font-mono">{u.phone || '—'}</td>
                      <td className="px-3 py-2 text-zinc-400 font-mono">{u.discord_id || '—'}</td>
                      <td className="px-3 py-2 text-zinc-400 font-mono">{u.trader_agreement_ip_address || '—'}</td>
                      <td className="px-3 py-2 text-zinc-400">{u.kyc_status || '—'}</td>
                      <td className="px-3 py-2 text-zinc-500">{fmtDate(u.created_at).slice(0, 10)}</td>
                      <td className="px-3 py-2">{u.link_reasons.map(r => <ReasonChip key={r} reason={r} />)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          { }
          {data.clusters && (
            <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
              <div className="px-4 py-2 border-b border-zinc-700/50 text-xs font-semibold text-zinc-300 uppercase tracking-wider">
                Shared fingerprints
              </div>
              <div className="p-3 grid md:grid-cols-2 gap-3 text-xs">
                {[
                  { label: 'Wise email',        clusters: data.clusters.wiseEmail,  tone: 'red' as const },
                  { label: 'Bank routing+last4', clusters: data.clusters.bank,      tone: 'red' as const },
                  { label: 'Phone',             clusters: data.clusters.phone,      tone: 'amber' as const },
                  { label: 'Discord ID',        clusters: data.clusters.discordId,  tone: 'amber' as const },
                  { label: 'Registration IP',   clusters: data.clusters.registerIp, tone: 'slate' as const },
                ].map(({ label, clusters, tone }) => (
                  <div key={label} className={`border ${tone === 'red' ? 'border-red-700/30 bg-red-950/10' : tone === 'amber' ? 'border-amber-700/30 bg-amber-950/10' : 'border-zinc-700/30 bg-zinc-900/30'} rounded-lg p-2`}>
                    <div className={`text-[11px] uppercase tracking-wider mb-1 ${tone === 'red' ? 'text-red-300' : tone === 'amber' ? 'text-amber-300' : 'text-zinc-400'}`}>{label}</div>
                    {clusters.length === 0 ? (
                      <div className="text-zinc-500">No overlap.</div>
                    ) : (
                      <ul className="space-y-1">
                        {clusters.map(c => (
                          <li key={c.key} className="font-mono">
                            <span className="text-white">{c.key}</span>
                            <span className="text-zinc-500"> → </span>
                            <span className="text-zinc-300">{c.userIds.map(id => userLabel(id)).join(', ')}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          { }
          {data.gamblingFlags && data.gamblingFlags.length > 0 && (
            <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
              <div className="px-4 py-2 border-b border-zinc-700/50 text-xs font-semibold text-zinc-300 uppercase tracking-wider">
                Gambling-rule flags ({data.gamblingFlags.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-zinc-900/40 text-zinc-500">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Severity</th>
                      <th className="text-left px-3 py-2 font-medium">Type</th>
                      <th className="text-left px-3 py-2 font-medium">User</th>
                      <th className="text-left px-3 py-2 font-medium">Payout</th>
                      <th className="text-left px-3 py-2 font-medium">Detail</th>
                      <th className="text-left px-3 py-2 font-medium">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.gamblingFlags.map((f, i) => (
                      <tr key={i} className="border-t border-zinc-700/30">
                        <td className="px-3 py-2">
                          <span className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded ring-1 ${
                            f.severity === 'severe' ? 'bg-red-900/50 text-red-300 ring-red-700' :
                            f.severity === 'moderate' ? 'bg-amber-900/50 text-amber-300 ring-amber-700' :
                                                        'bg-zinc-800/60 text-zinc-300 ring-zinc-700'
                          }`}>{f.severity}</span>
                        </td>
                        <td className="px-3 py-2 text-white">{f.type}</td>
                        <td className="px-3 py-2 text-zinc-400 font-mono">{userLabel(f.userId)}</td>
                        <td className="px-3 py-2 text-zinc-500 font-mono">{f.payoutId.slice(0, 12)}</td>
                        <td className="px-3 py-2 text-zinc-300 max-w-md">{f.detail}</td>
                        <td className="px-3 py-2 text-zinc-500">{fmtDate(f.createdAt).slice(0, 10)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          { }
          <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
            <div className="px-4 py-2 border-b border-zinc-700/50 text-xs font-semibold text-zinc-300 uppercase tracking-wider">
              Accounts ({data.accounts?.length || 0})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-zinc-900/40 text-zinc-500">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">User</th>
                    <th className="text-left px-3 py-2 font-medium">Type</th>
                    <th className="text-left px-3 py-2 font-medium">Tier</th>
                    <th className="text-left px-3 py-2 font-medium">Size</th>
                    <th className="text-left px-3 py-2 font-medium">Status</th>
                    <th className="text-left px-3 py-2 font-medium">Billing</th>
                    <th className="text-left px-3 py-2 font-medium">Style</th>
                    <th className="text-left px-3 py-2 font-medium">Vol ID</th>
                    <th className="text-left px-3 py-2 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.accounts || []).map(a => (
                    <tr key={a.id} className="border-t border-zinc-700/30">
                      <td className="px-3 py-2 text-zinc-400">{userLabel(a.user_id)}</td>
                      <td className="px-3 py-2 text-white">{a.account_type}</td>
                      <td className="px-3 py-2"><AccountTierBadge splitBasisAt={a.split_basis_at} createdAt={a.created_at} /></td>
                      <td className="px-3 py-2 text-zinc-300">${(a.account_size / 1000).toFixed(0)}K</td>
                      <td className="px-3 py-2 text-zinc-300">{a.status}</td>
                      <td className="px-3 py-2 text-zinc-500">{a.billing_style || '—'}</td>
                      <td className="px-3 py-2">
                        {(() => {
                          const brand = classifyStyleBrand({ accountStyle: a.account_style, billingStyle: a.billing_style })
                          const gen = classifyGeneration({ accountStyle: a.account_style, splitBasisAt: a.split_basis_at ?? a.created_at, legacyMigrationBonus: !!a.legacy_migration_bonus })
                          return (
                            <span className="inline-flex items-center gap-1">
                              <span title={STYLE_BRAND_TAGLINE[brand]} className={`inline-flex items-center text-[9px] font-semibold uppercase tracking-wider rounded-full px-1.5 py-0.5 border ${STYLE_BRAND_BADGE_CLASS[brand]}`}>{STYLE_BRAND_LABEL[brand]}</span>
                              <span title={GENERATION_TAGLINE[gen]} className={`inline-flex items-center text-[9px] font-semibold uppercase tracking-wider rounded-full px-1.5 py-0.5 border ${GENERATION_BADGE_CLASS[gen]}`}>{GENERATION_LABEL[gen]}</span>
                            </span>
                          )
                        })()}
                      </td>
                      <td className="px-3 py-2 text-zinc-500 font-mono">{a.volumetrica_account_id || '—'}</td>
                      <td className="px-3 py-2 text-zinc-500">{fmtDate(a.created_at).slice(0, 10)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          { }
          {data.payouts && data.payouts.length > 0 && (
            <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
              <div className="px-4 py-2 border-b border-zinc-700/50 text-xs font-semibold text-zinc-300 uppercase tracking-wider">
                Payouts ({data.payouts.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-zinc-900/40 text-zinc-500">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">User</th>
                      <th className="text-left px-3 py-2 font-medium">Amount</th>
                      <th className="text-left px-3 py-2 font-medium">Method</th>
                      <th className="text-left px-3 py-2 font-medium">Status</th>
                      <th className="text-left px-3 py-2 font-medium">AI verdict</th>
                      <th className="text-left px-3 py-2 font-medium">Wise email / bank</th>
                      <th className="text-left px-3 py-2 font-medium">Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.payouts.map(p => {
                      const det = p.payment_details || {}
                      const dest = p.payment_method === 'wise'
                        ? (det.email || '—')
                        : (det.routingNumber && det.accountNumber
                            ? `${det.routingNumber}/${String(det.accountNumber).slice(-4)}`
                            : '—')
                      return (
                        <tr key={p.id} className="border-t border-zinc-700/30">
                          <td className="px-3 py-2 text-zinc-400">{userLabel(p.user_id)}</td>
                          <td className="px-3 py-2 text-white">{fmtUSD(p.amount)}</td>
                          <td className="px-3 py-2 text-zinc-300">{p.payment_method || '—'}</td>
                          <td className="px-3 py-2 text-zinc-300">{p.status}</td>
                          <td className="px-3 py-2">
                            <span className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded ring-1 ${
                              p.ai_eval_decision === 'DENY' ? 'bg-red-900/50 text-red-300 ring-red-700' :
                              p.ai_eval_decision === 'APPROVE' ? 'bg-emerald-900/50 text-emerald-300 ring-emerald-700' :
                                                                  'bg-zinc-800/60 text-zinc-400 ring-zinc-700'
                            }`}>{p.ai_eval_decision || '—'}</span>
                          </td>
                          <td className="px-3 py-2 text-zinc-400 font-mono">{dest}</td>
                          <td className="px-3 py-2 text-zinc-500">{fmtDate(p.created_at).slice(0, 10)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          { }
          <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-3 text-xs text-zinc-400">
            <span className="text-zinc-300 font-semibold">{data.orders?.length || 0} orders</span> totalling <span className="text-white">{fmtUSD(data.summary.totalOrderValueUsd)}</span>.
            Payment methods: {Array.from(new Set((data.orders || []).map(o => o.payment_method).filter(Boolean))).join(', ') || '—'}.
          </div>

          <p className="text-[11px] text-zinc-500">
            As of {fmtDate(data.asOf)}. Data not tracked: login IPs, device fingerprints — absence of overlap on these is not evidence of independence.
          </p>
        </div>
      )}
    </div>
  )
}
