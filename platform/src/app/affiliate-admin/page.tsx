'use client'

import { BRAND } from '@/config/brand'

import { useCallback, useEffect, useMemo, useState } from 'react'
import AffiliateRequestsTab from '@/components/admin/AffiliateRequestsTab'

type Tab = 'overview' | 'requests' | 'payouts' | 'access'
type WindowKey = 'd1' | 'd7' | 'd30' | 'd90' | 'all' | 'custom'

const PAGE_SIZE = 25
const usd = (cents: number) => `$${(Math.round(Number(cents) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const WINDOWS: Array<{ key: WindowKey; label: string }> = [
  { key: 'd1', label: '24H' }, { key: 'd7', label: '7D' }, { key: 'd30', label: '30D' }, { key: 'd90', label: '90D' }, { key: 'all', label: 'ALL' }, { key: 'custom', label: 'CUSTOM' },
]

const card = 'rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.06] to-white/[0.02] backdrop-blur'
const label = 'text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500'

function Pills<T extends string>({ value, options, onChange }: { value: T; options: Array<{ key: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-xl border border-white/10 bg-black/30 p-1 gap-1">
      {options.map(o => (
        <button
          key={o.key}
          onClick={() => onChange(o.key)}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold tracking-wide transition-colors ${value === o.key
            ? 'bg-[#DC143C] text-white shadow-[0_0_14px_rgba(220,20,60,0.35)]'
            : 'text-zinc-400 hover:text-white'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Search({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <input
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder || 'Search…'}
      className="w-full sm:w-64 rounded-xl bg-black/30 border border-white/10 px-3.5 py-2 text-sm text-white placeholder-zinc-600 outline-none focus:border-[#DC143C]/60 focus:ring-1 focus:ring-[#DC143C]/40"
    />
  )
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  if (pages <= 1) return null
  return (
    <div className="flex items-center justify-between mt-3 text-xs text-zinc-500">
      <span className="tabular-nums">{total.toLocaleString()} rows · page {page + 1} / {pages}</span>
      <div className="flex gap-1.5">
        <button disabled={page === 0} onClick={() => onPage(page - 1)} className="rounded-lg border border-white/10 px-3 py-1.5 hover:text-white hover:border-white/25 disabled:opacity-30">Prev</button>
        <button disabled={page >= pages - 1} onClick={() => onPage(page + 1)} className="rounded-lg border border-white/10 px-3 py-1.5 hover:text-white hover:border-white/25 disabled:opacity-30">Next</button>
      </div>
    </div>
  )
}

function Th({ label: l, k, sort, onSort, right }: { label: string; k?: string; sort?: { key: string; dir: 'asc' | 'desc' }; onSort?: (k: string) => void; right?: boolean }) {
  const active = k && sort?.key === k
  return (
    <th
      onClick={k && onSort ? () => onSort(k) : undefined}
      className={`px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] whitespace-nowrap select-none ${right ? 'text-right' : 'text-left'} ${k ? 'cursor-pointer hover:text-white' : ''} ${active ? 'text-[#ff5c7a]' : 'text-zinc-500'}`}
      title={k ? 'Click to sort (toggles high→low / low→high)' : undefined}
    >
      {l}{active ? (sort!.dir === 'desc' ? ' ▼' : ' ▲') : ''}
    </th>
  )
}

export default function AffiliateAdminPage() {
  const [me, setMe] = useState<any>(null)
  const [authState, setAuthState] = useState<'loading' | 'ok' | 'denied'>('loading')
  const [tab, setTab] = useState<Tab>('overview')
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ type, text })
    setTimeout(() => setToast(null), 5000)
  }, [])

  useEffect(() => {
    fetch('/api/auth/me')
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => {
        const u = d?.user || d
        if (u?.isAdmin || u?.isAffiliateAdmin) { setMe(u); setAuthState('ok') }
        else setAuthState('denied')
      })
      .catch(() => setAuthState('denied'))
  }, [])

  if (authState === 'loading') return <Shell><p className="text-sm text-zinc-500 p-8">Loading…</p></Shell>
  if (authState === 'denied') {
    if (typeof window !== 'undefined') window.location.href = '/dashboard'
    return <Shell><p className="text-sm text-zinc-500 p-8">Redirecting…</p></Shell>
  }

  const rawPerms = me?.affiliateAdminPerms || {}
  const perms = me?.isAdmin
    ? { view_overview: true, view_requests: true, grant_accounts: true, code_changes: true, view_payouts: true, role: 'admin' }
    : {
        role: rawPerms.role === 'admin' ? 'admin' : 'moderator',

        view_overview: rawPerms.view_overview !== false,
        view_requests: rawPerms.view_requests !== false,
        grant_accounts: rawPerms.grant_accounts === true,
        code_changes: rawPerms.code_changes === true,
        view_payouts: rawPerms.view_payouts === true || rawPerms.role === 'admin',
      }

  const tabs: Array<{ key: Tab; label: string; show: boolean }> = [
    { key: 'overview', label: 'Overview', show: perms.view_overview === true },
    { key: 'requests', label: 'Account Requests', show: perms.view_requests === true },
    { key: 'payouts', label: 'Payouts', show: perms.view_payouts === true },
    { key: 'access', label: 'Access', show: !!me?.isAdmin },
  ]

  return (
    <Shell>
      <header className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white">Affiliate Admin</h1>
            <p className="text-xs text-zinc-500 mt-0.5">
              {BRAND.name} affiliate program · {me?.isAdmin ? 'Full admin' : perms.role === 'admin' ? 'Affiliate admin' : rawPerms.role === 'head' ? 'Head Affiliate (your network)' : 'Moderator'}
            </p>
          </div>
          <a href="/dashboard" className="text-xs text-zinc-400 hover:text-white border border-white/10 rounded-xl px-3.5 py-2 hover:border-white/25 transition-colors">← Dashboard</a>
        </div>
        <Pills value={tab} options={tabs.filter(t => t.show).map(t => ({ key: t.key, label: t.label }))} onChange={setTab} />
      </header>

      {toast && (
        <div className={`fixed top-4 right-4 z-50 rounded-xl px-4 py-2.5 text-sm font-medium border backdrop-blur ${toast.type === 'success'
          ? 'bg-emerald-950/90 text-emerald-300 border-emerald-700'
          : 'bg-red-950/90 text-red-300 border-red-700'}`}>
          {toast.text}
        </div>
      )}

      {tab === 'overview' && perms.view_overview && <OverviewTab />}
      {tab === 'requests' && perms.view_requests && <AffiliateRequestsTab showToast={showToast} canAct={perms.grant_accounts === true} canActCodes={perms.code_changes === true} />}
      {tab === 'payouts' && (me?.isAdmin || perms.view_payouts) && <PayoutsTab />}
      {tab === 'access' && me?.isAdmin && <AccessTab showToast={showToast} />}
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[#0B0B0F] text-zinc-100" style={{
      backgroundImage: 'radial-gradient(ellipse 60% 40% at 50% -10%, rgba(220,20,60,0.09), transparent), radial-gradient(ellipse 40% 30% at 90% 10%, rgba(120,60,220,0.05), transparent)',
    }}>
      <div className="max-w-7xl mx-auto px-4 py-8">{children}</div>
    </div>
  )
}

function OverviewTab() {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState('')
  const [win, setWin] = useState<WindowKey>('d30')
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'revenue', dir: 'desc' })
  const [page, setPage] = useState(0)
  const [openCode, setOpenCode] = useState<string | null>(null)

  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [applied, setApplied] = useState<{ from: string; to: string } | null>(null)

  useEffect(() => {
    const qs = applied ? `?from=${applied.from}&to=${applied.to}` : ''
    fetch(`/api/admin/affiliate-analytics${qs}`)
      .then(r => (r.ok ? r.json() : r.json().then((e: any) => Promise.reject(e?.error || 'Failed'))))
      .then(setData)
      .catch(e => setError(String(e)))
  }, [applied])

  const winVal = useCallback((a: any, kind: 'clicks' | 'sales' | 'revenue'): number => {
    if (win === 'custom') {
      return kind === 'clicks' ? (a.clicksCustom ?? 0) : kind === 'sales' ? (a.salesCustom ?? 0) : (a.revenueCentsCustom ?? 0)
    }
    if (kind === 'clicks') {
      return win === 'd1' ? a.clicks24h : win === 'd7' ? a.clicks7d : win === 'd30' ? a.clicks30d : win === 'd90' ? a.clicks90d : a.clicksTotal
    }
    const w = kind === 'sales' ? a.salesByWindow : a.revenueCentsByWindow
    if (win === 'all') return kind === 'sales' ? a.sales : a.revenueCents
    return w?.[win] ?? 0
  }, [win])

  const rows = useMemo(() => {
    let r: any[] = [...(data?.affiliates || [])]
    const needle = q.trim().toLowerCase()
    if (needle) r = r.filter(a => `${a.name} ${a.email} ${a.affiliateCode}`.toLowerCase().includes(needle))
    const get = (a: any): number | string => {
      switch (sort.key) {
        case 'code': return (a.affiliateCode || '').toLowerCase()
        case 'clicks': return winVal(a, 'clicks')
        case 'signups': return a.signups ?? 0
        case 'paid': return a.paidCustomers ?? 0
        case 'sales': return winVal(a, 'sales')
        case 'revenue': return winVal(a, 'revenue')
        case 'commPending': return a.commissionPendingCents ?? 0
        case 'refund': return a.refundRate ?? 0
        default: return 0
      }
    }
    r.sort((a, b) => {
      const va = get(a), vb = get(b)
      const cmp = typeof va === 'string' ? String(va).localeCompare(String(vb)) : Number(va) - Number(vb)
      return sort.dir === 'asc' ? cmp : -cmp
    })
    return r
  }, [data, q, sort, winVal])

  useEffect(() => { setPage(0) }, [q, win, sort])

  if (error) return <p className="text-sm text-red-400">{error}</p>
  if (!data) return <p className="text-sm text-zinc-500">Loading analytics…</p>

  const totals = rows.reduce((t, a) => ({
    clicks: t.clicks + winVal(a, 'clicks'),
    sales: t.sales + winVal(a, 'sales'),
    revenue: t.revenue + winVal(a, 'revenue'),
    signups: t.signups + (a.signups ?? 0),
  }), { clicks: 0, sales: 0, revenue: 0, signups: 0 })
  const s = data.summary || {}

  const cards: Array<[string, string]> = [
    ['Affiliates', String(s.totalAffiliates ?? rows.length)],
    ['Active (7d)', String(s.activeLast7d ?? 0)],
    [`Clicks (${win === 'custom' && applied ? `${applied.from} → ${applied.to}` : WINDOWS.find(w => w.key === win)!.label})`, totals.clicks.toLocaleString()],
    ['Signups (all)', totals.signups.toLocaleString()],
    [`Sales (${WINDOWS.find(w => w.key === win)!.label})`, totals.sales.toLocaleString()],
    [`Revenue (${WINDOWS.find(w => w.key === win)!.label})`, usd(totals.revenue)],
    ['Commission pending', usd(s.totalCommissionPendingCents ?? 0)],
    ['Commission paid', usd(s.totalCommissionPaidCents ?? 0)],
  ]

  const pageRows = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const onSort = (k: string) => setSort(cur => cur.key === k ? { key: k, dir: cur.dir === 'desc' ? 'asc' : 'desc' } : { key: k, dir: 'desc' })

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Pills value={win} options={WINDOWS} onChange={setWin} />
          {win === 'custom' && (
            <div className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-black/30 px-2 py-1">
              <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)}
                className="bg-transparent text-xs text-white outline-none [color-scheme:dark]" />
              <span className="text-zinc-600 text-xs">→</span>
              <input type="date" value={toDate} onChange={e => setToDate(e.target.value)}
                className="bg-transparent text-xs text-white outline-none [color-scheme:dark]" />
              <button
                disabled={!fromDate || !toDate || fromDate > toDate}
                onClick={() => setApplied({ from: fromDate, to: toDate })}
                className="ml-1 rounded-lg bg-[#DC143C] px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-40"
              >Apply</button>
            </div>
          )}
        </div>
        <Search value={q} onChange={setQ} placeholder="Search name, email, code…" />
      </div>
      {win === 'custom' && !applied && (
        <p className="text-xs text-amber-400/90 mb-3">Pick a start and end date, then Apply.</p>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
        {cards.map(([l, v]) => (
          <div key={l} className={`${card} p-4`}>
            <p className={label}>{l}</p>
            <p className="text-xl font-bold mt-1.5 tabular-nums text-white">{v}</p>
          </div>
        ))}
      </div>

      <div className={`${card} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-black/40">
              <tr>
                <Th label="Affiliate" />
                <Th label="Code" k="code" sort={sort} onSort={onSort} />
                <Th label={`Clicks ${WINDOWS.find(w => w.key === win)!.label}`} k="clicks" sort={sort} onSort={onSort} right />
                <Th label="Signups" k="signups" sort={sort} onSort={onSort} right />
                <Th label="Paid cust." k="paid" sort={sort} onSort={onSort} right />
                <Th label={`Sales ${WINDOWS.find(w => w.key === win)!.label}`} k="sales" sort={sort} onSort={onSort} right />
                <Th label={`Revenue ${WINDOWS.find(w => w.key === win)!.label}`} k="revenue" sort={sort} onSort={onSort} right />
                <Th label="Comm. pending" k="commPending" sort={sort} onSort={onSort} right />
                <Th label="Refund %" k="refund" sort={sort} onSort={onSort} right />
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {pageRows.map((a) => (
                <AffiliateRow key={a.id} a={a} win={win} winVal={winVal} open={openCode === a.affiliateCode} onToggle={() => setOpenCode(openCode === a.affiliateCode ? null : a.affiliateCode)} />
              ))}
              {pageRows.length === 0 && (
                <tr><td colSpan={9} className="px-3 py-8 text-center text-zinc-500">No affiliates match.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <Pager page={page} total={rows.length} onPage={setPage} />
    </div>
  )
}

