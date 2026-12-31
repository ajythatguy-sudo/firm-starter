'use client'

import { useEffect, useState, useCallback } from 'react'
import { AccountTierBadge } from '@/components/admin/AccountTierBadge'

interface FeatureRow {
  type: string
  label: string
  purchases: number
  revenueUsd: number
  holders: number
}
interface ProfitBonusStats {
  creditedCount: number
  creditedUsd: number
  pending: number
  failed: number
  ambiguous: number
}
interface BalanceBoostStats {
  purchases: number
  revenueUsd: number
}
interface OverviewResponse {
  features?: FeatureRow[]
  profitBonus?: ProfitBonusStats
  balanceBoost?: BalanceBoostStats
}

interface PowerupMeta {
  purchasedAt?: string
  orderRef?: string
  [k: string]: any
}
interface HolderRow {
  accountId: string
  userId: string
  userEmail: string | null
  userName: string | null
  accountSize: number | null
  status: string | null
  provider: string | null
  volumetricaAccountId: string | null

  splitBasisAt: string | null
  createdAt: string | null
  powerups: Record<string, PowerupMeta>
}

function fmtUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}
function fmtSize(n: number | null): string {
  if (n == null) return '—'
  return `$${Number(n).toLocaleString('en-US')}`
}
function fmtDate(iso?: string): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
  } catch {
    return iso
  }
}

function StatCard({ label, value, color, sub }: { label: string; value: string | number; color?: string; sub?: string }) {
  const colorClass =
    color === 'green' ? 'text-emerald-400'
    : color === 'red' ? 'text-red-400'
    : color === 'amber' ? 'text-amber-400'
    : color === 'blue' ? 'text-blue-400'
    : color === 'brand' ? 'text-red-500'
    : 'text-white'
  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5">
      <div className="text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">{label}</div>
      <div className={`text-2xl font-bold ${colorClass}`}>{value}</div>
      {sub && <div className="text-xs text-zinc-400 mt-1">{sub}</div>}
    </div>
  )
}

