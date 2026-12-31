'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import Link from 'next/link'

const REFRESH_MS = 30_000

type FileLocation = 'coperations' | 'archive' | 'errors' | 'unprocessed' | 'gone' | 'unknown'

interface ReportFileEntry {
  name: string
  size: number
  modifyTime: number
}

interface MyAccountState {
  success: boolean
  notGranted: boolean
  batch: {
    id: string
    status: string
    createdAt: string
    submittedAt: string | null
    submittedFilename: string | null
    completedAt: string | null
    failedAt: string | null
    lastError: string | null
    externalAccountId: string
    accountSize: number | null
    accountType: string | null
    billingStyle: string | null
  } | null
  fileLocation: FileLocation
  archivedAs: string | null
  errFilename: string | null
  rithmicAccount: {
    ibId: string
    accountId: string
    accountName: string
    currency: string
    accountType: string
    customerOrFirm: string
    status: string
    riskAlgorithm: string
    rms: string
  } | null
  riskLimits: {
    ibId: string
    accountId: string
    buyLimit: number | null
    sellLimit: number | null
    lossLimit: number | null
    maxOrderQuantity: number | null
    minAccountBalance: number | null
  } | null
  reportFile: ReportFileEntry | null
  riskReportFile: ReportFileEntry | null
  sftpReady: boolean
  dataStatus: 'available' | 'temporarily_unavailable' | 'not_granted'
  fetchedAt: string
}