function AffiliateRow({ a, win, winVal, open, onToggle }: { a: any; win: WindowKey; winVal: (a: any, k: 'clicks' | 'sales' | 'revenue') => number; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr onClick={onToggle} className={`cursor-pointer transition-colors ${open ? 'bg-white/[0.05]' : 'hover:bg-white/[0.03]'}`}>
        <td className="px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className={`text-[10px] transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
            <div>
              <div className="font-medium text-white">{a.name || '—'} {a.activeLast7d && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 align-middle" title="Active last 7d" />}</div>
              <div className="text-[11px] text-zinc-500">{a.email}</div>
            </div>
          </div>
        </td>
        <td className="px-3 py-2.5 font-mono text-xs text-zinc-300">{a.affiliateCode || '—'}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">{winVal(a, 'clicks').toLocaleString()}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">{a.signups ?? 0}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">{a.paidCustomers ?? 0}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">{winVal(a, 'sales').toLocaleString()}</td>
        <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-white">{usd(winVal(a, 'revenue'))}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">{usd(a.commissionPendingCents ?? 0)}</td>
        <td className="px-3 py-2.5 text-right tabular-nums">{(a.sales ?? 0) > 0 ? `${Math.round((a.refundRate ?? 0) * 100)}%` : '—'}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={9} className="bg-black/30 px-4 py-4">
            <AffiliateDetail a={a} />
          </td>
        </tr>
      )}
    </>
  )
}

