'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'

type TabKey = 'fleet' | 'detail' | 'ops' | 'conformance'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'fleet', label: 'Fleet' },
  { key: 'detail', label: 'Account Detail' },
  { key: 'ops', label: 'Live Ops' },
  { key: 'conformance', label: 'Conformance' },
]

interface FleetAccount {
  id: string
  externalAccountId: string | null
  externalUserId: string | null
  accountType: string
  accountSize: number
  billingStyle: string | null
  status: string
  createdAt: string
  failedAt: string | null
  resetEligibleUntil: string | null
  owner: { id: string; email: string; name: string | null; surname: string | null }
  snapshot: {
    balance: number | null
    equity: number | null
    rithmicStatus: string | null

    dataAsOf: string | null
    balanceDataAsOf: string | null

    anyDataAsOf: string | null
  } | null
}

interface SftpEntry {
  name: string
  size: number
  modifyTime: number
}

const FOLDER_KEYS = [
  'IN_FLIGHT',
  'COPERATIONS',
  'ARCHIVE',
  'ERRORS',
  'UNPROCESSED',
  'REPORT_ACCOUNTS',
  'REPORT_USERS',
  'REPORT_ACCOUNT_CODE_RISK',
  'REPORT_PRODUCT_CODE_RISK',
  'FILLS',
  'PERFORMANCE_REPORTS',
] as const

type FolderKey = (typeof FOLDER_KEYS)[number]

function fmtMoney(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
}

function fmtDateTime(iso: string | number | null | undefined): string {
  if (!iso) return '—'
  const d = typeof iso === 'number' ? new Date(iso) : new Date(iso)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
}

function fmtAge(iso: string | number | null | undefined): string {
  if (!iso) return '—'
  const d = typeof iso === 'number' ? new Date(iso) : new Date(iso)
  if (isNaN(d.getTime())) return '—'
  const ms = Date.now() - d.getTime()
  if (ms < 0) return 'future'
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const days = Math.floor(h / 24)
  return `${days}d ago`
}

interface TradeseaAdminPanelProps {

  embedded?: boolean
}