export default function MyTradeseaAccount() {
  const [state, setState] = useState<MyAccountState | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [credentialSummary, setCredentialSummary] = useState<{
    rithmicUserId: string | null
    hasPassword: boolean
  } | null>(null)
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [revealingPassword, setRevealingPassword] = useState(false)
  const [credentialError, setCredentialError] = useState<string | null>(null)
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const credentialTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const fetchState = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/tradesea/my-account', { cache: 'no-store' })
      if (r.status === 401 || r.status === 403) {
        const j = await r.json().catch(() => ({}))
        setAuthError(j?.error || 'Not authorized')
        return
      }
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Fetch failed')
      setState(j)
      setError(null)
      setAuthError(null)
    } catch (err: any) {
      setError(err?.message || 'Failed to refresh')
    } finally {
      setLoading(false)
    }
  }, [])

  const fetchCredentialSummary = useCallback(async () => {
    try {
      const r = await fetch('/api/tradesea/credentials', {
        cache: 'no-store',
        credentials: 'same-origin',
      })
      if (!r.ok) throw new Error(`Credential check failed (${r.status})`)
      const j = await r.json()
      setCredentialSummary({
        rithmicUserId: typeof j?.rithmicUserId === 'string' ? j.rithmicUserId : null,
        hasPassword: j?.hasPassword === true,
      })
      setCredentialError(null)
    } catch (err: any) {
      setCredentialSummary({ rithmicUserId: null, hasPassword: false })
      setCredentialError(err?.message || 'Credential check failed')
    }
  }, [])

  const togglePassword = useCallback(async () => {
    if (showPassword) {
      setShowPassword(false)
      setRevealedPassword(null)
      setCredentialError(null)
      if (credentialTimerRef.current) clearTimeout(credentialTimerRef.current)
      credentialTimerRef.current = null
      return
    }
    if (!credentialSummary?.hasPassword || revealingPassword) return

    setRevealingPassword(true)
    setCredentialError(null)
    try {
      const r = await fetch('/api/tradesea/credentials?reveal=1', {
        cache: 'no-store',
        credentials: 'same-origin',
      })
      if (!r.ok) throw new Error(`Password reveal failed (${r.status})`)
      const j = await r.json()
      if (typeof j?.rithmicPassword !== 'string' || !j.rithmicPassword) {
        throw new Error('Password is unavailable')
      }
      setRevealedPassword(j.rithmicPassword)
      setShowPassword(true)
      if (credentialTimerRef.current) clearTimeout(credentialTimerRef.current)
      credentialTimerRef.current = setTimeout(() => {
        setShowPassword(false)
        setRevealedPassword(null)
        credentialTimerRef.current = null
      }, 60_000)
    } catch (err: any) {
      setRevealedPassword(null)
      setShowPassword(false)
      setCredentialError(err?.message || 'Password reveal failed')
    } finally {
      setRevealingPassword(false)
    }
  }, [credentialSummary?.hasPassword, revealingPassword, showPassword])

  useEffect(() => {
    fetchState()
    fetchCredentialSummary()
  }, [fetchCredentialSummary, fetchState])

  useEffect(() => {
    const start = () => {
      if (timerRef.current) return
      timerRef.current = setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          fetchState()
        }
      }, REFRESH_MS)
    }
    const stop = () => { if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null } }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { fetchState(); start() }
      else stop()
    }
    start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      if (credentialTimerRef.current) clearTimeout(credentialTimerRef.current)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [fetchState])

  async function requestRithmicRefresh() {
    setRefreshing(true)
    setRefreshMsg(null)
    try {
      const r = await fetch('/api/tradesea/request-refresh', { method: 'POST' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Refresh failed')
      setRefreshMsg(j?.message || 'Refresh requested.')

      setTimeout(fetchState, 5_000)
    } catch (err: any) {
      setRefreshMsg('Error: ' + (err?.message || 'unknown'))
    } finally {
      setRefreshing(false)
    }
  }

  if (authError) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center p-6">
        <div className="bg-zinc-900 border border-red-900/40 rounded-xl p-6 max-w-md text-center">
          <div className="text-red-400 text-lg font-bold mb-2">Not signed in</div>
          <p className="text-zinc-400 text-sm mb-4">{authError}</p>
          <Link href="/login" className="text-red-400 text-sm hover:text-red-300 underline">Log in</Link>
        </div>
      </div>
    )
  }

  const fetchedAt = state?.fetchedAt ? new Date(state.fetchedAt).toLocaleTimeString() : '—'

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200">
      <div className="max-w-3xl mx-auto px-6 py-8">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl font-semibold text-white">My Tradesea Account</h1>
            <div className="text-xs text-zinc-500 mt-1">
              Live state from Rithmic Test · auto-refresh every {REFRESH_MS / 1000}s · last fetch {fetchedAt}
              {loading && <span className="ml-2 text-amber-400">refreshing…</span>}
              {error && <span className="ml-2 text-red-400">err: {error}</span>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={fetchState}
              disabled={loading}
              className="px-3 py-1.5 text-xs font-medium rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 border border-zinc-700"
            >
              Refresh now
            </button>
            <Link
              href="/dashboard"
              className="px-3 py-1.5 text-xs font-medium rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 border border-zinc-700"
            >
              ← Dashboard
            </Link>
          </div>
        </div>

        {state?.notGranted && (
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center">
            <div className="text-zinc-200 text-base font-medium mb-1">No Tradesea account yet</div>
            <p className="text-zinc-500 text-sm">
              An admin needs to grant you a test account from the admin panel.
              Once granted, this page will show your login, status, and live risk state.
            </p>
          </div>
        )}

        {state && !state.notGranted && state.batch && (
          <>
            <StatusBanner state={state} />

            <Section title="Login credentials">
              <KeyValue label="Username" value={credentialSummary?.rithmicUserId || '—'} mono />
              <KeyValueReveal
                label="Password"
                value={revealedPassword || ''}
                available={credentialSummary?.hasPassword === true}
                revealed={showPassword}
                loading={revealingPassword}
                onToggle={togglePassword}
              />
              {credentialError && (
                <div className="text-[11px] text-red-400 text-right">{credentialError}</div>
              )}
              <KeyValue label="Account ID" value={state.batch.externalAccountId || '—'} mono />
              <p className="text-[11px] text-zinc-500 mt-3">
                Use these in R|Trader Pro on the Rithmic Test gateway.
              </p>
            </Section>

            <Section title="Provisioning">
              <KeyValue label="Status" value={
                <span className={statusPillClass(state.batch.status)}>{state.batch.status}</span>
              } />
              <KeyValue label="Account size" value={state.batch.accountSize ? `$${(state.batch.accountSize / 1000).toFixed(0)}K` : '—'} />
              <KeyValue label="Account type" value={state.batch.accountType || '—'} />
              <KeyValue label="Billing" value={state.batch.billingStyle || '—'} />
              <KeyValue label="Created" value={fmtDateTime(state.batch.createdAt)} />
              <KeyValue label="Submitted" value={fmtDateTime(state.batch.submittedAt)} />
              <KeyValue label="Completed" value={fmtDateTime(state.batch.completedAt)} />
              {state.batch.lastError && (
                <div className="mt-2 p-2 rounded border border-red-900/40 bg-red-500/10 text-[11px] text-red-300">
                  {state.batch.lastError}
                </div>
              )}
            </Section>

            <Section title="SFTP file location">
              <KeyValue label="Submitted file" value={state.batch.submittedFilename || '—'} mono />
              <KeyValue label="Currently in" value={
                <span className={locClass(state.fileLocation)}>{state.fileLocation}</span>
              } />
              {state.archivedAs && (
                <KeyValue label="Archived as" value={state.archivedAs} mono />
              )}
              {state.errFilename && (
                <div className="mt-2 p-2 rounded border border-amber-900/40 bg-amber-500/10 text-[11px] text-amber-300">
                  ⚠ Per-row errors reported: {state.errFilename}
                </div>
              )}
            </Section>

            <Section
              title="Live Rithmic state"
              right={state.reportFile ? (
                <span className="text-[10px] text-zinc-500">
                  dump: {state.reportFile.name} · {fmtAge(state.reportFile.modifyTime)}
                </span>
              ) : null}
            >
              {state.rithmicAccount ? (
                <>
                  <KeyValue label="Status" value={
                    <span className={rithmicStatusClass(state.rithmicAccount.status)}>{state.rithmicAccount.status}</span>
                  } />
                  <KeyValue label="Account name" value={state.rithmicAccount.accountName} />
                  <KeyValue label="Currency" value={state.rithmicAccount.currency} />
                  <KeyValue label="Type" value={state.rithmicAccount.accountType} />
                  <KeyValue label="Customer/Firm" value={state.rithmicAccount.customerOrFirm} />
                  <KeyValue label="Risk algorithm" value={state.rithmicAccount.riskAlgorithm} />
                  <KeyValue label="RMS" value={state.rithmicAccount.rms} />
                  <KeyValue label="IB" value={state.rithmicAccount.ibId} mono />
                </>
              ) : (
                <div className="text-[12px] text-zinc-500 py-2">
                  {state.sftpReady
                    ? state.reportFile
                      ? `Latest dump did not contain account ${state.batch.externalAccountId}. Request a refresh below.`
                      : 'No vendor report is available yet. Request a refresh below.'
                    : 'Vendor data is temporarily unavailable.'}
                </div>
              )}
            </Section>

            <Section
              title="Risk limits"
              right={state.riskReportFile ? (
                <span className="text-[10px] text-zinc-500">
                  dump: {state.riskReportFile.name} · {fmtAge(state.riskReportFile.modifyTime)}
                </span>
              ) : null}
            >
              {state.riskLimits ? (
                <>
                  <KeyValue label="Loss limit ($)" value={fmtMoney(state.riskLimits.lossLimit)} />
                  <KeyValue label="Min account balance ($)" value={fmtMoney(state.riskLimits.minAccountBalance)} />
                  <KeyValue label="Buy limit (contracts)" value={fmtNum(state.riskLimits.buyLimit)} />
                  <KeyValue label="Sell limit (contracts)" value={fmtNum(state.riskLimits.sellLimit)} />
                  <KeyValue label="Max order qty" value={fmtNum(state.riskLimits.maxOrderQuantity)} />
                </>
              ) : (
                <div className="text-[12px] text-zinc-500 py-2">
                  {state.sftpReady
                    ? `No risk-limit row for account ${state.batch.externalAccountId} in the latest dump.`
                    : 'SFTP not ready.'}
                </div>
              )}
            </Section>

            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex items-center justify-between gap-4 mb-6">
              <div>
                <div className="text-sm text-zinc-200 font-medium">Need fresher data?</div>
                <div className="text-[11px] text-zinc-500 mt-0.5">
                  Requests fresh account and risk reports from Rithmic. The
                  vendor normally responds in 1–5 minutes.
                </div>
                {refreshMsg && <div className="text-[11px] text-amber-300 mt-1">{refreshMsg}</div>}
              </div>
              <button
                onClick={requestRithmicRefresh}
                disabled={refreshing}
                className="shrink-0 px-3 py-1.5 text-xs font-semibold rounded bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-50 text-emerald-400 border border-emerald-500/30"
              >
                {refreshing ? 'Requesting…' : 'Refresh from Rithmic'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function StatusBanner({ state }: { state: MyAccountState }) {
  if (!state.batch) return null
  const rithmicStatus = state.rithmicAccount?.status
  let tone = 'zinc'
  let label = 'Provisioning'
  let detail = 'Your account is being created in Rithmic.'

  if (state.batch.status === 'failed') {
    tone = 'red'; label = 'Failed'; detail = state.batch.lastError || 'Grant failed.'
  } else if (rithmicStatus === 'Active') {
    tone = 'emerald'; label = 'Active'; detail = 'You can log in to R|Trader Pro and trade.'
  } else if (rithmicStatus === 'Done For Day') {
    tone = 'amber'; label = 'Done For Day'; detail = 'Account triggered auto-liquidate. No new orders allowed today.'
  } else if (rithmicStatus === 'Inactive' || rithmicStatus === 'Admin Only') {
    tone = 'red'; label = rithmicStatus; detail = 'Account is locked. Contact support.'
  } else if (state.batch.status === 'submitted') {
    tone = 'sky'; label = 'Submitted to Rithmic'; detail = 'Awaiting Rithmic to process the file (1-5 min).'
  } else if (state.batch.status === 'completed') {
    tone = 'emerald'; label = 'Granted'; detail = state.rithmicAccount
      ? 'Account is live.'
      : 'Account row created locally — waiting for the next Rithmic dump to confirm Rithmic-side state.'
  }

  const toneClass = {
    zinc: 'border-zinc-700 bg-zinc-800/40 text-zinc-200',
    sky: 'border-sky-500/30 bg-sky-500/10 text-sky-200',
    emerald: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
    amber: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
    red: 'border-red-500/30 bg-red-500/10 text-red-200',
  }[tone] || 'border-zinc-700 bg-zinc-800/40 text-zinc-200'

  return (
    <div className={`rounded-xl border p-4 mb-5 ${toneClass}`}>
      <div className="text-sm font-semibold">{label}</div>
      <div className="text-[12px] mt-0.5 opacity-90">{detail}</div>
    </div>
  )
}

function Section({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 mb-5">
      <div className="flex items-center justify-between mb-3">
        <div className="text-[11px] uppercase tracking-wider text-zinc-500 font-medium">{title}</div>
        {right}
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  )
}

function KeyValue({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 text-sm py-0.5">
      <div className="text-zinc-500 text-[12px]">{label}</div>
      <div className={`text-zinc-200 text-right ${mono ? 'font-mono text-[12px]' : ''}`}>{value}</div>
    </div>
  )
}

function KeyValueReveal({
  label,
  value,
  available,
  revealed,
  loading,
  onToggle,
}: {
  label: string
  value: string
  available: boolean
  revealed: boolean
  loading: boolean
  onToggle: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-4 text-sm py-0.5">
      <div className="text-zinc-500 text-[12px]">{label}</div>
      <div className="flex items-center gap-2">
        <span className="font-mono text-[12px] text-zinc-200">
          {available ? (revealed && value ? value : '••••••••••••') : '—'}
        </span>
        {available && (
          <button
            onClick={onToggle}
            disabled={loading}
            className="text-[10px] text-zinc-500 hover:text-zinc-300 underline underline-offset-2"
          >
            {loading ? 'loading…' : revealed ? 'hide' : 'show'}
          </button>
        )}
      </div>
    </div>
  )
}

function statusPillClass(status: string): string {
  if (status === 'completed') return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
  if (status === 'failed') return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-red-400 bg-red-500/10 border-red-500/30'
  if (status === 'submitted') return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-sky-400 bg-sky-500/10 border-sky-500/30'
  return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-zinc-400 bg-zinc-500/10 border-zinc-500/30'
}

function rithmicStatusClass(status: string): string {
  if (status === 'Active') return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
  if (status === 'Done For Day') return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-amber-400 bg-amber-500/10 border-amber-500/30'
  if (status === 'Inactive' || status === 'Admin Only') return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-red-400 bg-red-500/10 border-red-500/30'
  return 'px-1.5 py-0.5 rounded text-[10px] font-bold border text-zinc-400 bg-zinc-500/10 border-zinc-500/30'
}

function locClass(loc: FileLocation): string {
  const map: Record<FileLocation, string> = {
    coperations: 'px-1.5 py-0.5 rounded text-[10px] font-bold text-sky-400 bg-sky-500/10',
    archive: 'px-1.5 py-0.5 rounded text-[10px] font-bold text-emerald-400 bg-emerald-500/10',
    errors: 'px-1.5 py-0.5 rounded text-[10px] font-bold text-amber-400 bg-amber-500/10',
    unprocessed: 'px-1.5 py-0.5 rounded text-[10px] font-bold text-red-400 bg-red-500/10',
    gone: 'px-1.5 py-0.5 rounded text-[10px] font-bold text-zinc-500 bg-zinc-500/10',
    unknown: 'px-1.5 py-0.5 rounded text-[10px] font-bold text-zinc-600 bg-zinc-500/10',
  }
  return map[loc]
}

function fmtDateTime(s: string | null): string {
  if (!s) return '—'
  try {
    return new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch { return s }
}

function fmtAge(modifyTime: number): string {
  if (!modifyTime) return '—'
  const ms = Date.now() - modifyTime
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s ago`
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`
  return `${Math.floor(ms / 86_400_000)}d ago`
}

function fmtMoney(n: number | null): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
}

function fmtNum(n: number | null): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  return n.toLocaleString()
}