function AffiliateDetail({ a }: { a: any }) {
  const [detail, setDetail] = useState<any>(null)
  const [err, setErr] = useState('')
  const [suPage, setSuPage] = useState(0)
  const [suQ, setSuQ] = useState('')
  const [coPage, setCoPage] = useState(0)
  const [view, setView] = useState<'signups' | 'commissions'>('signups')

  useEffect(() => {
    if (!a.affiliateCode) return
    fetch(`/api/admin/affiliate-analytics/detail?code=${encodeURIComponent(a.affiliateCode)}`)
      .then(r => (r.ok ? r.json() : r.json().then((e: any) => Promise.reject(e?.error || 'Failed'))))
      .then(setDetail)
      .catch(e => setErr(String(e)))
  }, [a.affiliateCode])

  const stat = (l: string, v: string) => (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2.5">
      <p className={label}>{l}</p>
      <p className="text-sm font-bold mt-0.5 tabular-nums text-white">{v}</p>
    </div>
  )

  const signups: any[] = useMemo(() => {
    let r = detail?.signups || []
    const needle = suQ.trim().toLowerCase()
    if (needle) r = r.filter((u: any) => `${u.email} ${u.name} ${u.surname} ${u.country}`.toLowerCase().includes(needle))
    return r
  }, [detail, suQ])
  const commissions: any[] = detail?.commissions || []

  return (
    <div>
      { }
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 mb-4">
        {stat('Joined', a.joinedAt ? new Date(a.joinedAt).toLocaleDateString() : '—')}
        {stat('Commission rate', `${Math.round((a.commissionRate ?? 0) * 100)}%`)}
        {stat('Buyer discount', a.discountRate != null ? `${Math.round(a.discountRate * 100)}%` : 'default')}
        {stat('Clicks 24h / 7d', `${a.clicks24h ?? 0} / ${a.clicks7d ?? 0}`)}
        {stat('Clicks 30d / 90d', `${a.clicks30d ?? 0} / ${a.clicks90d ?? 0}`)}
        {stat('Clicks lifetime', (a.clicksTotal ?? 0).toLocaleString())}
        {stat('Signups', String(a.signups ?? 0))}
        {stat('Paid customers', String(a.paidCustomers ?? 0))}
        {stat('Repeat customers', String(a.repeatCustomers ?? 0))}
        {stat('Click → signup', `${a.clickToSignupPct ?? 0}%`)}
        {stat('Signup → sale', `${a.signupToSalePct ?? 0}%`)}
        {stat('Click → sale', `${a.clickToSalePct ?? 0}%`)}
        {stat('Sales lifetime', String(a.sales ?? 0))}
        {stat('Revenue lifetime', usd(a.revenueCents ?? 0))}
        {stat('AOV', usd(a.aovCents ?? 0))}
        {stat('EPC', usd(a.epcCents ?? 0))}
        {stat('RPC', usd(a.rpcCents ?? 0))}
        {stat('Refunds', `${a.refundedSales ?? 0} (${Math.round((a.refundRate ?? 0) * 100)}%)`)}
        {stat('Comm. earned', usd(a.commissionEarnedCents ?? 0))}
        {stat('Comm. pending', usd(a.commissionPendingCents ?? 0))}
        {stat('Comm. paid', usd(a.commissionPaidCents ?? 0))}
        {stat('Top source', a.topUtmSource ? `${a.topUtmSource.value} (${a.topUtmSource.count})` : '—')}
        {stat('Top landing', a.topLandingPath ? a.topLandingPath.value : '—')}
        {stat('Last click', a.daysSinceLastClick != null ? `${a.daysSinceLastClick}d ago` : 'never')}
      </div>

      { }
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <Pills value={view} options={[{ key: 'signups', label: `Signups (${detail?.signups?.length ?? '…'})` }, { key: 'commissions', label: `Commissions (${commissions.length})` }]} onChange={v => setView(v)} />
        {view === 'signups' && <Search value={suQ} onChange={v => { setSuQ(v); setSuPage(0) }} placeholder="Search signups…" />}
      </div>
      {err && <p className="text-xs text-red-400">{err}</p>}
      {!detail && !err && <p className="text-xs text-zinc-500">Loading detail…</p>}

      {detail && view === 'signups' && (
        <div className="rounded-xl border border-white/[0.07] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-black/40">
                <tr>
                  {['User', 'Country', 'Signed up', 'Orders', 'Spend', 'Funded accts', 'Last purchase'].map(h => (
                    <th key={h} className="text-left px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500 whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {signups.slice(suPage * PAGE_SIZE, (suPage + 1) * PAGE_SIZE).map((u: any) => (
                  <tr key={u.id} className="hover:bg-white/[0.03]">
                    <td className="px-3 py-2">
                      <span className="text-white font-medium">{[u.name, u.surname].filter(Boolean).join(' ') || '—'}</span>
                      <span className="text-zinc-500 ml-2">{u.email}</span>
                    </td>
                    <td className="px-3 py-2 text-zinc-400">{u.country || '—'}</td>
                    <td className="px-3 py-2 text-zinc-400">{new Date(u.signed_up_at).toLocaleDateString()}</td>
                    <td className="px-3 py-2 tabular-nums">{u.orders}</td>
                    <td className="px-3 py-2 tabular-nums font-medium text-white">{usd(u.spend_cents)}</td>
                    <td className="px-3 py-2 tabular-nums">{u.funded_accounts}</td>
                    <td className="px-3 py-2 text-zinc-400">{u.last_purchase_at ? new Date(u.last_purchase_at).toLocaleDateString() : 'never'}</td>
                  </tr>
                ))}
                {signups.length === 0 && <tr><td colSpan={7} className="px-3 py-5 text-center text-zinc-500">No signups yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="px-3 pb-2"><Pager page={suPage} total={signups.length} onPage={setSuPage} /></div>
        </div>
      )}

      {detail && view === 'commissions' && (
        <div className="rounded-xl border border-white/[0.07] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-black/40">
                <tr>
                  {['Date', 'Amount', 'Type', 'Status', 'From customer', 'Paid at'].map(h => (
                    <th key={h} className="text-left px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500 whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {commissions.slice(coPage * PAGE_SIZE, (coPage + 1) * PAGE_SIZE).map((c: any) => (
                  <tr key={c.id} className="hover:bg-white/[0.03]">
                    <td className="px-3 py-2 text-zinc-400">{new Date(c.created_at).toLocaleDateString()}</td>
                    <td className="px-3 py-2 tabular-nums font-medium text-white">{usd(c.amount)}</td>
                    <td className="px-3 py-2 text-zinc-400">{c.commission_type || 'direct'}</td>
                    <td className="px-3 py-2">
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${c.status === 'paid'
                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                        : c.status === 'clawed_back'
                          ? 'bg-red-500/10 text-red-300 border-red-500/30'
                          : 'bg-amber-500/10 text-amber-300 border-amber-500/30'}`}>{c.status}</span>
                    </td>
                    <td className="px-3 py-2 text-zinc-500">{c.referred_email || '—'}</td>
                    <td className="px-3 py-2 text-zinc-400">{c.paid_at ? new Date(c.paid_at).toLocaleDateString() : '—'}</td>
                  </tr>
                ))}
                {commissions.length === 0 && <tr><td colSpan={6} className="px-3 py-5 text-center text-zinc-500">No commissions yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="px-3 pb-2"><Pager page={coPage} total={commissions.length} onPage={setCoPage} /></div>
        </div>
      )}
    </div>
  )
}

function PayoutsTab() {
  const [payouts, setPayouts] = useState<any[] | null>(null)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'all' | 'paid' | 'pending' | 'processing' | 'failed'>('all')
  const [win, setWin] = useState<WindowKey>('all')
  const [pFrom, setPFrom] = useState('')
  const [pTo, setPTo] = useState('')
  const [page, setPage] = useState(0)

  useEffect(() => {
    fetch('/api/admin/affiliate-payouts')
      .then(r => (r.ok ? r.json() : r.json().then((e: any) => Promise.reject(e?.error || 'Failed'))))
      .then(d => setPayouts(d.payouts || []))
      .catch(e => setError(String(e)))
  }, [])

  const rows = useMemo(() => {
    let r = payouts || []
    if (status !== 'all') r = r.filter((p: any) => p.status === status)
    if (win === 'custom') {
      if (pFrom) r = r.filter((p: any) => p.createdAt && new Date(p.createdAt) >= new Date(pFrom))
      if (pTo) { const end = new Date(pTo); end.setHours(23, 59, 59, 999); r = r.filter((p: any) => p.createdAt && new Date(p.createdAt) <= end) }
    } else if (win !== 'all') {
      const days = win === 'd1' ? 1 : win === 'd7' ? 7 : win === 'd30' ? 30 : 90
      const cutoff = Date.now() - days * 86400_000
      r = r.filter((p: any) => p.createdAt && new Date(p.createdAt).getTime() >= cutoff)
    }
    const needle = q.trim().toLowerCase()
    if (needle) r = r.filter((p: any) => `${p.userName || p.affiliateName || ''} ${p.userEmail || p.affiliateEmail || ''}`.toLowerCase().includes(needle))
    return r
  }, [payouts, q, status, win, pFrom, pTo])

  useEffect(() => { setPage(0) }, [q, status, win, pFrom, pTo])

  if (error) return <p className="text-sm text-red-400">{error}</p>
  if (!payouts) return <p className="text-sm text-zinc-500">Loading payouts…</p>

  const totalShown = rows.reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0)
  const pageRows = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Pills value={status} options={[{ key: 'all', label: 'All' }, { key: 'paid', label: 'Paid' }, { key: 'pending', label: 'Pending' }, { key: 'processing', label: 'Processing' }, { key: 'failed', label: 'Failed' }] as any} onChange={setStatus as any} />
          <Pills value={win} options={WINDOWS} onChange={setWin} />
          {win === 'custom' && (
            <div className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-black/30 px-2 py-1">
              <input type="date" value={pFrom} onChange={e => setPFrom(e.target.value)} className="bg-transparent text-xs text-white outline-none [color-scheme:dark]" />
              <span className="text-zinc-600 text-xs">→</span>
              <input type="date" value={pTo} onChange={e => setPTo(e.target.value)} className="bg-transparent text-xs text-white outline-none [color-scheme:dark]" />
            </div>
          )}
        </div>
        <Search value={q} onChange={setQ} placeholder="Search affiliate…" />
      </div>
      <p className="text-xs text-zinc-500 mb-3 tabular-nums">{rows.length} payouts · {usd(totalShown)} shown · read-only (sends happen in main admin)</p>
      <div className={`${card} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-black/40">
              <tr>
                {['Affiliate', 'Amount', 'Kind', 'Status', 'Requested', 'Processed'].map(h => (
                  <th key={h} className="text-left px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500 whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {pageRows.map((p: any) => (
                <tr key={p.id} className="hover:bg-white/[0.03]">
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-white">{p.userName || p.affiliateName || '—'}</div>
                    <div className="text-[11px] text-zinc-500">{p.userEmail || p.affiliateEmail || ''}</div>
                  </td>
                  <td className="px-3 py-2.5 tabular-nums font-semibold text-white">{usd(Number(p.amount) || 0)}</td>
                  <td className="px-3 py-2.5 text-xs text-zinc-400">{p.payoutKind === 'commission_credit' ? `credit → ${p.grantedAccountSize || 'account'}` : 'cash'}</td>
                  <td className="px-3 py-2.5">
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${p.status === 'paid'
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : p.status === 'failed'
                        ? 'bg-red-500/10 text-red-300 border-red-500/30'
                        : 'bg-amber-500/10 text-amber-300 border-amber-500/30'}`}>{p.status}</span>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-zinc-400">{p.createdAt ? new Date(p.createdAt).toLocaleDateString() : '—'}</td>
                  <td className="px-3 py-2.5 text-xs text-zinc-400">{p.processedAt ? new Date(p.processedAt).toLocaleDateString() : '—'}</td>
                </tr>
              ))}
              {pageRows.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-zinc-500">No payouts match.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <Pager page={page} total={rows.length} onPage={setPage} />
    </div>
  )
}

const PERM_DEFS: Array<{ key: 'view_overview' | 'view_requests' | 'grant_accounts' | 'code_changes' | 'view_payouts'; label: string; hint: string; kind: 'view' | 'action' }> = [
  { key: 'view_overview', label: 'View analytics', hint: 'Overview tab: program stats, per-affiliate drill-downs, signups', kind: 'view' },
  { key: 'view_requests', label: 'View requests', hint: 'See the account-request queue and requester stats', kind: 'view' },
  { key: 'view_payouts', label: 'View payouts', hint: 'See the payout history tab (read-only)', kind: 'view' },
  { key: 'grant_accounts', label: 'Grant accounts', hint: 'ACTION: approve / deny / grant-remainder on account requests', kind: 'action' },
  { key: 'code_changes', label: 'Approve code changes', hint: 'ACTION: approve affiliate code-change requests', kind: 'action' },
]

function AccessTab({ showToast }: { showToast: (type: 'success' | 'error', text: string) => void }) {
  const [holders, setHolders] = useState<any[] | null>(null)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'admin' | 'moderator' | 'head'>('moderator')
  const [perms, setPerms] = useState<Record<string, boolean>>({ view_overview: true, view_requests: true, view_payouts: false, grant_accounts: false, code_changes: false })
  const [admins, setAdmins] = useState<any[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    fetch('/api/admin/affiliate-admin-access')
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => { setHolders(d.holders || []); setAdmins(d.admins || []) })
      .catch(() => setHolders([]))
  }, [])
  useEffect(() => { load() }, [load])

  const applyRolePreset = (r: 'admin' | 'moderator' | 'head') => {
    setRole(r)

    if (r === 'head') setPerms({ view_overview: true, view_requests: false, view_payouts: false, grant_accounts: false, code_changes: false })
    else setPerms({ view_overview: true, view_requests: true, view_payouts: r === 'admin', grant_accounts: r === 'admin', code_changes: r === 'admin' })
  }

  const send = async (payload: any, okMsg: string) => {
    setBusy(true)
    try {
      const res = await fetch('/api/admin/affiliate-admin-access', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d?.error || 'Failed')
      showToast('success', okMsg)
      load()
    } catch (e: any) {
      showToast('error', e?.message || 'Failed')
    } finally { setBusy(false) }
  }

  return (
    <div className="max-w-2xl">
      <div className={`${card} p-5 mb-6`}>
        <p className={label}>Grant access</p>
        <p className="text-xs text-zinc-500 mt-1 mb-4">Grants THIS panel only — never the main admin. Role sets the checkboxes; fine-tune below.</p>
        <div className="flex flex-col sm:flex-row gap-2 mb-3">
          <input
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder="user@example.com"
            className="flex-1 rounded-xl bg-black/30 border border-white/10 px-3.5 py-2 text-sm outline-none focus:border-[#DC143C]/60"
          />
          <Pills value={role} options={[{ key: 'moderator', label: 'Moderator' }, { key: 'head', label: 'Head Affiliate' }, { key: 'admin', label: 'Admin' }] as any} onChange={applyRolePreset as any} />
        </div>
        {role === 'head' && (
          <p className="text-xs text-amber-400/90 mb-3">Head Affiliate sees analytics for ONLY the affiliates they personally signed up (their referral network) — never the full program. Only full admins see everything.</p>
        )}
        <div className="space-y-2.5 mb-4">
          {(['view', 'action'] as const).map(kind => (
            <div key={kind}>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-600 mb-1.5">{kind === 'view' ? 'Can view' : 'Can do'}</p>
              <div className="flex flex-wrap gap-4">
                {PERM_DEFS.filter(p => p.kind === kind).map(p => (
                  <label key={p.key} className="flex items-center gap-2 text-sm text-zinc-300 cursor-pointer" title={p.hint}>
                    <input
                      type="checkbox"
                      checked={perms[p.key]}
                      onChange={e => setPerms(cur => ({ ...cur, [p.key]: e.target.checked }))}
                      className="h-4 w-4 rounded accent-[#DC143C]"
                    />
                    <span>{p.label}</span>
                    <span className="text-[10px] text-zinc-600 hidden sm:inline">— {p.hint.replace('ACTION: ', '')}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
        <button
          disabled={busy || !email.trim()}
          onClick={() => send({ action: 'grant', email: email.trim(), role, perms }, `Granted ${role}: ${email.trim()}`).then(() => setEmail(''))}
          className="rounded-xl bg-[#DC143C] px-5 py-2 text-sm font-semibold text-white disabled:opacity-40 shadow-[0_0_18px_rgba(220,20,60,0.3)]"
        >
          Grant access
        </button>
      </div>

      <p className={`${label} mb-2`}>Full admins — always full access</p>
      <div className="space-y-2 mb-6">
        {admins.map((a: any) => (
          <div key={a.id} className={`${card} px-4 py-3 flex items-center justify-between`}>
            <div>
              <p className="text-sm font-semibold text-white">{[a.name, a.surname].filter(Boolean).join(' ') || a.email}</p>
              <p className="text-[11px] text-zinc-500">{a.email}</p>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-md bg-[#DC143C]/15 text-[#ff5c7a] border border-[#DC143C]/40">Admin</span>
          </div>
        ))}
        {admins.length === 0 && <p className="text-xs text-zinc-600">No full admins found.</p>}
      </div>

      <p className={`${label} mb-2`}>Granted affiliate admins</p>
      <div className="space-y-3">
        {holders === null && <p className="text-sm text-zinc-500">Loading…</p>}
        {holders?.map((h: any) => <HolderCard key={h.id} h={h} busy={busy} onSave={(role, perms) => send({ action: 'update', email: h.email, role, perms }, `Updated ${h.email}`)} onRevoke={() => send({ action: 'revoke', email: h.email }, `Revoked ${h.email}`)} />)}
        {holders?.length === 0 && <p className="text-sm text-zinc-500">Nobody granted yet — full admins always have access.</p>}
      </div>
    </div>
  )
}

function HolderCard({ h, busy, onSave, onRevoke }: { h: any; busy: boolean; onSave: (role: string, perms: Record<string, boolean>) => void; onRevoke: () => void }) {
  const initial = h.perms || {}
  const [role, setRole] = useState<'admin' | 'moderator' | 'head'>(initial.role === 'admin' ? 'admin' : initial.role === 'head' ? 'head' : 'moderator')
  const [perms, setPerms] = useState<Record<string, boolean>>({
    view_overview: initial.view_overview !== false,
    view_requests: initial.view_requests !== false,
    view_payouts: initial.view_payouts === true || initial.role === 'admin',
    grant_accounts: initial.grant_accounts === true,
    code_changes: initial.code_changes === true,
  })
  const [dirty, setDirty] = useState(false)

  return (
    <div className={`${card} p-4`}>
      <div className="flex items-center justify-between mb-3">
        <div>
          <p className="text-sm font-semibold text-white">{[h.name, h.surname].filter(Boolean).join(' ') || h.email}</p>
          <p className="text-[11px] text-zinc-500">{h.email}{h.affiliate_code ? ` · code ${h.affiliate_code}` : ''}</p>
        </div>
        <button disabled={busy} onClick={onRevoke} className="text-xs text-red-400 hover:text-red-300 border border-red-900/60 rounded-xl px-3 py-1.5 disabled:opacity-40">Revoke</button>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Pills value={role} options={[{ key: 'moderator', label: 'Moderator' }, { key: 'head', label: 'Head Aff.' }, { key: 'admin', label: 'Admin' }] as any} onChange={(r: any) => { setRole(r); if (r === 'head') setPerms({ view_overview: true, view_requests: false, view_payouts: false, grant_accounts: false, code_changes: false }); else setPerms({ view_overview: true, view_requests: true, view_payouts: r === 'admin', grant_accounts: r === 'admin', code_changes: r === 'admin' }); setDirty(true) }} />
        {(role === 'head' || initial.scope === 'network') && (
          <span className="text-[10px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-300 border border-amber-500/30" title="Sees only the affiliates they signed up">Network scope</span>
        )}
        {PERM_DEFS.map(p => (
          <label key={p.key} className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer" title={p.hint}>
            <input
              type="checkbox"
              checked={perms[p.key]}
              onChange={e => { setPerms(cur => ({ ...cur, [p.key]: e.target.checked })); setDirty(true) }}
              className="h-3.5 w-3.5 rounded accent-[#DC143C]"
            />
            {p.label}
          </label>
        ))}
        {dirty && (
          <button disabled={busy} onClick={() => { onSave(role, perms); setDirty(false) }} className="text-xs font-semibold text-white bg-[#DC143C] rounded-xl px-4 py-1.5 disabled:opacity-40">Save</button>
        )}
      </div>
    </div>
  )
}