export default function TradeseaAdminPanel({ embedded }: TradeseaAdminPanelProps = {}) {
  const router = useRouter()
  const sp = useSearchParams()
  const [innerTab, setInnerTab] = useState<TabKey>(() => (sp?.get('tradesea_tab') as TabKey) || 'fleet')
  const [innerSelectedId, setInnerSelectedId] = useState<string>(() => sp?.get('tradesea_id') || '')

  const tab = embedded ? innerTab : ((sp?.get('tab') as TabKey) || 'fleet')
  const selectedId = embedded ? innerSelectedId : (sp?.get('id') || '')

  const [adminChecked, setAdminChecked] = useState(embedded ? true : false)
  const [isAdmin, setIsAdmin] = useState(embedded ? true : false)

  useEffect(() => {
    if (embedded) return
    fetch('/api/auth/me')
      .then((r) => r.json())
      .then((d) => {
        if (d?.user?.isAdmin) setIsAdmin(true)
        else router.push('/dashboard')
        setAdminChecked(true)
      })
      .catch(() => router.push('/dashboard'))
  }, [router, embedded])

  const switchTab = useCallback(
    (k: TabKey, opts?: { id?: string }) => {
      if (embedded) {
        setInnerTab(k)
        if (opts?.id !== undefined) setInnerSelectedId(opts.id)
        return
      }
      const next = new URLSearchParams(sp?.toString() || '')
      next.set('tab', k)
      if (opts?.id !== undefined) {
        if (opts.id) next.set('id', opts.id)
        else next.delete('id')
      }
      router.push(`/admin/tradesea?${next.toString()}`)
    },
    [router, sp, embedded],
  )

  if (!adminChecked) {
    return <div className="p-8 text-zinc-500">Checking admin…</div>
  }
  if (!isAdmin) return null

  const innerNav = (
    <nav className="flex gap-1 flex-wrap">
      {TABS.map((t) => (
        <button
          key={t.key}
          onClick={() => switchTab(t.key)}
          className={
            'px-3 py-1.5 text-sm rounded-md transition-colors ' +
            (t.key === tab
              ? 'bg-red-600 text-white font-medium'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900')
          }
        >
          {t.label}
        </button>
      ))}
    </nav>
  )

  const body = (
    <>
      {tab === 'fleet' && <FleetTab onSelect={(id) => switchTab('detail', { id })} />}
      {tab === 'detail' && (
        <DetailTab
          accountId={selectedId}
          onBack={() => switchTab('fleet', { id: '' })}
        />
      )}
      {tab === 'ops' && <LiveOpsTab />}
      {tab === 'conformance' && <ConformanceTab />}
    </>
  )

  if (embedded) {

    return (
      <div className="space-y-4">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">Tradesea (Rithmic)</h2>
            <p className="text-xs text-zinc-500 mt-1">
              Mirror of the Volumetrica admin tools, for Rithmic-backed accounts. Operating on the <code className="text-zinc-300">RithmicTest/</code> SFTP prefix.
            </p>
          </div>
          {innerNav}
        </div>
        {body}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black text-zinc-200">
      <header className="border-b border-zinc-800 bg-zinc-950 px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs uppercase tracking-wider text-zinc-500">Admin · Tradesea</div>
            <h1 className="text-xl font-semibold text-white">Rithmic control panel</h1>
            <p className="mt-1 text-xs text-zinc-500">
              Connected to Rithmic Paper Trading SFTP. All ops go into the <code className="text-zinc-300">RithmicTest/</code> prefix.
            </p>
          </div>
          {innerNav}
        </div>
      </header>
      <main className="p-6">{body}</main>
    </div>
  )
}

function FleetTab({ onSelect }: { onSelect: (id: string) => void }) {
  const [accounts, setAccounts] = useState<FleetAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [filters, setFilters] = useState({ status: '', accountType: '', billingStyle: '', email: '' })

  const load = useCallback(async () => {
    setLoading(true)
    const params = new URLSearchParams()
    if (filters.status) params.set('status', filters.status)
    if (filters.accountType) params.set('accountType', filters.accountType)
    if (filters.billingStyle) params.set('billingStyle', filters.billingStyle)
    if (filters.email) params.set('email', filters.email)
    const r = await fetch(`/api/admin/tradesea/accounts?${params}`)
    const j = await r.json()
    setAccounts(j.ok ? j.accounts : [])
    setLoading(false)
  }, [filters])

  useEffect(() => { load() }, [load])

  return (
    <div className="space-y-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <input
            placeholder="Owner email"
            value={filters.email}
            onChange={(e) => setFilters({ ...filters, email: e.target.value })}
            className="bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
          />
          <select
            value={filters.status}
            onChange={(e) => setFilters({ ...filters, status: e.target.value })}
            className="bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
          >
            <option value="">Any status</option>
            <option value="active">active</option>
            <option value="passed">passed</option>
            <option value="awaiting_activation">awaiting_activation</option>
            <option value="failed">failed</option>
            <option value="disabled">disabled</option>
          </select>
          <select
            value={filters.accountType}
            onChange={(e) => setFilters({ ...filters, accountType: e.target.value })}
            className="bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
          >
            <option value="">Any type</option>
            <option value="evaluation">evaluation</option>
            <option value="funded">funded</option>
          </select>
          <select
            value={filters.billingStyle}
            onChange={(e) => setFilters({ ...filters, billingStyle: e.target.value })}
            className="bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
          >
            <option value="">Any billing</option>
            <option value="standard">standard</option>
            <option value="activation">activation</option>
            <option value="instant">instant</option>
          </select>
          <button
            onClick={load}
            className="bg-zinc-800 hover:bg-zinc-700 text-white text-sm rounded-md px-3 py-2"
          >
            Refresh
          </button>
        </div>
        <div className="mt-3 flex justify-end">
          <a
            href={(() => {
              const params = new URLSearchParams()
              if (filters.status) params.set('status', filters.status)
              if (filters.accountType) params.set('accountType', filters.accountType)
              if (filters.billingStyle) params.set('billingStyle', filters.billingStyle)
              if (filters.email) params.set('email', filters.email)
              const qs = params.toString()
              return `/api/admin/tradesea/accounts/csv${qs ? `?${qs}` : ''}`
            })()}
            className="text-xs text-zinc-400 hover:text-white underline underline-offset-2"
          >
            Download CSV (current filters)
          </a>
        </div>
      </div>

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-zinc-950 text-zinc-500 text-xs uppercase tracking-wider">
            <tr>
              <th className="px-4 py-2 text-left">Account ID</th>
              <th className="px-4 py-2 text-left">Trader</th>
              <th className="px-4 py-2 text-left">Type</th>
              <th className="px-4 py-2 text-right">Size</th>
              <th className="px-4 py-2 text-left">Billing</th>
              <th className="px-4 py-2 text-left">Status</th>
              <th className="px-4 py-2 text-right">Balance</th>
              <th className="px-4 py-2 text-left">Created</th>
              <th className="px-4 py-2 text-left">Data as of</th>
              <th className="px-4 py-2"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {loading ? (
              <tr><td colSpan={10} className="px-4 py-8 text-center text-zinc-500">Loading…</td></tr>
            ) : accounts.length === 0 ? (
              <tr><td colSpan={10} className="px-4 py-8 text-center text-zinc-500">No accounts match these filters.</td></tr>
            ) : accounts.map((a) => (
              <tr key={a.id} className="hover:bg-zinc-950/50">
                <td className="px-4 py-2 font-mono text-xs">{a.externalAccountId}</td>
                <td className="px-4 py-2">
                  <div className="text-zinc-200">{a.owner.name || a.owner.email}</div>
                  <div className="text-zinc-500 text-xs">{a.owner.email}</div>
                </td>
                <td className="px-4 py-2">{a.accountType}</td>
                <td className="px-4 py-2 text-right">${(a.accountSize / 1000).toFixed(0)}K</td>
                <td className="px-4 py-2 text-zinc-400">{a.billingStyle || '—'}</td>
                <td className="px-4 py-2">
                  <StatusPill status={a.status} />
                </td>
                {

 }
                <td className="px-4 py-2 text-right">
                  {a.snapshot?.balance != null
                    ? fmtMoney(a.snapshot.balance)
                    : (
                      <span className="text-zinc-500">
                        {fmtMoney(a.accountSize)}
                        <span className="text-zinc-600 text-[10px] uppercase tracking-wider ml-1">start</span>
                      </span>
                    )}
                </td>
                <td className="px-4 py-2 text-zinc-400 text-xs">{fmtAge(a.createdAt)}</td>
                {

 }
                <td
                  className="px-4 py-2 text-zinc-500 text-xs"
                  title={
                    a.snapshot?.anyDataAsOf
                      ? `Balance as of: ${a.snapshot.dataAsOf ? fmtAge(a.snapshot.dataAsOf) : 'never observed'} · any dump as of: ${fmtAge(a.snapshot.anyDataAsOf)}`
                      : 'No dump rows for this account yet'
                  }
                >{a.snapshot?.dataAsOf ? fmtAge(a.snapshot.dataAsOf) : '—'}</td>
                <td className="px-4 py-2 text-right">
                  <button
                    onClick={() => onSelect(a.id)}
                    className="text-red-400 hover:text-red-300 text-sm"
                  >
                    Open →
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function StatusPill({ status }: { status: string }) {
  const color =
    status === 'active' ? 'bg-emerald-900/60 text-emerald-300 border-emerald-800' :
    status === 'passed' ? 'bg-blue-900/60 text-blue-300 border-blue-800' :
    status === 'awaiting_activation' ? 'bg-amber-900/60 text-amber-300 border-amber-800' :
    status === 'failed' ? 'bg-red-900/60 text-red-300 border-red-800' :
    status === 'disabled' ? 'bg-zinc-800 text-zinc-400 border-zinc-700' :
    'bg-zinc-900 text-zinc-400 border-zinc-800'
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-xs border ${color}`}>{status}</span>
  )
}

function LiveOpsTab() {
  const [folders, setFolders] = useState<Record<FolderKey, SftpEntry[]>>({} as any)
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [lastSyncResult, setLastSyncResult] = useState<any>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    const next = {} as Record<FolderKey, SftpEntry[]>
    await Promise.all(
      FOLDER_KEYS.map(async (k) => {
        try {
          const r = await fetch(`/api/admin/tradesea/sftp/list?folder=${k}`)
          const j = await r.json()
          next[k] = j.ok ? j.entries : []
        } catch {
          next[k] = []
        }
      }),
    )
    setFolders(next)
    setLoading(false)
  }, [])

  useEffect(() => {
    refresh()
    const i = setInterval(refresh, 10000)
    return () => clearInterval(i)
  }, [refresh])

  const syncNow = async () => {
    setSyncing(true)
    const r = await fetch('/api/admin/tradesea/sync-now', { method: 'POST' })
    const j = await r.json()
    setLastSyncResult(j)
    setSyncing(false)
  }

  return (
    <div className="space-y-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex items-center justify-between">
        <div>
          <div className="text-sm font-medium text-white">Sync controls</div>
          <div className="text-xs text-zinc-500 mt-1">Rithmic-sync cron runs every 15 min. Use this to force an immediate run.</div>
        </div>
        <div className="flex gap-2">
          <button
            disabled={syncing}
            onClick={syncNow}
            className="bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-sm rounded-md px-3 py-2"
          >
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
          <button
            disabled={loading}
            onClick={refresh}
            className="bg-zinc-800 hover:bg-zinc-700 text-white text-sm rounded-md px-3 py-2"
          >
            Refresh folders
          </button>
        </div>
      </div>

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex items-center justify-between">
        <div>
          <div className="text-sm font-medium text-white">Batch queue export</div>
          <div className="text-xs text-zinc-500 mt-1">All Rithmic ops ever submitted (grant, modify, status flip, refund). Up to 1,000 rows newest-first.</div>
        </div>
        <div className="flex gap-2">
          <a
            href="/api/admin/tradesea/batches/csv"
            className="bg-zinc-800 hover:bg-zinc-700 text-white text-sm rounded-md px-3 py-2"
          >
            All batches CSV
          </a>
          <a
            href="/api/admin/tradesea/batches/csv?status=failed,pending"
            className="bg-zinc-800 hover:bg-zinc-700 text-white text-sm rounded-md px-3 py-2"
          >
            Stuck only (pending+failed)
          </a>
        </div>
      </div>

      {lastSyncResult && (
        <div className="bg-zinc-950 border border-zinc-800 rounded-md p-3 text-xs">
          <span className="text-zinc-500">Last sync:</span>{' '}
          <span className="text-zinc-300">{JSON.stringify(lastSyncResult)}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {FOLDER_KEYS.map((k) => {
          const entries = folders[k] || []
          const alarm = k === 'UNPROCESSED' && entries.length > 0
          return (
            <div
              key={k}
              className={
                'bg-zinc-900 border rounded-xl p-4 ' +
                (alarm ? 'border-red-700' : 'border-zinc-800')
              }
            >
              <div className="flex items-center justify-between">
                <div className="text-xs uppercase tracking-wider text-zinc-500">{k.toLowerCase()}</div>
                <div className={'text-sm font-mono ' + (alarm ? 'text-red-400 font-semibold' : 'text-zinc-300')}>
                  {entries.length}
                </div>
              </div>
              {entries.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs text-zinc-400 font-mono max-h-32 overflow-y-auto">
                  {entries.slice(0, 5).map((e) => (
                    <li key={e.name} className="flex justify-between gap-2">
                      <span className="truncate">{e.name}</span>
                      <span className="text-zinc-600">{e.size || 0}b</span>
                    </li>
                  ))}
                  {entries.length > 5 && <li className="text-zinc-600">+{entries.length - 5} more…</li>}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function DetailTab({ accountId, onBack }: { accountId: string; onBack: () => void }) {
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="text-zinc-400 hover:text-white text-sm">← Back to Fleet</button>
      {!accountId ? (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-8 text-center text-zinc-500">
          Pick an account from the Fleet tab.
        </div>
      ) : (
        <DetailContent accountId={accountId} />
      )}
    </div>
  )
}

interface DetailPayload {
  account: {
    id: string
    externalAccountId: string | null
    externalUserId: string | null
    accountType: string
    accountSize: number
    billingStyle: string | null
    status: string
    provider: string
    createdAt: string
    failedAt: string | null
    resetEligibleUntil: string | null
    tradingDaysOverride: number | null
    winningDaysOverride: number | null
  }
  owner: { id: string; email: string; name: string | null; surname: string | null; rithmicUserId: string | null } | null
  snapshot: {
    externalAccountId: string

    dumpObservedAt: string

    balanceObservedAt: string | null
    rithmicStatus: string | null
    balance: number | null
    equity: number | null
    peakBalance: number | null
    dailyPnl: number | null
    openPositionCount: number | null
    lossLimit: number | null
    minAccountBalance: number | null
    maxMinAccountBalance: number | null
  } | null
  tradeDays: { tradeDate: string; fillCount: number; netPnl: number; isWinningDay: boolean }[]
  fills: {
    fillId: string | null
    fillTime: string
    symbol: string | null
    side: string | null
    quantity: number | null
    price: number | null
    grossPnl: number | null
    netPnl: number | null
    commission: number | null
    isClosing: boolean | null
  }[]
  auditLog: {
    id: string
    opType: string
    status: string
    attempts: number
    submittedFilename: string | null
    createdAt: string
    submittedAt: string | null
    completedAt: string | null
    failedAt: string | null
    lastError: string | null
  }[]
}

function DetailContent({ accountId }: { accountId: string }) {
  const [data, setData] = useState<DetailPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionToast, setActionToast] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await fetch(`/api/admin/tradesea/accounts/${accountId}`)
      const j = await r.json()
      if (!j.ok) throw new Error(j.error || 'Failed to load')
      setData(j)
    } catch (e: any) {
      setError(e?.message || 'Failed')
    } finally {
      setLoading(false)
    }
  }, [accountId])

  useEffect(() => { load() }, [load])

  const doAction = async (path: string, body?: any) => {
    setActionToast(null)
    try {
      const r = await fetch(`/api/admin/tradesea/accounts/${accountId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const j = await r.json()
      setActionToast(j.ok ? `${path}: ok (batch ${j.batchId || '—'})` : `${path}: ${j.error || 'failed'}`)
      load()
    } catch (e: any) {
      setActionToast(`${path}: ${e?.message || 'error'}`)
    }
  }

  if (loading) return <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-8 text-zinc-500">Loading…</div>
  if (error) return <div className="bg-zinc-900 border border-red-800 rounded-xl p-4 text-red-300">Error: {error}</div>
  if (!data) return null

  const { account, owner, snapshot, tradeDays, fills, auditLog } = data

  const snapshotLossLimit = snapshot?.lossLimit
  const effectiveLossLimit =
    typeof snapshotLossLimit === 'number'
    && Number.isFinite(snapshotLossLimit)
    && snapshotLossLimit > 0
      ? snapshotLossLimit
      : null
  const trailingFloor = snapshot?.peakBalance != null && effectiveLossLimit != null
    ? snapshot.peakBalance - effectiveLossLimit
    : null
  const trailingBuffer = trailingFloor != null && snapshot?.equity != null
    ? snapshot.equity - trailingFloor
    : null

  return (
    <div className="space-y-4">
      {actionToast && (
        <div className="bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 text-xs text-zinc-300">
          {actionToast}
        </div>
      )}

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <div className="flex items-center gap-3">
              <code className="text-zinc-200 font-mono text-sm">{account.externalAccountId}</code>
              <StatusPill status={account.status} />
              {snapshot?.rithmicStatus && (
                <span className="text-xs text-zinc-500">
                  Rithmic: <span className="text-zinc-300">{snapshot.rithmicStatus}</span>
                </span>
              )}
            </div>
            <div className="text-sm text-zinc-400 mt-1">
              {account.accountType} · ${(account.accountSize / 1000).toFixed(0)}K · {account.billingStyle || 'standard'}
            </div>
            {owner && (
              <div className="text-xs text-zinc-500 mt-1">
                {owner.name} {owner.surname} · <a href={`mailto:${owner.email}`} className="text-red-400 hover:text-red-300">{owner.email}</a>
                {owner.rithmicUserId && <> · login: <code className="text-zinc-400">{owner.rithmicUserId}</code></>}
              </div>
            )}
          </div>
          <div className="text-right">
            <div className="text-2xl font-mono text-white">{fmtMoney(snapshot?.balance ?? account.accountSize)}</div>
            {
 }
            <div
              className="text-xs text-zinc-500"
              title={snapshot?.dumpObservedAt ? `Latest dump of any kind: ${fmtAge(snapshot.dumpObservedAt)}` : undefined}
            >{snapshot?.balanceObservedAt
                ? `as of ${fmtAge(snapshot.balanceObservedAt)}`
                : snapshot
                  ? 'balance never observed'
                  : 'no snapshot yet'}</div>
            <button
              onClick={load}
              className="mt-1 text-xs text-zinc-400 hover:text-white"
            >Refresh</button>
          </div>
        </div>
      </div>

      { }
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Balance" value={fmtMoney(snapshot?.balance)} />
        <Stat label="Equity" value={fmtMoney(snapshot?.equity)} />
        <Stat label="Peak balance" value={fmtMoney(snapshot?.peakBalance)} />
        <Stat label="Daily P&L" value={fmtMoney(snapshot?.dailyPnl)} />
        <Stat label="Loss limit (RMS)" value={fmtMoney(snapshot?.lossLimit)} />
        <Stat label="Trailing floor" value={fmtMoney(trailingFloor)} />
        <Stat label="Trailing buffer" value={fmtMoney(trailingBuffer)} />
        <Stat label="Open positions" value={snapshot?.openPositionCount?.toString() ?? '—'} />
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-4 py-2 bg-zinc-950 text-xs uppercase tracking-wider text-zinc-500 flex items-center justify-between">
          <span>Recent fills ({fills.length})</span>
          <a
            href={`/api/admin/tradesea/accounts/${accountId}/fills/csv`}
            className="text-zinc-400 hover:text-white underline underline-offset-2 normal-case tracking-normal"
          >
            Download all fills CSV
          </a>
        </div>
        <table className="w-full text-sm">
          <thead className="bg-zinc-950/50 text-zinc-500 text-xs">
            <tr>
              <th className="px-4 py-2 text-left">Time</th>
              <th className="px-4 py-2 text-left">Symbol</th>
              <th className="px-4 py-2 text-left">Side</th>
              <th className="px-4 py-2 text-right">Qty</th>
              <th className="px-4 py-2 text-right">Price</th>
              <th className="px-4 py-2 text-right">Net P&L</th>
              <th className="px-4 py-2 text-right">Commission</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {fills.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-zinc-500 text-sm">No fills yet for this account.</td></tr>
            ) : fills.map((f) => (
              <tr key={f.fillId || `${f.fillTime}-${f.symbol}-${f.price}`}>
                <td className="px-4 py-2 text-xs text-zinc-400">{fmtDateTime(f.fillTime)}</td>
                <td className="px-4 py-2 font-mono text-xs">{f.symbol || '—'}</td>
                <td className="px-4 py-2 text-xs">{f.side || '—'}</td>
                <td className="px-4 py-2 text-right font-mono text-xs">{f.quantity ?? '—'}</td>
                <td className="px-4 py-2 text-right font-mono text-xs">{f.price ?? '—'}</td>
                <td className={'px-4 py-2 text-right font-mono text-xs ' + ((f.netPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                  {f.netPnl != null ? fmtMoney(f.netPnl) : '—'}
                </td>
                <td className="px-4 py-2 text-right font-mono text-xs text-zinc-500">{f.commission ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="text-xs uppercase tracking-wider text-zinc-500 mb-3 flex items-center justify-between">
          <span>Trade days ({tradeDays.length} · winning days: {tradeDays.filter((d) => d.isWinningDay).length})</span>
          <a
            href={`/api/admin/tradesea/accounts/${accountId}/trade-days/csv`}
            className="text-zinc-400 hover:text-white underline underline-offset-2 normal-case tracking-normal"
          >
            Download CSV
          </a>
        </div>
        {tradeDays.length === 0 ? (
          <div className="text-sm text-zinc-500">No trade days yet.</div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            {tradeDays.map((d) => (
              <div
                key={d.tradeDate}
                className={
                  'rounded-md border px-3 py-2 text-xs ' +
                  (d.isWinningDay
                    ? 'border-emerald-800 bg-emerald-950/40'
                    : 'border-zinc-800 bg-zinc-950/40')
                }
              >
                <div className="text-zinc-400">{d.tradeDate}</div>
                <div className={'font-mono ' + (d.netPnl >= 0 ? 'text-emerald-300' : 'text-red-300')}>
                  {fmtMoney(d.netPnl)}
                </div>
                <div className="text-zinc-600">{d.fillCount} fills</div>
              </div>
            ))}
          </div>
        )}
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="text-xs uppercase tracking-wider text-zinc-500 mb-3">Actions</div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <ActionButton label="Force pass eval" onClick={() => confirm('Force this eval to pass and auto-create the funded account?') && doAction('force-pass')} variant="primary" />
          <ActionButton label="Force fail" onClick={() => confirm('Force this account to failed (ships Done For Day to Rithmic + opens 72h reset)?') && doAction('force-fail')} variant="danger" />
          <ActionButton label="Full eval reset" onClick={() => confirm('Reset peak + trailing-DD + cash to starting balance?') && doAction('full-reset')} />
          <ActionButton label="Reset password" onClick={() => confirm('Issue a new Rithmic password and email the trader?') && doAction('reset-password')} />
          <ActionButton label="Disable user login" onClick={() => doAction('set-user-status', { status: 'Disabled' })} />
          <ActionButton label="Enable user login" onClick={() => doAction('set-user-status', { status: 'Enabled' })} />
        </div>
        <div className="mt-3 rounded-md border border-amber-900/70 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          FCM liquidate-only is controlled exclusively by the signed user
          case-freeze workflow. Start or release that hold from the Fraud
          Console; direct account toggles are intentionally unavailable.
        </div>
        <details className="mt-3 text-xs">
          <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">Advanced (RMS · cash · entitlements)</summary>
          <AdvancedActions accountId={accountId} onAfter={load} />
        </details>
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-4 py-2 bg-zinc-950 text-xs uppercase tracking-wider text-zinc-500 flex items-center justify-between">
          <span>Audit log ({auditLog.length})</span>
          <a
            href={`/api/admin/tradesea/accounts/${accountId}/audit/csv`}
            className="text-zinc-400 hover:text-white underline underline-offset-2 normal-case tracking-normal"
          >
            Download CSV
          </a>
        </div>
        <table className="w-full text-sm">
          <thead className="bg-zinc-950/50 text-zinc-500 text-xs">
            <tr>
              <th className="px-4 py-2 text-left">Op</th>
              <th className="px-4 py-2 text-left">Status</th>
              <th className="px-4 py-2 text-left">Created</th>
              <th className="px-4 py-2 text-left">Submitted</th>
              <th className="px-4 py-2 text-left">Completed</th>
              <th className="px-4 py-2 text-left">File / Error</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {auditLog.length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-zinc-500 text-sm">No audit entries yet.</td></tr>
            ) : auditLog.map((b) => (
              <tr key={b.id}>
                <td className="px-4 py-2 font-mono text-xs">{b.opType}</td>
                <td className="px-4 py-2 text-xs">{b.status}</td>
                <td className="px-4 py-2 text-xs text-zinc-400">{fmtDateTime(b.createdAt)}</td>
                <td className="px-4 py-2 text-xs text-zinc-400">{fmtDateTime(b.submittedAt)}</td>
                <td className="px-4 py-2 text-xs text-zinc-400">{fmtDateTime(b.completedAt)}</td>
                <td className="px-4 py-2 text-xs text-zinc-500 font-mono max-w-md truncate">
                  {b.lastError || b.submittedFilename || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-md px-3 py-2">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="text-sm font-mono text-zinc-200 mt-1">{value}</div>
    </div>
  )
}

function ActionButton({ label, onClick, variant }: { label: string; onClick: () => void; variant?: 'primary' | 'danger' }) {
  const cls =
    variant === 'primary'
      ? 'bg-red-600 hover:bg-red-500 text-white'
      : variant === 'danger'
      ? 'bg-red-900/40 hover:bg-red-900 text-red-300 border border-red-800'
      : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
  return (
    <button onClick={onClick} className={'text-sm rounded-md px-3 py-2 ' + cls}>{label}</button>
  )
}

function AdvancedActions({ accountId, onAfter }: { accountId: string; onAfter: () => void }) {
  const [cashOp, setCashOp] = useState<'credit' | 'debit' | 'set'>('credit')
  const [cashAmount, setCashAmount] = useState('')
  const [rmsLossLimit, setRmsLossLimit] = useState('')
  const [entExchange, setEntExchange] = useState('CME')
  const [entStatus, setEntStatus] = useState<'Enabled' | 'Disabled'>('Enabled')

  const post = async (path: string, body: any) => {
    await fetch(`/api/admin/tradesea/accounts/${accountId}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    onAfter()
  }

  return (
    <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
      { }
      <div className="bg-zinc-950 border border-zinc-800 rounded-md p-3">
        <div className="text-xs text-zinc-500 uppercase mb-2">Adjust cash</div>
        <div className="space-y-2">
          <select value={cashOp} onChange={(e) => setCashOp(e.target.value as any)} className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-white">
            <option value="credit">credit</option>
            <option value="debit">debit</option>
            <option value="set">set</option>
          </select>
          <input value={cashAmount} onChange={(e) => setCashAmount(e.target.value)} type="number" placeholder="amount" className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-white" />
          <button onClick={() => cashAmount && post('equity-run', { operation: cashOp, amount: Number(cashAmount) })} className="w-full bg-zinc-800 hover:bg-zinc-700 rounded text-xs py-1">Apply</button>
        </div>
      </div>

      { }
      <div className="bg-zinc-950 border border-zinc-800 rounded-md p-3">
        <div className="text-xs text-zinc-500 uppercase mb-2">Set RMS loss limit</div>
        <div className="space-y-2">
          <input value={rmsLossLimit} onChange={(e) => setRmsLossLimit(e.target.value)} type="number" placeholder="loss limit ($)" className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-white" />
          <button onClick={() => rmsLossLimit && post('set-rms-account', { lossLimit: Number(rmsLossLimit), useAccountLossLimit: 'Enabled' })} className="w-full bg-zinc-800 hover:bg-zinc-700 rounded text-xs py-1">Apply</button>
        </div>
      </div>

      { }
      <div className="bg-zinc-950 border border-zinc-800 rounded-md p-3">
        <div className="text-xs text-zinc-500 uppercase mb-2">Exchange entitlement</div>
        <div className="space-y-2">
          <input value={entExchange} onChange={(e) => setEntExchange(e.target.value)} placeholder="CME / COMEX / NYMEX / EUREX..." className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-white" />
          <select value={entStatus} onChange={(e) => setEntStatus(e.target.value as any)} className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-white">
            <option value="Enabled">Enabled</option>
            <option value="Disabled">Disabled</option>
          </select>
          <button onClick={() => entExchange && post('set-entitlement', { exchange: entExchange.toUpperCase(), status: entStatus })} className="w-full bg-zinc-800 hover:bg-zinc-700 rounded text-xs py-1">Apply</button>
        </div>
      </div>
    </div>
  )
}

function ConformanceTab() {
  const [granting, setGranting] = useState(false)
  const [grantForm, setGrantForm] = useState({
    email: '',
    accountType: 'evaluation' as 'evaluation' | 'funded',
    accountSize: 50000,
    billingStyle: 'standard' as 'standard' | 'activation' | 'instant',
  })
  const [grantResult, setGrantResult] = useState<any>(null)

  const [grantPin, setGrantPin] = useState('')

  const [folders, setFolders] = useState<Record<FolderKey, SftpEntry[]>>({} as any)
  const [selectedFile, setSelectedFile] = useState<{ folder: FolderKey; name: string } | null>(null)
  const [filePreview, setFilePreview] = useState<{
    filename: string
    bytes: number
    lines: number
    operations: string[]
    sha256: string
  } | null>(null)

  const refresh = useCallback(async () => {
    const next = {} as Record<FolderKey, SftpEntry[]>
    await Promise.all(
      FOLDER_KEYS.map(async (k) => {
        const r = await fetch(`/api/admin/tradesea/sftp/list?folder=${k}`)
        const j = await r.json()
        next[k] = j.ok ? j.entries : []
      }),
    )
    setFolders(next)
  }, [])

  useEffect(() => {
    refresh()
    const i = setInterval(refresh, 2000)
    return () => clearInterval(i)
  }, [refresh])

  useEffect(() => {
    if (!selectedFile) { setFilePreview(null); return }
    fetch(`/api/admin/tradesea/sftp/preview?folder=${selectedFile.folder}&file=${encodeURIComponent(selectedFile.name)}`)
      .then((r) => r.json())
      .then((j) => setFilePreview(j.ok ? j.evidence : null))
  }, [selectedFile])

  const submitGrant = async () => {
    setGranting(true)
    setGrantResult(null)
    try {
      const r = await fetch('/api/admin/tradesea/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...grantForm, ...(grantPin.trim() ? { grantPin: grantPin.trim() } : {}) }),
      })
      const j = await r.json()
      setGrantResult(j)
    } finally {
      setGranting(false)
    }
  }

  type BulkRow = { email: string; accountType: 'evaluation' | 'funded'; accountSize: number; billingStyle: 'standard' | 'activation' | 'instant' }
  type BulkParse = { rows: BulkRow[]; errors: Array<{ line: number; raw: string; reason: string }> }
  const parseBulkCsv = (text: string): BulkParse => {
    const lines = text.split(/\r?\n/)
    const rows: BulkRow[] = []
    const errors: BulkParse['errors'] = []
    const sizeMap = (s: string): number | null => {
      const cleaned = s.replace(/[$,\s]/g, '').toLowerCase()
      const m = cleaned.match(/^(\d+)(k)?$/)
      if (!m) return null
      const n = parseInt(m[1], 10) * (m[2] ? 1000 : 1)
      return [25_000, 50_000, 100_000, 150_000].includes(n) ? n : null
    }
    lines.forEach((rawLine, i) => {
      const line = rawLine.trim()
      if (!line || line.startsWith('#')) return
      if (i === 0 && /^email\s*,/i.test(line)) return
      const cells = line.split(',').map((c) => c.trim())
      if (cells.length < 3) {
        errors.push({ line: i + 1, raw: rawLine, reason: 'need at least email,accountType,accountSize' })
        return
      }
      const [email, accountType, accountSizeRaw, billingStyleRaw] = cells
      const sz = sizeMap(accountSizeRaw)
      if (!email.includes('@')) {
        errors.push({ line: i + 1, raw: rawLine, reason: 'invalid email' })
        return
      }
      if (accountType !== 'evaluation' && accountType !== 'funded') {
        errors.push({ line: i + 1, raw: rawLine, reason: `accountType must be 'evaluation' or 'funded' (got '${accountType}')` })
        return
      }
      if (sz == null) {
        errors.push({ line: i + 1, raw: rawLine, reason: `accountSize must be 25000/50000/100000/150000 (got '${accountSizeRaw}')` })
        return
      }
      const bs = (billingStyleRaw || 'standard').toLowerCase()
      if (bs !== 'standard' && bs !== 'activation' && bs !== 'instant') {
        errors.push({ line: i + 1, raw: rawLine, reason: `billingStyle must be standard/activation/instant (got '${billingStyleRaw}')` })
        return
      }
      rows.push({ email: email.toLowerCase(), accountType, accountSize: sz, billingStyle: bs as 'standard' | 'activation' | 'instant' })
    })
    return { rows, errors }
  }

  const [bulkText, setBulkText] = useState('')
  const [bulkSubmitting, setBulkSubmitting] = useState(false)
  const [bulkResult, setBulkResult] = useState<any>(null)
  const bulkParsed = parseBulkCsv(bulkText)

  const submitBulkGrant = async () => {
    if (bulkParsed.rows.length === 0) return
    if (!confirm(`Submit ${bulkParsed.rows.length} bulk grants to Rithmic Test?\n\nEach grant ships an independent CSV (per spec) and takes 5–15s. Total run time: ~${Math.ceil(bulkParsed.rows.length * 10)}s.`)) return
    setBulkSubmitting(true)
    setBulkResult(null)
    try {
      const r = await fetch('/api/admin/tradesea/grant-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: bulkParsed.rows, ...(grantPin.trim() ? { grantPin: grantPin.trim() } : {}) }),
      })
      const j = await r.json()
      setBulkResult(j)
    } finally {
      setBulkSubmitting(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="text-sm font-medium text-white">Conformance demo helpers</div>
        <p className="text-xs text-zinc-500 mt-1">
          Tools for the Rithmic Operations live demo. Folder watcher below ticks every 2s so the in_flight → coperations → archive transition is visible in real time.
        </p>
      </div>

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="text-xs uppercase tracking-wider text-zinc-500 mb-2">Submit test grant</div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          <input value={grantForm.email} onChange={(e) => setGrantForm({ ...grantForm, email: e.target.value })} placeholder="test user email" className="bg-zinc-950 border border-zinc-700 rounded px-3 py-2 text-sm text-white" />
          <select value={grantForm.accountType} onChange={(e) => setGrantForm({ ...grantForm, accountType: e.target.value as any })} className="bg-zinc-950 border border-zinc-700 rounded px-3 py-2 text-sm text-white">
            <option value="evaluation">evaluation</option>
            <option value="funded">funded</option>
          </select>
          <select value={grantForm.accountSize} onChange={(e) => setGrantForm({ ...grantForm, accountSize: Number(e.target.value) })} className="bg-zinc-950 border border-zinc-700 rounded px-3 py-2 text-sm text-white">
            <option value={25000}>$25K</option>
            <option value={50000}>$50K</option>
            <option value={100000}>$100K</option>
            <option value={150000}>$150K</option>
          </select>
          <select value={grantForm.billingStyle} onChange={(e) => setGrantForm({ ...grantForm, billingStyle: e.target.value as any })} className="bg-zinc-950 border border-zinc-700 rounded px-3 py-2 text-sm text-white">
            <option value="standard">standard</option>
            <option value="activation">activation</option>
            <option value="instant">instant</option>
          </select>
          <input type="password" autoComplete="new-password" value={grantPin} onChange={(e) => setGrantPin(e.target.value)} placeholder="Grant PIN (if enabled)" className="bg-zinc-950 border border-zinc-700 rounded px-3 py-2 text-sm text-white" />
          <button onClick={submitGrant} disabled={granting || !grantForm.email} className="bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-sm rounded px-3 py-2">
            {granting ? 'Submitting…' : 'Submit grant'}
          </button>
        </div>
        {grantResult && (
          <pre className="mt-3 bg-zinc-950 border border-zinc-800 rounded p-3 text-xs text-zinc-400 overflow-x-auto">
            {JSON.stringify(grantResult, null, 2)}
          </pre>
        )}
      </div>

      { }
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="text-xs uppercase tracking-wider text-zinc-500 mb-2">Bulk grant</div>
        <p className="text-xs text-zinc-500 mb-3">
          Paste rows in the format <code className="text-zinc-300">email,accountType,accountSize[,billingStyle]</code>.
          One line per grant. Header line is optional. Max 25 rows per submit (Vercel 60s ceiling + spec p.27 1000-row file cap).
        </p>
        <textarea
          value={bulkText}
          onChange={(e) => setBulkText(e.target.value)}
          rows={6}
          placeholder={`# example
trader1@example.com,evaluation,50000
trader2@example.com,evaluation,50000,activation
trader3@example.com,funded,100000,instant`}
          className="w-full bg-zinc-950 border border-zinc-700 rounded px-3 py-2 text-sm text-zinc-200 font-mono"
        />
        <div className="flex items-center justify-between mt-2 gap-3 flex-wrap">
          <div className="text-xs text-zinc-500">
            {bulkParsed.rows.length} valid row{bulkParsed.rows.length === 1 ? '' : 's'}
            {bulkParsed.errors.length > 0 && (
              <span className="text-amber-400 ml-2">· {bulkParsed.errors.length} parse error{bulkParsed.errors.length === 1 ? '' : 's'}</span>
            )}
            {bulkParsed.rows.length > 25 && (
              <span className="text-rose-400 ml-2">· exceeds 25-row limit, trim before submitting</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <input type="password" autoComplete="new-password" value={grantPin} onChange={(e) => setGrantPin(e.target.value)} placeholder="Grant PIN (if enabled)" className="w-44 bg-zinc-950 border border-zinc-700 rounded px-3 py-2 text-sm text-white" />
            <button
              onClick={submitBulkGrant}
              disabled={bulkSubmitting || bulkParsed.rows.length === 0 || bulkParsed.rows.length > 25}
              className="bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-sm rounded px-3 py-2"
            >
              {bulkSubmitting ? 'Running…' : `Submit ${bulkParsed.rows.length} grants`}
            </button>
          </div>
        </div>
        {bulkParsed.errors.length > 0 && (
          <pre className="mt-3 bg-zinc-950 border border-amber-700/40 rounded p-3 text-xs text-amber-200/80 overflow-x-auto">
            {bulkParsed.errors.map((e) => `line ${e.line}: ${e.reason}\n  ${e.raw}`).join('\n')}
          </pre>
        )}
        {bulkResult && (
          <div className="mt-3">
            <div className="text-xs text-zinc-400 mb-2">
              {bulkResult.success
                ? `${bulkResult.okCount} succeeded · ${bulkResult.failCount} failed (of ${bulkResult.totalRows})`
                : `Error: ${bulkResult.error || 'unknown'}`}
            </div>
            {Array.isArray(bulkResult.results) && (
              <pre className="bg-zinc-950 border border-zinc-800 rounded p-3 text-xs text-zinc-400 overflow-x-auto max-h-64">
                {JSON.stringify(bulkResult.results, null, 2)}
              </pre>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-xs uppercase tracking-wider text-zinc-500 mb-3">Folder watcher (refreshes every 2s)</div>
          <div className="space-y-2">
            {FOLDER_KEYS.slice(0, 5).map((k) => (
              <FolderBlock key={k} k={k} entries={folders[k] || []} onSelect={(name) => setSelectedFile({ folder: k, name })} />
            ))}
          </div>
          <div className="text-xs text-zinc-600 mt-3 italic">
            spec p.27: Rithmic never polls in_flight. The rename to coperations is atomic.
          </div>
        </div>

        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-xs uppercase tracking-wider text-zinc-500 mb-3">Safe file evidence</div>
          {selectedFile ? (
            <>
              <div className="text-xs text-zinc-400 mb-2">
                <code className="text-zinc-200">{selectedFile.folder}/</code>
                <code className="text-zinc-200">{selectedFile.name}</code>
                {filePreview && <span className="text-zinc-500 ml-2">({filePreview.bytes} bytes)</span>}
              </div>
              {filePreview ? (
                <dl className="bg-zinc-950 border border-zinc-800 rounded p-3 text-xs text-zinc-300 space-y-2">
                  <div><dt className="text-zinc-500 inline">Rows: </dt><dd className="inline">{filePreview.lines}</dd></div>
                  <div><dt className="text-zinc-500 inline">Operations: </dt><dd className="inline">{filePreview.operations.join(', ') || 'unknown'}</dd></div>
                  <div><dt className="text-zinc-500 inline">SHA-256: </dt><dd className="inline font-mono">{filePreview.sha256}</dd></div>
                  <div className="text-zinc-500">Raw CSV content is withheld because vendor files can contain login credentials and customer PII.</div>
                </dl>
              ) : (
                <div className="text-sm text-zinc-500">Loading safe evidence…</div>
              )}
            </>
          ) : (
            <div className="text-sm text-zinc-500">Click a file in the watcher to inspect safe evidence.</div>
          )}
        </div>
      </div>
    </div>
  )
}

function FolderBlock({ k, entries, onSelect }: { k: FolderKey; entries: SftpEntry[]; onSelect: (name: string) => void }) {
  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded p-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-400 font-mono">{k.toLowerCase()}/</span>
        <span className="text-zinc-300 font-mono">{entries.length}</span>
      </div>
      {entries.length > 0 && (
        <ul className="mt-1 space-y-0.5 max-h-32 overflow-y-auto">
          {entries.slice(0, 5).map((e) => (
            <li key={e.name}>
              <button onClick={() => onSelect(e.name)} className="text-xs text-zinc-500 hover:text-zinc-200 font-mono truncate w-full text-left">
                {e.name} <span className="text-zinc-700">({e.size}b)</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