export default function PowerupsTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {

  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(false)

  const [rows, setRows] = useState<HolderRow[]>([])
  const [accountsLoading, setAccountsLoading] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [limit, setLimit] = useState(500)
  const [searchInput, setSearchInput] = useState('')
  const [query, setQuery] = useState('')

  const [acctPage, setAcctPage] = useState(0)
  const ACCT_PAGE_SIZE = 25
  const [revoking, setRevoking] = useState<string | null>(null)

  const [grantMode, setGrantMode] = useState<'inventory' | 'account'>('inventory')
  const [grantUserEmail, setGrantUserEmail] = useState('')
  const [grantAccountId, setGrantAccountId] = useState('')
  const [grantType, setGrantType] = useState('')
  const [grantReason, setGrantReason] = useState('')
  const [granting, setGranting] = useState(false)

  const [rcType, setRcType] = useState('')
  const [rcCount, setRcCount] = useState(10)
  const [rcAmount, setRcAmount] = useState(500)
  const [rcNote, setRcNote] = useState('')
  const [rcGenerating, setRcGenerating] = useState(false)
  const [rcCodes, setRcCodes] = useState<string[]>([])

  const [rcList, setRcList] = useState<any[]>([])
  const [rcCounts, setRcCounts] = useState<{ total: number; open: number; redeemed: number; cancelled: number } | null>(null)
  const [rcFilter, setRcFilter] = useState<'all' | 'open' | 'redeemed' | 'cancelled'>('all')

  const [rcTypeFilter, setRcTypeFilter] = useState<string>('all')
  const [rcPage, setRcPage] = useState(0)
  const RC_PAGE_SIZE = 25

  const loadCodes = useCallback(async () => {
    try {
      const r = await fetch('/api/admin/powerups/redeem-codes', { cache: 'no-store' })
      const j = await r.json()
      setRcList(Array.isArray(j.codes) ? j.codes : [])
      setRcCounts(j.counts ?? null)
    } catch {   }
  }, [])
  useEffect(() => { loadCodes() }, [loadCodes])

  useEffect(() => { setRcPage(0) }, [rcTypeFilter, rcFilter])

  async function cancelCode(code: string) {
    if (!window.confirm(`Cancel code ${code}? It can no longer be redeemed.`)) return
    try {
      const r = await fetch(`/api/admin/powerups/redeem-codes?code=${encodeURIComponent(code)}`, { method: 'DELETE' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Cancel failed')
      showToast('success', `Cancelled ${code}.`)
      loadCodes()
    } catch (err: any) { showToast('error', err?.message || 'Cancel failed') }
  }

  async function generateCodes() {
    const powerupType = rcType.trim()
    if (!powerupType) { showToast('error', 'Pick a powerup type'); return }
    setRcGenerating(true)
    try {
      const r = await fetch('/api/admin/powerups/redeem-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          powerupType,
          count: rcCount,
          ...(powerupType === 'balance_boost' ? { amountUsd: rcAmount } : {}),
          note: rcNote.trim() || undefined,
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Generation failed')
      setRcCodes(j.codes || [])
      showToast('success', `Generated ${j.count} code${j.count === 1 ? '' : 's'}.`)
      loadCodes()
    } catch (err: any) {
      showToast('error', err?.message || 'Generation failed')
    } finally {
      setRcGenerating(false)
    }
  }

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true)
    try {
      const r = await fetch('/api/admin/powerups/overview', { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Failed to load overview')
      setOverview(j)
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load powerups overview')
    } finally {
      setOverviewLoading(false)
    }
  }, [showToast])

  const loadAccounts = useCallback(async (q: string) => {
    setAccountsLoading(true)
    try {
      const url = q
        ? `/api/admin/powerups/accounts?query=${encodeURIComponent(q)}`
        : '/api/admin/powerups/accounts'
      const r = await fetch(url, { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Failed to load accounts')
      setRows(Array.isArray(j.accounts) ? j.accounts : [])
      setTruncated(Boolean(j.truncated))
      setLimit(Number(j.limit) || 500)
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load powerup holders')
    } finally {
      setAccountsLoading(false)
    }
  }, [showToast])

  useEffect(() => { loadOverview() }, [loadOverview])
  useEffect(() => { loadAccounts(query) }, [loadAccounts, query])

  useEffect(() => { setAcctPage(0) }, [query])

  useEffect(() => {
    const t = setTimeout(() => setQuery(searchInput.trim()), 300)
    return () => clearTimeout(t)
  }, [searchInput])

  const catalog = overview?.features ?? []

  async function revoke(accountId: string, slug: string) {
    if (!window.confirm(
      `Revoke '${slug}' from account ${accountId}?\n\n` +
      `⚠️ accounts.powerups is read by the payout evaluator. If this is a ` +
      `conduct waiver, revoking re-arms that flag as a payout blocker.`,
    )) return
    const reason = window.prompt('Reason for revoke (audited):', '') ?? ''
    const key = `${accountId}:${slug}`
    setRevoking(key)
    try {
      const r = await fetch('/api/admin/powerups/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, powerupType: slug, reason: reason.trim() || undefined }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Revoke failed')

      const nextPowerups: Record<string, PowerupMeta> = j.powerups ?? {}
      setRows(prev =>
        prev
          .map(row => row.accountId === accountId ? { ...row, powerups: nextPowerups } : row)

          .filter(row => Object.keys(row.powerups).length > 0),
      )
      showToast('success', j.message || (j.wasPresent ? `Revoked '${slug}'` : `'${slug}' was not present (no-op)`))
      loadOverview()
    } catch (err: any) {
      showToast('error', err?.message || 'Revoke failed')
    } finally {
      setRevoking(null)
    }
  }

  async function grant() {
    const accountId = grantAccountId.trim()
    const userEmail = grantUserEmail.trim()
    const powerupType = grantType.trim()
    if (grantMode === 'inventory' && !userEmail) { showToast('error', 'User email required'); return }
    if (grantMode === 'account' && !accountId) { showToast('error', 'Account ID required'); return }
    if (!powerupType) { showToast('error', 'Pick a powerup type'); return }
    setGranting(true)
    try {
      const payloadBody = grantMode === 'inventory'
        ? { userEmail, powerupType, reason: grantReason.trim() || undefined }
        : { accountId, powerupType, reason: grantReason.trim() || undefined }
      const r = await fetch('/api/admin/powerups/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadBody),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Grant failed')

      if (j.warning) {
        showToast('error', j.warning)
      } else if (j.alreadyOwned) {
        showToast('success', `'${powerupType}' was already on ${accountId} — stamp refreshed.`)
      } else {
        showToast('success', j.message || `Granted '${powerupType}'`)
      }

      loadAccounts(query)
      loadOverview()
    } catch (err: any) {
      showToast('error', err?.message || 'Grant failed')
    } finally {
      setGranting(false)
    }
  }

  const pb = overview?.profitBonus
  const bb = overview?.balanceBoost

  return (

    <div className="flex flex-col gap-8">
      { }
      <div className="order-1 flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-white">Powerups</h2>
          <p className="text-xs text-zinc-500 mt-0.5 max-w-2xl">
            Funded-account add-ons. Grant/revoke writes <span className="font-mono">accounts.powerups</span>,
            which the payout evaluator reads — every write is audited server-side. A conduct-waiver grant
            bypasses that fraud check for the account; <span className="font-mono">balance_boost</span> grants
            are a near no-op, but a <span className="font-mono">profit_bonus</span> grant ENROLLS the account
            in the real-money cron credit stream.
          </p>
        </div>
        <button
          onClick={() => { loadOverview(); loadAccounts(query) }}
          disabled={overviewLoading || accountsLoading}
          className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 disabled:opacity-50"
        >
          {(overviewLoading || accountsLoading) ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      { }
      <section className="order-4 space-y-4">
        <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Per-feature totals</h3>
        {overviewLoading && !overview ? (
          <div className="text-sm text-zinc-500">Loading overview…</div>
        ) : catalog.length === 0 ? (
          <div className="text-sm text-zinc-500">No powerup data.</div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {catalog.map(f => (
              <StatCard
                key={f.type}
                label={f.label}
                value={`${f.holders} ${f.holders === 1 ? 'holder' : 'holders'}`}
                color={f.holders > 0 ? 'blue' : undefined}
                sub={`${f.purchases} ${f.purchases === 1 ? 'purchase' : 'purchases'} · ${fmtUsd(f.revenueUsd)} rev`}
              />
            ))}
          </div>
        )}

        { }
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label="Profit Bonus credited"
            value={pb ? fmtUsd(pb.creditedUsd) : '—'}
            color="green"
            sub={pb ? `${pb.creditedCount} ${pb.creditedCount === 1 ? 'credit' : 'credits'} paid to balance` : 'no data'}
          />
          <StatCard
            label="Profit Bonus pending"
            value={pb ? pb.pending : '—'}
            color={pb && pb.pending > 0 ? 'amber' : undefined}
            sub="awaiting cron credit"
          />
          <StatCard
            label="Profit Bonus failed / ambiguous"
            value={pb ? `${pb.failed} / ${pb.ambiguous}` : '—'}
            color={pb && (pb.failed > 0 || pb.ambiguous > 0) ? 'red' : undefined}
            sub="needs investigation"
          />
          <StatCard
            label="Balance Boost"
            value={bb ? fmtUsd(bb.revenueUsd) : '—'}
            color="brand"
            sub={bb ? `${bb.purchases} ${bb.purchases === 1 ? 'purchase' : 'purchases'} (repeatable — no holders)` : 'no data'}
          />
        </div>
      </section>

      { }
      <section className="order-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Accounts holding powerups</h3>
          <input
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            placeholder="Search account id or user email…"
            className="w-72 max-w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500"
          />
        </div>

        {truncated && (
          <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
            Showing the first {limit} holders — narrow the search to see the rest.
          </div>
        )}

        {accountsLoading && rows.length === 0 ? (
          <div className="text-center py-12 bg-zinc-900/40 border border-zinc-800 rounded-xl text-zinc-500 text-sm">Loading…</div>
        ) : rows.length === 0 ? (
          <div className="text-center py-12 bg-zinc-900/40 border border-zinc-800 rounded-xl text-zinc-500 text-sm">
            {query ? `No powerup holders match “${query}”.` : 'No accounts hold any powerups yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto bg-zinc-800/30 border border-zinc-700/50 rounded-xl">
            <table className="w-full text-sm">
              <thead className="border-b border-zinc-700/50">
                <tr className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  <th className="text-left py-3 px-4 whitespace-nowrap">Account</th>
                  <th className="text-left py-3 px-4 whitespace-nowrap">User</th>
                  <th className="text-left py-3 px-4 whitespace-nowrap">Size</th>
                  <th className="text-left py-3 px-4 whitespace-nowrap">Status</th>
                  <th className="text-left py-3 px-4">Powerups</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(acctPage * ACCT_PAGE_SIZE, (acctPage + 1) * ACCT_PAGE_SIZE).map(row => {
                  const slugs = Object.keys(row.powerups)
                  return (
                    <tr key={row.accountId} className="border-b border-zinc-800/60 last:border-0 hover:bg-zinc-800/20 align-top">
                      <td className="py-3 px-4 align-top">
                        <div className="font-mono text-xs text-zinc-200 break-all">{row.accountId}</div>
                        {row.volumetricaAccountId && (
                          <div className="text-[10px] text-zinc-500 mt-0.5">vol: {row.volumetricaAccountId}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 align-top">
                        <div className="text-zinc-200">{row.userEmail || '—'}</div>
                        {row.userName && <div className="text-[11px] text-zinc-500 mt-0.5">{row.userName}</div>}
                      </td>
                      <td className="py-3 px-4 align-top text-zinc-300 whitespace-nowrap">
                        <div>{fmtSize(row.accountSize)}</div>
                        <AccountTierBadge splitBasisAt={row.splitBasisAt} createdAt={row.createdAt} className="mt-1" />
                      </td>
                      <td className="py-3 px-4 align-top text-zinc-300 whitespace-nowrap">{row.status || '—'}</td>
                      <td className="py-3 px-4 align-top">
                        <div className="space-y-1.5">
                          {slugs.map(slug => {
                            const meta = row.powerups[slug] || {}
                            const adminGranted = meta.orderRef === 'admin-grant'
                            const revKey = `${row.accountId}:${slug}`
                            return (
                              <div key={slug} className="flex items-center gap-2 flex-wrap">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono bg-zinc-900/60 border border-zinc-700/60 text-zinc-200">
                                  {slug}
                                </span>
                                {adminGranted && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-sky-500/15 text-sky-300 border-sky-500/30">
                                    admin-granted
                                  </span>
                                )}
                                <span className="text-[10px] text-zinc-500">{fmtDate(meta.purchasedAt)}</span>
                                <button
                                  onClick={() => revoke(row.accountId, slug)}
                                  disabled={revoking === revKey}
                                  className="px-2 py-0.5 rounded-md text-[10px] font-semibold border bg-red-500/15 text-red-300 hover:bg-red-500/25 hover:text-red-200 border-red-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  {revoking === revKey ? 'Revoking…' : 'Revoke'}
                                </button>
                              </div>
                            )
                          })}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        { }
        {rows.length > ACCT_PAGE_SIZE && (
          <div className="flex items-center justify-between gap-3 text-xs text-zinc-400">
            <span>
              Showing {acctPage * ACCT_PAGE_SIZE + 1}–{Math.min((acctPage + 1) * ACCT_PAGE_SIZE, rows.length)} of {rows.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setAcctPage(p => Math.max(0, p - 1))}
                disabled={acctPage === 0}
                className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed"
              >Prev</button>
              <span className="text-zinc-500">Page {acctPage + 1} / {Math.ceil(rows.length / ACCT_PAGE_SIZE)}</span>
              <button
                onClick={() => setAcctPage(p => Math.min(Math.ceil(rows.length / ACCT_PAGE_SIZE) - 1, p + 1))}
                disabled={(acctPage + 1) * ACCT_PAGE_SIZE >= rows.length}
                className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed"
              >Next</button>
            </div>
          </div>
        )}
      </section>

      { }
      <section className="order-2 space-y-4">
        <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Grant a powerup</h3>
        <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 space-y-4 max-w-2xl">
          { }
          <div className="flex rounded-lg overflow-hidden border border-zinc-700 w-fit">
            <button
              onClick={() => setGrantMode('inventory')}
              className={`px-3 py-1.5 text-xs font-semibold ${grantMode === 'inventory' ? 'bg-red-500/20 text-red-300' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'}`}
            >
              To user inventory
            </button>
            <button
              onClick={() => setGrantMode('account')}
              className={`px-3 py-1.5 text-xs font-semibold ${grantMode === 'account' ? 'bg-red-500/20 text-red-300' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'}`}
            >
              Direct to account
            </button>
          </div>
          <p className="text-xs text-zinc-500">
            {grantMode === 'inventory' ? (
              <>Adds the powerup to the user&apos;s inventory without charging. The trader sees it on
              their Powerups page, presses <span className="font-semibold text-zinc-300">Activate</span> and{' '}
              <span className="font-semibold text-zinc-300">chooses which account</span> it goes on — same rails
              as a paid purchase. This is the only way to comp Session Profit Boosts (pick the variant:
              New York / Asia / London).</>
            ) : (
              <>Stamps the powerup flag onto an account without charging, skipping the trader&apos;s Activate
              step. Use the Revoke buttons in the table above to remove one. Granting{' '}
              <span className="font-mono">balance_boost</span> does NOT credit any balance — it is
              repeatable/amount-based and only adds funds via the paid purchase flow. Session Profit Boosts
              cannot be granted this way (use inventory mode).</>
            )}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {grantMode === 'inventory' ? (
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">User email</label>
                <input
                  value={grantUserEmail}
                  onChange={e => setGrantUserEmail(e.target.value)}
                  placeholder="trader@example.com"
                  className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500 font-mono"
                />
              </div>
            ) : (
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Account ID</label>
                <input
                  value={grantAccountId}
                  onChange={e => setGrantAccountId(e.target.value)}
                  placeholder="account id (or click a table row's account)…"
                  className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500 font-mono"
                />
              </div>
            )}
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Powerup type</label>
              <select
                value={grantType}
                onChange={e => setGrantType(e.target.value)}
                className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
              >
                <option value="">Select a powerup…</option>
                {catalog.map(f => (
                  <option key={f.type} value={f.type}>{f.label} ({f.type})</option>
                ))}
              </select>
            </div>
          </div>
          {grantType === 'balance_boost' && (
            <div className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
              balance_boost is repeatable / amount-based — granting the flag is a near no-op and does NOT
              credit any balance. Use the paid purchase flow to actually add funds.
              {grantMode === 'inventory' && ' Inventory grants of balance_boost are rejected by the API.'}
            </div>
          )}
          {grantType.startsWith('session_boost_') && (
            <div className="text-[11px] text-sky-300 bg-sky-500/10 border border-sky-500/30 rounded-lg px-3 py-2">
              Session Profit Boost — the variant IS the SKU you picked
              ({grantType === 'session_boost_ny' ? 'New York' : grantType === 'session_boost_asia' ? 'Asia' : 'London'}).
              {grantMode === 'inventory'
                ? ' The trader activates it from their Powerups page and schedules it onto an account + session window.'
                : ' Direct account grants are rejected for session boosts — switch to inventory mode.'}
            </div>
          )}
          {grantType === 'profit_bonus' && (
            <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              ⚠️ profit_bonus is NOT a passive flag — while <span className="font-mono">POWERUPS_PROFIT_BONUS_ENABLED</span>{' '}
              is ON, the cron credits REAL money (its bonusPct of net profit) to this account&apos;s Volumetrica
              balance for every winning trade closed after the grant. You are comping the trader into the
              real-money bonus stream.
            </div>
          )}
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Reason (audited)</label>
            <textarea
              value={grantReason}
              onChange={e => setGrantReason(e.target.value)}
              rows={2}
              placeholder="why this grant? (logged to webhook_logs)"
              className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500"
            />
          </div>
          <div className="flex justify-end">
            <button
              onClick={grant}
              disabled={granting || !grantType || (grantMode === 'inventory' ? !grantUserEmail.trim() : !grantAccountId.trim())}
              className="px-4 py-2 rounded-lg text-sm font-semibold border bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 hover:text-emerald-200 border-emerald-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {granting ? 'Granting…' : grantMode === 'inventory' ? 'Grant to inventory' : 'Grant to account'}
            </button>
          </div>
        </div>
      </section>

      { }
      <section className="order-3 space-y-4">
        <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Generate redeem codes</h3>
        <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 space-y-4 max-w-2xl">
          <p className="text-xs text-zinc-500">
            One-time-use codes for Discord giveaways and promos. A trader enters a code on their
            Power-Ups page and the power-up lands in their inventory to activate on an account. Each
            code works once. Session Profit Boosts and conduct waivers are grantable; balance_boost
            codes carry a fixed credit amount.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Powerup</label>
              <select
                value={rcType}
                onChange={e => setRcType(e.target.value)}
                className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
              >
                <option value="">Select…</option>
                {catalog.map(f => (
                  <option key={f.type} value={f.type}>{f.label} ({f.type})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">How many</label>
              <input
                type="number" min={1} max={500}
                value={rcCount}
                onChange={e => setRcCount(Math.max(1, Math.min(500, Number(e.target.value) || 1)))}
                className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500 font-mono"
              />
            </div>
            {rcType === 'balance_boost' && (
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Credit ($100s)</label>
                <input
                  type="number" min={100} step={100}
                  value={rcAmount}
                  onChange={e => setRcAmount(Math.max(100, Math.round((Number(e.target.value) || 100) / 100) * 100))}
                  className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500 font-mono"
                />
              </div>
            )}
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Note (optional)</label>
            <input
              value={rcNote}
              onChange={e => setRcNote(e.target.value)}
              placeholder="e.g. July Discord giveaway"
              className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500"
            />
          </div>
          <div className="flex justify-end">
            <button
              onClick={generateCodes}
              disabled={rcGenerating || !rcType}
              className="px-4 py-2 rounded-lg text-sm font-semibold border bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 hover:text-sky-200 border-sky-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {rcGenerating ? 'Generating…' : 'Generate codes'}
            </button>
          </div>
          {rcCodes.length > 0 && (
            <div className="mt-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">{rcCodes.length} code{rcCodes.length === 1 ? '' : 's'} — copy now</span>
                <button
                  onClick={() => { navigator.clipboard.writeText(rcCodes.join('\n')); showToast('success', 'Codes copied.') }}
                  className="text-[11px] text-sky-300 hover:text-sky-200"
                >Copy all</button>
              </div>
              <textarea
                readOnly
                value={rcCodes.join('\n')}
                rows={Math.min(12, rcCodes.length)}
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-emerald-300 font-mono"
              />
            </div>
          )}
        </div>

        {
 }
        <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 space-y-3 max-w-4xl">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3 flex-wrap text-xs">
              <span className="font-semibold text-zinc-200 uppercase tracking-wider">All codes</span>
              {rcCounts && (
                <span className="text-zinc-500">
                  {rcCounts.total} total · <span className="text-emerald-400">{rcCounts.open} open</span> · <span className="text-sky-400">{rcCounts.redeemed} redeemed</span> · <span className="text-zinc-400">{rcCounts.cancelled} cancelled</span>
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div className="flex rounded-lg overflow-hidden border border-zinc-700">
                {(['all', 'open', 'redeemed', 'cancelled'] as const).map(f => (
                  <button key={f} onClick={() => setRcFilter(f)}
                    className={`px-2.5 py-1 text-[11px] font-semibold capitalize ${rcFilter === f ? 'bg-sky-500/20 text-sky-300' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'}`}>{f}</button>
                ))}
              </div>
              <button onClick={loadCodes} className="text-[11px] text-zinc-400 hover:text-zinc-200 px-2">Refresh</button>
            </div>
          </div>

          {
 }
          {(() => {
            const typeCounts = new Map<string, number>()
            for (const c of rcList) typeCounts.set(c.powerupType, (typeCounts.get(c.powerupType) || 0) + 1)
            const labelFor = (t: string) => catalog.find(f => f.type === t)?.label || t
            return (
              <div className="flex items-center gap-1.5 flex-wrap">
                <button onClick={() => setRcTypeFilter('all')}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border ${rcTypeFilter === 'all' ? 'bg-zinc-700 text-white border-zinc-600' : 'bg-zinc-800/60 text-zinc-400 border-zinc-700 hover:text-zinc-200'}`}>
                  All types ({rcList.length})
                </button>
                {Array.from(typeCounts.entries()).sort((a, b) => b[1] - a[1]).map(([t, n]) => (
                  <button key={t} onClick={() => setRcTypeFilter(t)}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border ${rcTypeFilter === t ? 'bg-sky-600/30 text-sky-200 border-sky-600/50' : 'bg-zinc-800/60 text-zinc-400 border-zinc-700 hover:text-zinc-200'}`}>
                    {labelFor(t)} ({n})
                  </button>
                ))}
              </div>
            )
          })()}

          {(() => {
            const filtered = rcList.filter(c =>
              (rcFilter === 'all' || c.status === rcFilter) &&
              (rcTypeFilter === 'all' || c.powerupType === rcTypeFilter))
            if (filtered.length === 0) return <div className="text-xs text-zinc-500">No matching codes.</div>
            const pageCount = Math.ceil(filtered.length / RC_PAGE_SIZE)
            const page = Math.min(rcPage, pageCount - 1)
            const shown = filtered.slice(page * RC_PAGE_SIZE, (page + 1) * RC_PAGE_SIZE)
            const fmtDate = (d: any) => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
            return (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-zinc-500 border-b border-zinc-700">
                        <th className="text-left py-2 pr-3">Code</th>
                        <th className="text-left py-2 px-3">Power-up</th>
                        <th className="text-left py-2 px-3">Status</th>
                        <th className="text-left py-2 px-3">Redeemed by</th>
                        <th className="text-left py-2 px-3">Created</th>
                        <th className="text-left py-2 px-3">Used</th>
                        <th className="text-right py-2 pl-3">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((c: any) => (
                        <tr key={c.code} className="border-b border-zinc-800/60">
                          <td className="py-2 pr-3 font-mono text-zinc-200">{c.code}</td>
                          <td className="py-2 px-3 text-zinc-400">{(catalog.find(f => f.type === c.powerupType)?.label || c.powerupType)}{c.amountUsd ? ` ($${Number(c.amountUsd).toLocaleString()})` : ''}</td>
                          <td className="py-2 px-3">
                            <span className={`font-semibold ${c.status === 'redeemed' ? 'text-sky-400' : c.status === 'cancelled' ? 'text-zinc-500' : 'text-emerald-400'}`}>{c.status}</span>
                          </td>
                          <td className="py-2 px-3 text-zinc-400 font-mono">{c.redeemedByEmail || '—'}</td>
                          <td className="py-2 px-3 text-zinc-500 whitespace-nowrap">{fmtDate(c.createdAt)}</td>
                          <td className="py-2 px-3 text-zinc-400 whitespace-nowrap">{c.status === 'redeemed' ? fmtDate(c.redeemedAt) : '—'}</td>
                          <td className="py-2 pl-3 text-right">
                            {c.status === 'open'
                              ? <button onClick={() => cancelCode(c.code)} className="text-[11px] text-red-400 hover:text-red-300">Cancel</button>
                              : <span className="text-zinc-700">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filtered.length > RC_PAGE_SIZE && (
                  <div className="flex items-center justify-between gap-3 text-xs text-zinc-400 pt-1">
                    <span>Showing {page * RC_PAGE_SIZE + 1}–{Math.min((page + 1) * RC_PAGE_SIZE, filtered.length)} of {filtered.length}</span>
                    <div className="flex items-center gap-2">
                      <button onClick={() => setRcPage(p => Math.max(0, p - 1))} disabled={page === 0}
                        className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed">Prev</button>
                      <span className="text-zinc-500">Page {page + 1} / {pageCount}</span>
                      <button onClick={() => setRcPage(p => Math.min(pageCount - 1, p + 1))} disabled={page + 1 >= pageCount}
                        className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed">Next</button>
                    </div>
                  </div>
                )}
              </>
            )
          })()}
        </div>
      </section>
    </div>
  )
}
