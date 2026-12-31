'use client'

import { BRAND } from '@/config/brand'

import { useCallback, useState } from 'react'
import {
  Card, SectionTitle, Badge, Button, TextInput, Field, Table,
  Spinner, EmptyState, ErrorNote, fmtDate, fmtMoney,
} from './SupportUI'
import SupportFailureCard, { type FailureRow } from './SupportFailureCard'

interface SupportUser {
  userId: string
  email: string
  name: string | null
  surname: string | null
  createdAt: string | null
  emailVerified: boolean
  subscriptionStatus: string | null
  discordId: string | null
  volumetricaUserId: string | null
  rithmicUserId: string | null
  kycStatus: string | null
  kycProvider: string | null
  kycSubmittedAt: string | null
  kycApprovedAt: string | null
  kycRejectedReason: string | null
  purchaseBlocked: boolean
  caseFrozen: boolean
}

interface SupportAccount {
  accountId: string
  provider: string
  accountType: string | null
  accountSize: number
  accountStyle: string | null
  billingStyle: string | null
  status: string | null
  provisioningStatus: string
  provisioningError: string | null
  vendorAccountId: string | null
  externalAccountId: string | null
  volHeader: string | null
  createdAt: string | null
}

interface AccountActivity {
  accountId: string
  lastActivityAt: string | null
  activitySource: string | null
  neverTraded: boolean
  idleSinceAt: string
  idleAnchor: 'last_activity' | 'admin_reactivation' | 'account_created'
  idleDays: number
  autoClose: {
    subject: boolean
    exemptReason: string | null
    windowDays: number | null
    closesAfterDays: number | null
    daysRemaining: number | null
    dueNow: boolean
  }
}

interface RuleStanding {
  account: SupportAccount
  assertable: boolean
  flags: string[]
  limitation: string
  ruleCheck: {
    positionsAnalyzed: number
    dataAvailable: boolean
    complete: boolean
    truncated: boolean
    cycleStartIso: string | null
    consistency: {
      inScope: boolean; inForce: boolean; limitPct: number; measurable: boolean
      topDayPct: number; topDayNetProfit: number; topDayDate: string | null
      totalNetProfit: number; breach: boolean
    }
    concentration: {
      top1LimitPct: number; top2LimitPct: number; measurable: boolean
      top1Pct: number; top2Pct: number; grossWinnings: number
      breach: boolean; indeterminate: boolean; waived: boolean
    }
    mae: {
      denyPct: number; drawdownLimit: number; measurable: boolean
      maxMaePctDd: number; positionsOverDenyLine: number
      positionsChecked: number; positionsMissingMae: number
      dataComplete: boolean; breach: boolean
    }
  }
}

interface OverlapInstrument {
  label: string
  brand: string
  peerEmails: string[]
  peerCount: number
  peersTruncated: boolean
  subjectAttempts: number
  subjectApproved: number
  firstSeen: string | null
  lastSeen: string | null
  confidence: 'shared_instrument' | 'possible_collision'
  caveat: string
}

interface OverlapReport {
  instrumentsChecked: number
  instrumentsShared: number
  instruments: OverlapInstrument[]
  kycDuplicatePeers: string[]
  kycDocOnFile: boolean
}

interface DayPair { tradingDays: number; winningDays: number }

type AccountActionKind = 'reactivate' | 'retire-passed-eval'

interface AccountActionSelection {
  kind: AccountActionKind
  accountId: string
}

interface DiagnosticsRow {
  account: SupportAccount
  threshold: number
  cycleStartedAt: string | null
  cycleAnchor: string
  authoritative: DayPair & { source: string; tradeCount: number }

  breakdownAvailable: boolean
  calendar: DayPair | null
  session: DayPair | null
  straddleCount: number | null
  overrides: { tradingDaysOverride: number | null; winningDaysOverride: number | null }
}

interface DrawdownFrame {
  at: string
  riskValue: number
  floor: number
  buffer: number
}

interface DrawdownRow {
  account: SupportAccount
  verdict: string
  floorKind: string
  maxLoss: number | null
  currentFloor: number | null
  currentRiskValue: number | null
  currentBuffer: number | null
  worst: DrawdownFrame | null
  framesChecked: number
  framesSkipped: number
  truncated: boolean
  source: string
  providerTerminalStatus: string | null

  limitation: string
  summary: string
  cycleStartedAt: string | null
}

type Toast = (type: 'success' | 'error', text: string) => void

function kycTone(status: string | null): 'success' | 'warning' | 'error' | 'neutral' {
  const s = String(status ?? '').toLowerCase()
  if (s === 'approved') return 'success'
  if (s === 'rejected') return 'error'
  if (s === 'pending' || s === 'submitted') return 'warning'
  return 'neutral'
}

function verdictTone(verdict: string): 'success' | 'warning' | 'error' | 'neutral' {
  if (verdict === 'breached') return 'error'

  if (verdict === 'no_breach_seen') return 'warning'
  return 'neutral'
}

const VERDICT_LABEL: Record<string, string> = {
  breached: 'BREACHED',
  no_breach_seen: 'no breach seen',
  unverifiable: 'unverifiable',
}

const FLOOR_KIND_LABEL: Record<string, string> = {
  provider_reported: 'provider line',
  eod_trailing: 'end-of-day trailing',
  trailing_intraday: 'trailing (intraday)',
}

function signedUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${value < 0 ? '−' : ''}$${abs}`
}

function relativeAge(iso: string | null): string {
  if (!iso) return 'never'
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return '—'
  const ms = Date.now() - t
  if (ms < 0) return 'just now'
  const mins = Math.floor(ms / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `${hours}h ${mins % 60}m ago`
  return `${Math.floor(hours / 24)}d ago`
}

function provisioningTone(status: string): 'success' | 'warning' | 'error' {
  if (status === 'failed') return 'error'
  if (status === 'pending') return 'warning'
  return 'success'
}

export default function SupportToolsTab({ showToast }: { showToast: Toast }) {
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [user, setUser] = useState<SupportUser | null>(null)
  const [accounts, setAccounts] = useState<SupportAccount[]>([])
  const [activity, setActivity] = useState<AccountActivity[]>([])

  const [standing, setStanding] = useState<RuleStanding | null>(null)
  const [standingBusy, setStandingBusy] = useState('')

  const [overlap, setOverlap] = useState<OverlapReport | null>(null)
  const [overlapLoading, setOverlapLoading] = useState(false)
  const [diagnostics, setDiagnostics] = useState<DiagnosticsRow[] | null>(null)
  const [diagLoading, setDiagLoading] = useState(false)
  const [busy, setBusy] = useState('')

  const [drawdown, setDrawdown] = useState<DrawdownRow[] | null>(null)
  const [ddLoading, setDdLoading] = useState(false)
  const [ddScope, setDdScope] = useState<'lifetime' | 'cycle'>('lifetime')

  const [failures, setFailures] = useState<FailureRow[] | null>(null)
  const [failLoading, setFailLoading] = useState(false)
  const [failIncludeLive, setFailIncludeLive] = useState(false)
  const [failMeta, setFailMeta] = useState<{ liveCount: number; deadCount: number; truncated: boolean } | null>(null)

  const [kycReason, setKycReason] = useState('')
  const [kycTraderNote, setKycTraderNote] = useState('')
  const [kycPin, setKycPin] = useState('')
  const [kycResetting, setKycResetting] = useState(false)
  const [kycFormOpen, setKycFormOpen] = useState(false)

  const [accountAction, setAccountAction] = useState<AccountActionSelection | null>(null)
  const [accountActionReason, setAccountActionReason] = useState('')
  const [accountActionPin, setAccountActionPin] = useState('')
  const [accountActionAttestation, setAccountActionAttestation] = useState('')
  const [accountActionBusy, setAccountActionBusy] = useState(false)

  const [grantEmail, setGrantEmail] = useState('')

  const [grantProvider, setGrantProvider] = useState('volumetrica')
  const [grantType, setGrantType] = useState('evaluation')
  const [grantSize, setGrantSize] = useState('50000')
  const [grantBilling, setGrantBilling] = useState('standard')
  const [grantStyle, setGrantStyle] = useState('track')
  const [grantReason, setGrantReason] = useState('')
  const [grantPin, setGrantPin] = useState('')
  const [granting, setGranting] = useState(false)

  const lookup = useCallback(async () => {
    const q = query.trim()
    if (!q) return
    setLoading(true)
    setError('')
    setDiagnostics(null)

    setDrawdown(null)
    setFailures(null)
    setFailMeta(null)
    setActivity([])
    setStanding(null)
    setOverlap(null)
    setKycFormOpen(false)
    setKycReason('')
    setKycTraderNote('')
    setKycPin('')
    setAccountAction(null)
    setAccountActionReason('')
    setAccountActionPin('')
    setAccountActionAttestation('')
    try {

      const param = q.includes('@') ? `email=${encodeURIComponent(q.toLowerCase())}` : `userId=${encodeURIComponent(q)}`
      const res = await fetch(`/api/support/lookup?${param}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Lookup failed')
      setUser(data.user)
      setAccounts(Array.isArray(data.accounts) ? data.accounts : [])
      setActivity(Array.isArray(data.activity) ? data.activity : [])
    } catch (err: any) {
      setUser(null)
      setAccounts([])
      setActivity([])
      setError(err?.message || 'Lookup failed')
    } finally {
      setLoading(false)
    }
  }, [query])

  const loadDiagnostics = useCallback(async () => {
    if (!user?.email) return
    setDiagLoading(true)
    try {
      const res = await fetch(`/api/support/account-diagnostics?email=${encodeURIComponent(user.email)}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Diagnostics failed')
      setDiagnostics(Array.isArray(data.accounts) ? data.accounts : [])
    } catch (err: any) {
      showToast('error', err?.message || 'Diagnostics failed')
    } finally {
      setDiagLoading(false)
    }
  }, [user, showToast])

  const loadDrawdown = useCallback(async (scope: 'lifetime' | 'cycle') => {
    if (!user?.email) return
    setDdLoading(true)
    setDdScope(scope)
    try {
      const res = await fetch(
        `/api/support/drawdown-check?email=${encodeURIComponent(user.email)}&scope=${scope}`,
        { cache: 'no-store' },
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Drawdown check failed')
      setDrawdown(Array.isArray(data.accounts) ? data.accounts : [])
    } catch (err: any) {
      showToast('error', err?.message || 'Drawdown check failed')
    } finally {
      setDdLoading(false)
    }
  }, [user, showToast])

  const loadStanding = useCallback(async (accountId: string) => {
    setStandingBusy(accountId)
    try {
      const res = await fetch(
        `/api/support/rule-standing?accountId=${encodeURIComponent(accountId)}`,
        { cache: 'no-store' },
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Rule check failed')
      setStanding(data)
    } catch (err: any) {
      showToast('error', err?.message || 'Rule check failed')
    } finally {
      setStandingBusy('')
    }
  }, [showToast])

  const loadOverlap = useCallback(async () => {
    if (!user?.userId) return
    setOverlapLoading(true)
    try {
      const res = await fetch(
        `/api/support/identity-overlap?userId=${encodeURIComponent(user.userId)}`,
        { cache: 'no-store' },
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Overlap lookup failed')
      setOverlap(data)
    } catch (err: any) {
      showToast('error', err?.message || 'Overlap lookup failed')
    } finally {
      setOverlapLoading(false)
    }
  }, [user, showToast])

  const resendVerification = useCallback(async () => {
    if (!user?.userId) return
    if (!confirm(
      `Send a NEW verification code to ${user.email}?\n\n`
      + 'Any code they were sent earlier stops working immediately.',
    )) return
    setBusy('verification')
    try {
      const res = await fetch('/api/support/resend-verification-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.userId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Failed to re-issue the code')
      showToast('success', data?.message || 'New verification code sent.')
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to re-issue the code')
    } finally {
      setBusy('')
    }
  }, [user, showToast])

  const loadFailures = useCallback(async (includeLive: boolean) => {
    if (!user?.email) return
    setFailLoading(true)
    setFailIncludeLive(includeLive)
    try {
      const res = await fetch(
        `/api/support/account-failure?email=${encodeURIComponent(user.email)}${includeLive ? '&includeLive=1' : ''}`,
        { cache: 'no-store' },
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Failure report failed')
      setFailures(Array.isArray(data.accounts) ? data.accounts : [])
      setFailMeta({
        liveCount: Number(data.liveCount ?? 0),
        deadCount: Number(data.deadCount ?? 0),
        truncated: data.truncated === true,
      })
    } catch (err: any) {
      showToast('error', err?.message || 'Failure report failed')
    } finally {
      setFailLoading(false)
    }
  }, [user, showToast])

  const retriggerKyc = useCallback(async () => {
    if (!user?.userId) return
    const reason = kycReason.trim()
    if (!reason) {
      showToast('error', 'A reason is required — it is the only record of why this was reset.')
      return
    }

    const idenfyApproved = String(user.kycStatus ?? '').toLowerCase() === 'approved'
      && String(user.kycProvider ?? '').toLowerCase() === 'idenfy'
    const manualApproved = String(user.kycStatus ?? '').toLowerCase() === 'approved' && !idenfyApproved
    const warning = idenfyApproved
      ? `\n\nThis trader is currently APPROVED. Clearing it will BLOCK their payouts until they re-verify.`
      : manualApproved
        ? `\n\nTheir legacy manual approval will stay in place until they begin the new check, so the invitation cannot strand them behind the eligibility gate.`
      : ''
    if (!confirm(`Send a new KYC invitation to ${user.email}?${warning}`)) return
    setKycResetting(true)
    try {
      const res = await fetch('/api/support/kyc/retrigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: user.userId,
          reason,
          traderNote: kycTraderNote.trim() || undefined,
          grantPin: kycPin.trim() || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Reset failed')
      if (data?.emailSent === false) {
        showToast(
          'error',
          data.message
            || 'KYC was updated, but the invitation email failed. Tell the trader to open Dashboard → KYC directly; do not reset their new attempt again.',
        )
        setKycReason('')
        setKycTraderNote('')
        setKycPin('')
        setKycFormOpen(false)
        await lookup()
        return
      }
      showToast(
        'success',
        [data.message || 'Verification reset', data?.note].filter(Boolean).join(' '),
      )
      setKycReason('')
      setKycTraderNote('')
      setKycPin('')
      setKycFormOpen(false)

      await lookup()
    } catch (err: any) {
      showToast('error', err?.message || 'Reset failed')
    } finally {
      setKycResetting(false)
    }
  }, [user, kycReason, kycTraderNote, kycPin, showToast, lookup])

  const selectAccountAction = useCallback((kind: AccountActionKind, accountId: string) => {
    setAccountAction({ kind, accountId })
    setAccountActionReason('')
    setAccountActionPin('')
    setAccountActionAttestation('')
  }, [])

  const closeAccountAction = useCallback(() => {
    setAccountAction(null)
    setAccountActionReason('')
    setAccountActionPin('')
    setAccountActionAttestation('')
  }, [])

  const runAccountAction = useCallback(async () => {
    if (!accountAction) return
    const reason = accountActionReason.trim()
    const grantPin = accountActionPin.trim()
    if (!reason || !grantPin) {
      showToast('error', 'An internal reason and your personal grant PIN are required.')
      return
    }

    const account = accounts.find(row => row.accountId === accountAction.accountId)
    if (!account) {
      showToast('error', 'That account is no longer in the current lookup. Search again.')
      return
    }

    const isReactivation = accountAction.kind === 'reactivate'
    const externalId = account.externalAccountId || account.accountId
    const expectedAttestation = isReactivation
      ? `I VERIFIED ${externalId} HAS NO OPEN POSITIONS, NO PENDING ORDERS, AND NO DRAWDOWN BREACH`
      : `I VERIFIED ${externalId} HAS NO OPEN POSITIONS OR PENDING ORDERS`
    if (accountActionAttestation.trim() !== expectedAttestation) {
      showToast('error', `Complete the live WealthCharts check and type exactly: ${expectedAttestation}`)
      return
    }
    const verb = isReactivation ? 'reactivate' : 'retire'
    const confirmation = isReactivation
      ? 'This will enable the WealthCharts account only if the server confirms it is flat and at least $50 above its liquidation floor.'
      : 'This disables the old evaluation at WealthCharts. It keeps the local row, trading history, and funded-account link.'
    if (!confirm(`${verb[0].toUpperCase()}${verb.slice(1)} ${account.externalAccountId || account.accountId}?\n\n${confirmation}`)) return

    setAccountActionBusy(true)
    try {
      const endpoint = isReactivation
        ? '/api/support/accounts/reactivate'
        : '/api/support/accounts/retire-passed-eval'
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: account.accountId,
          reason,
          grantPin,
          exposureAttestation: accountActionAttestation.trim(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `${verb} failed`)
      const warnings = [
        ...(Array.isArray(data?.warnings) ? data.warnings : []),
        ...(typeof data?.warning === 'string' ? [data.warning] : []),
      ].filter((value): value is string => typeof value === 'string' && value.length > 0)
      const message = data.message || `Account ${verb}d`
      showToast(
        warnings.length ? 'error' : 'success',
        warnings.length ? `${message} Follow-up: ${warnings.join(' ')}` : message,
      )
      setAccountAction(null)
      setAccountActionReason('')
      setAccountActionPin('')
      setAccountActionAttestation('')
      await lookup()
    } catch (err: any) {
      showToast('error', err?.message || `${verb} failed`)
    } finally {
      setAccountActionBusy(false)
    }
  }, [accountAction, accountActionReason, accountActionPin, accountActionAttestation, accounts, showToast, lookup])

  const resendCredentials = useCallback(async () => {
    if (!user?.userId) return
    setBusy('credentials')
    try {
      const res = await fetch('/api/support/resend-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.userId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Resend failed')

      showToast('success', data.passwordReset
        ? `${data.message} (the old password was dead and has been replaced)`
        : data.message)
    } catch (err: any) {
      showToast('error', err?.message || 'Resend failed')
    } finally {
      setBusy('')
    }
  }, [user, showToast])

  const grantAccount = useCallback(async () => {
    const email = grantEmail.trim().toLowerCase()
    if (!email || !grantReason.trim() || !grantPin.trim()) {
      showToast('error', 'Email, reason and your grant PIN are all required')
      return
    }

    const platformLabel = grantProvider === 'wealthcharts' ? 'WealthCharts' : 'DeepCharts (Volumetrica)'
    if (!confirm(
      `Grant a ${platformLabel} ${grantType} $${Number(grantSize).toLocaleString()} `
      + `(${grantStyle === 'street' ? 'Electric/Diesel' : 'Gas'}, ${grantBilling} billing) account to ${email}?`
      + `\n\nThe platform cannot be changed after the account is created.`,
    )) return
    setGranting(true)
    try {
      const res = await fetch('/api/support/accounts/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          provider: grantProvider,
          accountType: grantType,
          accountSize: Number(grantSize),
          billingStyle: grantBilling,
          accountStyle: grantStyle,
          reason: grantReason.trim(),
          grantPin: grantPin.trim(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Grant failed')
      showToast('success', data.message || 'Account granted')
      setGrantReason('')
      setGrantPin('')
    } catch (err: any) {
      showToast('error', err?.message || 'Grant failed')
    } finally {
      setGranting(false)
    }
  }, [grantEmail, grantProvider, grantType, grantSize, grantBilling, grantStyle, grantReason, grantPin, showToast])

  const resendActivation = useCallback(async (accountId: string) => {
    setBusy(accountId)
    try {
      const res = await fetch('/api/support/resend-activation-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Resend failed')
      showToast('success', data.message)
    } catch (err: any) {
      showToast('error', err?.message || 'Resend failed')
    } finally {
      setBusy('')
    }
  }, [showToast])

  return (
    <div className="space-y-6">
      <Card>
        <SectionTitle>Find a trader</SectionTitle>
        <div className="flex flex-wrap gap-2">
          <TextInput
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') lookup() }}
            placeholder="trader@example.com or user id"
            className="flex-1 min-w-[260px]"
          />
          <Button variant="primary" onClick={lookup} disabled={loading || !query.trim()}>
            {loading ? 'Searching…' : 'Look up'}
          </Button>
        </div>
        <p className="text-[11px] text-zinc-600 mt-2">
          Every search is recorded in the support audit log against your account.
        </p>
      </Card>

      {error && <ErrorNote>{error}</ErrorNote>}

      {user && (
        <>
          <Card>
            <SectionTitle>Trader</SectionTitle>
            <div className="grid gap-x-8 md:grid-cols-2">
              <div>
                <Field label="Name" value={[user.name, user.surname].filter(Boolean).join(' ') || '—'} />
                <Field label="Email" value={user.email} />
                <Field label="User ID" value={<code className="text-zinc-400">{user.userId}</code>} />
                <Field label="Registered" value={fmtDate(user.createdAt)} />
                <Field label="Email verified" value={user.emailVerified ? 'Yes' : 'No'} />
                <Field label="Discord" value={user.discordId || '—'} />
              </div>
              <div>
                <Field label="Platform login" value={user.volumetricaUserId || user.rithmicUserId || '—'} />
                <Field label="Subscription" value={user.subscriptionStatus || '—'} />
                {

 }
                <Field label="KYC status" value={<Badge tone={kycTone(user.kycStatus)}>{user.kycStatus || 'none'}</Badge>} />
                <Field label="KYC submitted" value={fmtDate(user.kycSubmittedAt)} />
                <Field label="KYC approved" value={fmtDate(user.kycApprovedAt)} />
                <Field label="Standing" value={
                  <span className="flex gap-1.5 justify-end flex-wrap">
                    {user.purchaseBlocked && <Badge tone="error">purchase blocked</Badge>}
                    {user.caseFrozen && <Badge tone="warning">case frozen</Badge>}
                    {!user.purchaseBlocked && !user.caseFrozen && <Badge tone="success">clear</Badge>}
                  </span>
                } />
              </div>
            </div>
            {user.kycRejectedReason && (
              <p className="text-xs text-amber-300/90 mt-3">KYC rejection reason: {user.kycRejectedReason}</p>
            )}

            <div className="flex flex-wrap gap-2 mt-5 pt-4 border-t border-zinc-800">
              <Button onClick={resendCredentials} disabled={busy === 'credentials' || !user.volumetricaUserId}>
                {busy === 'credentials' ? 'Sending…' : 'Resend platform credentials'}
              </Button>
              <Button onClick={loadDiagnostics} disabled={diagLoading}>
                {diagLoading ? 'Loading…' : 'Winning-day diagnostics'}
              </Button>
              <Button variant="primary" onClick={() => loadFailures(false)} disabled={failLoading}>
                {failLoading ? 'Building…' : 'Why did it fail?'}
              </Button>
              <Button onClick={() => loadDrawdown('lifetime')} disabled={ddLoading}>
                {ddLoading ? 'Checking…' : 'Drawdown floor check'}
              </Button>
              <Button onClick={() => setKycFormOpen(o => !o)}>
                {kycFormOpen ? 'Cancel KYC invitation' : 'Reset & send new KYC invitation'}
              </Button>
              {

 }
              {!user.emailVerified && (
                <Button onClick={resendVerification} disabled={busy === 'verification'}>
                  {busy === 'verification' ? 'Sending…' : 'Re-issue verification code'}
                </Button>
              )}
              <Button onClick={loadOverlap} disabled={overlapLoading}>
                {overlapLoading ? 'Checking…' : 'Shared card / ID check'}
              </Button>
            </div>
            <p className="text-[11px] text-zinc-600 mt-2">
              Credentials are emailed to the trader. They are never shown here, and support cannot view or set a password.
            </p>

            {kycFormOpen && (
              <div className="mt-4 pt-4 border-t border-zinc-800">
                <div className="text-xs font-semibold text-zinc-300 mb-2">Reset &amp; send new KYC invitation</div>
                {String(user.kycStatus ?? '').toLowerCase() === 'approved'
                  && String(user.kycProvider ?? '').toLowerCase() === 'idenfy' ? (
                  <p className="text-[11px] text-amber-300/90 mb-3">
                    This trader is <strong>already approved</strong>. Clearing it removes the check that gates their
                    payouts, so your personal grant PIN is required. If they have a payout that is already approved or
                    processing, the reset is refused — escalate to an admin.
                  </p>
                ) : String(user.kycStatus ?? '').toLowerCase() === 'approved' ? (
                  <p className="text-[11px] text-amber-300/90 mb-3">
                    This is a legacy manual approval, not an iDenfy approval. The trader will receive a new invitation,
                    and the manual approval stays in place until they begin the new check so they do not lose access to
                    the verification button.
                  </p>
                ) : (
                  <p className="text-[11px] text-zinc-500 mb-3">
                    Clears the current verdict, issues a one-attempt support re-verification permit, and emails a dashboard invitation so the trader can start a fresh check.
                    Use this when they are stuck in review or their session expired. This does not resend an old iDenfy
                    session URL; the trader starts a new session from their KYC page.
                  </p>
                )}
                <div className="grid gap-2 md:grid-cols-2">
                  <TextInput
                    value={kycReason}
                    onChange={e => setKycReason(e.target.value)}
                    placeholder="Internal reason (required — not sent to the trader)"
                  />
                  <TextInput
                    value={kycTraderNote}
                    onChange={e => setKycTraderNote(e.target.value)}
                    placeholder="Optional note shown IN the trader's email"
                  />
                  <TextInput
                    type="password"
                    value={kycPin}
                    onChange={e => setKycPin(e.target.value)}
                    placeholder="Grant PIN (only needed if iDenfy-approved)"
                    autoComplete="off"
                  />
                  <Button
                    variant="primary"
                    onClick={retriggerKyc}
                    disabled={kycResetting || !kycReason.trim()}
                  >
                    {kycResetting ? 'Sending…' : 'Reset & send invitation'}
                  </Button>
                </div>
              </div>
            )}
          </Card>

          <Card>
            <SectionTitle>Accounts &amp; provisioning ({accounts.length})</SectionTitle>
            <p className="text-[11px] text-zinc-600 mb-3">
              Safe reactivation appears only when {BRAND.name} also records the WealthCharts account as disabled. If WealthCharts says disabled but this row says active, run “Why did it fail?” and escalate the mismatch.
            </p>
            {accounts.length === 0 ? (
              <EmptyState>No accounts on this trader.</EmptyState>
            ) : (
              <>
                <Table head={['Account', 'Provider', 'Type', 'Size', 'Style', 'Billing', 'Status', 'Last trade', 'Provisioning', 'Created', '']}>
                  {accounts.map(a => {
                    const act = activity.find(x => x.accountId === a.accountId)
                    return (
                    <tr key={a.accountId} className="text-zinc-300">
                    <td className="py-2 pr-4">
                      <div className="font-mono text-[11px] text-zinc-400">{a.volHeader || a.vendorAccountId || a.accountId}</div>
                      <div className="font-mono text-[10px] text-zinc-600">{a.accountId}</div>
                    </td>
                    <td className="py-2 pr-4">{a.provider}</td>
                    <td className="py-2 pr-4">{a.accountType || '—'}</td>
                    <td className="py-2 pr-4">{a.accountSize ? `${(a.accountSize / 1000).toFixed(0)}K` : '—'}</td>
                    <td className="py-2 pr-4">{a.accountStyle || '—'}</td>
                    <td className="py-2 pr-4">{a.billingStyle || '—'}</td>
                    <td className="py-2 pr-4">{a.status || '—'}</td>
                    {

 }
                    <td className="py-2 pr-4 min-w-[132px]">
                      {!act ? (
                        <span className="text-zinc-600">—</span>
                      ) : (
                        <>
                          <div className={act.neverTraded ? 'text-zinc-500' : 'text-zinc-200'}>
                            {act.neverTraded ? 'never traded' : relativeAge(act.lastActivityAt)}
                          </div>
                          {act.autoClose.subject ? (
                            <div className="mt-0.5">
                              {act.autoClose.dueNow ? (
                                <Badge tone="error">closure due</Badge>
                              ) : (act.autoClose.daysRemaining ?? 99) <= 3 ? (
                                <Badge tone="warning">{act.autoClose.daysRemaining}d left</Badge>
                              ) : (
                                <span className="text-[10px] text-zinc-600">
                                  {act.autoClose.daysRemaining}d of {act.autoClose.closesAfterDays}d left
                                </span>
                              )}
                            </div>
                          ) : (
                            <div
                              className="text-[10px] text-zinc-600 mt-0.5"
                              title={act.autoClose.exemptReason ?? ''}
                            >
                              no auto-close
                            </div>
                          )}
                          {act.idleAnchor === 'admin_reactivation' && (
                            <div className="text-[10px] text-sky-300/70 mt-0.5">clock reset on reactivation</div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="py-2 pr-4">
                      <Badge tone={provisioningTone(a.provisioningStatus)}>{a.provisioningStatus}</Badge>
                      {a.provisioningError && (
                        <div className="text-[10px] text-red-300/80 mt-1 max-w-[220px]">{a.provisioningError}</div>
                      )}
                    </td>
                    <td className="py-2 pr-4">{fmtDate(a.createdAt)}</td>
                    <td className="py-2">
                      <div className="flex flex-wrap gap-1.5 min-w-[150px]">
                        {a.accountType === 'evaluation'
                          && (a.billingStyle === 'activation' || a.billingStyle === 'activation_fee') && (
                        <Button onClick={() => resendActivation(a.accountId)} disabled={busy === a.accountId}>
                          {busy === a.accountId ? 'Sending…' : 'Resend activation email'}
                        </Button>
                          )}
                        {a.provider === 'wealthcharts' && a.status === 'disabled' && (
                          <Button
                            variant="primary"
                            onClick={() => selectAccountAction('reactivate', a.accountId)}
                            disabled={accountActionBusy}
                          >
                            Reactivate safely
                          </Button>
                        )}
                        {a.provider !== 'wealthcharts' && a.status === 'disabled' && (
                          <span className="text-[10px] leading-relaxed text-amber-300/80 max-w-[180px]">
                            Safe reactivation is WealthCharts-only. Run “Why did it fail?” and escalate this provider.
                          </span>
                        )}
                        {a.provider === 'wealthcharts'
                          && a.accountType === 'evaluation'
                          && a.status === 'upgraded' && (
                          <Button
                            onClick={() => selectAccountAction('retire-passed-eval', a.accountId)}
                            disabled={accountActionBusy}
                          >
                            Retire passed eval
                          </Button>
                        )}
                        <Button
                          onClick={() => loadStanding(a.accountId)}
                          disabled={standingBusy === a.accountId}
                        >
                          {standingBusy === a.accountId ? 'Checking…' : 'Rule standing'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                  )
                  })}
                </Table>

                {accountAction && (() => {
                  const selected = accounts.find(row => row.accountId === accountAction.accountId)
                  if (!selected) return null
                  const reactivating = accountAction.kind === 'reactivate'
                  const selectedExternalId = selected.externalAccountId || selected.accountId
                  const expectedAttestation = reactivating
                    ? `I VERIFIED ${selectedExternalId} HAS NO OPEN POSITIONS, NO PENDING ORDERS, AND NO DRAWDOWN BREACH`
                    : `I VERIFIED ${selectedExternalId} HAS NO OPEN POSITIONS OR PENDING ORDERS`
                  return (
                    <div className="mt-4 border border-zinc-700 rounded-lg p-4 bg-zinc-900/60">
                      <div className="text-xs font-semibold text-zinc-200">
                        {reactivating ? 'Reactivate disabled WealthCharts account' : 'Retire passed WealthCharts evaluation'}
                      </div>
                      <div className="font-mono text-[10px] text-zinc-500 mt-1">
                        {selected.externalAccountId || selected.accountId}
                      </div>
                      <p className="text-[11px] text-amber-300/80 my-3 leading-relaxed">
                        {reactivating
                          ? 'First open this exact account in the WealthCharts Broker Portfolio, close any position, cancel every pending order, and confirm the disable was not a drawdown. The server separately verifies its complete evidence, balance floor, standing, and lifecycle; “no breach seen” alone is never enough.'
                          : 'This is a containment action for a consumed evaluation. First open this exact account in the WealthCharts Broker Portfolio, close any position, and cancel every pending order. The action then disables it without deleting its upgraded row, snapshots, fills, or funded lineage.'}
                      </p>
                      <div className="grid gap-2 md:grid-cols-2">
                        <TextInput
                          value={accountActionReason}
                          onChange={e => setAccountActionReason(e.target.value)}
                          placeholder="Internal reason (required)"
                        />
                        <TextInput
                          type="password"
                          value={accountActionPin}
                          onChange={e => setAccountActionPin(e.target.value)}
                          placeholder="Your personal grant PIN"
                          autoComplete="off"
                        />
                        <div className="md:col-span-2">
                          <div className="text-[10px] text-zinc-500 mb-1">
                            Type exactly: <span className="font-mono text-zinc-400">{expectedAttestation}</span>
                          </div>
                          <TextInput
                            value={accountActionAttestation}
                            onChange={e => setAccountActionAttestation(e.target.value)}
                            placeholder="Required live-portfolio attestation"
                            autoComplete="off"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2 md:col-span-2">
                          <Button
                            variant="primary"
                            onClick={runAccountAction}
                            disabled={
                              accountActionBusy
                              || !accountActionReason.trim()
                              || !accountActionPin.trim()
                              || accountActionAttestation.trim() !== expectedAttestation
                            }
                          >
                            {accountActionBusy
                              ? 'Working…'
                              : reactivating ? 'Confirm safe reactivation' : 'Confirm retirement'}
                          </Button>
                          <Button
                            onClick={closeAccountAction}
                            disabled={accountActionBusy}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    </div>
                  )
                })()}
              </>
            )}
          </Card>
        </>
      )}

      {(diagLoading || ddLoading || failLoading) && <Card><div className="flex justify-center py-6"><Spinner /></div></Card>}

      {user && (
        <Card>
          <SectionTitle>Rule standing{standing ? ` — ${standing.account.volHeader || standing.account.accountId}` : ''}</SectionTitle>
          {!standing ? (
            <EmptyState>Press “Rule standing” on an account above to check it against the payout conduct rules.</EmptyState>
          ) : (
            <>
              {

 }
              <p className="text-[11px] text-amber-300/80 leading-relaxed mb-3">{standing.limitation}</p>

              {!standing.assertable ? (
                <div className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-3">
                  No standing can be stated for this account.{' '}
                  {standing.ruleCheck.dataAvailable
                    ? 'The cycle read back incomplete'
                    : 'The trade source could not be read'}
                  {standing.ruleCheck.truncated ? ' (a provider row cap bound the read)' : ''}
                  , so the ratios would be computed over a partial set and could be wrong in either
                  direction. Escalate for a full evaluation rather than reading the numbers below.
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2 mb-4">
                    {standing.flags.length === 0 ? (
                      <Badge tone="success">no rule flags on this cycle</Badge>
                    ) : (
                      standing.flags.map(f => (
                        <Badge key={f} tone="error">{f.replace(/_/g, ' ')}</Badge>
                      ))
                    )}
                  </div>

                  <div className="grid gap-4 md:grid-cols-3">
                    { }
                    <div className="border border-zinc-700/60 rounded-lg p-3">
                      <div className="text-xs font-semibold text-zinc-200 mb-2">
                        Single winning day ({standing.ruleCheck.consistency.limitPct}%)
                      </div>
                      {!standing.ruleCheck.consistency.inScope ? (
                        <p className="text-[11px] text-zinc-500">
                          Not in scope — this rule is Electric/Diesel funded only.
                        </p>
                      ) : !standing.ruleCheck.consistency.inForce ? (
                        <p className="text-[11px] text-zinc-500">
                          In scope but not judging this cycle (grandfathered by the non-retroactive
                          bright line).
                        </p>
                      ) : !standing.ruleCheck.consistency.measurable ? (
                        <p className="text-[11px] text-zinc-500">
                          No ratio yet — the cycle needs a winning day and net profit.
                        </p>
                      ) : (
                        <>
                          <div className={`text-2xl font-semibold ${standing.ruleCheck.consistency.breach ? 'text-red-300' : 'text-zinc-100'}`}>
                            {standing.ruleCheck.consistency.topDayPct.toFixed(1)}%
                          </div>
                          <div className="text-[11px] text-zinc-500 mt-1">
                            Best day {fmtMoney(standing.ruleCheck.consistency.topDayNetProfit)}
                            {standing.ruleCheck.consistency.topDayDate ? ` on ${standing.ruleCheck.consistency.topDayDate}` : ''}
                            {' '}of {fmtMoney(standing.ruleCheck.consistency.totalNetProfit)} total.
                          </div>
                        </>
                      )}
                    </div>

                    { }
                    <div className="border border-zinc-700/60 rounded-lg p-3">
                      <div className="text-xs font-semibold text-zinc-200 mb-2">
                        Profit concentration ({standing.ruleCheck.concentration.top1LimitPct}% / {standing.ruleCheck.concentration.top2LimitPct}%)
                      </div>
                      {!standing.ruleCheck.concentration.measurable ? (
                        <p className="text-[11px] text-zinc-500">No winning positions to measure.</p>
                      ) : (
                        <>
                          <div className={`text-2xl font-semibold ${standing.ruleCheck.concentration.breach ? 'text-red-300' : 'text-zinc-100'}`}>
                            {standing.ruleCheck.concentration.top1Pct.toFixed(1)}%
                          </div>
                          <div className="text-[11px] text-zinc-500 mt-1">
                            Top two {standing.ruleCheck.concentration.top2Pct.toFixed(1)}% of{' '}
                            {fmtMoney(standing.ruleCheck.concentration.grossWinnings)} gross winnings.
                          </div>
                          {standing.ruleCheck.concentration.waived && (
                            <div className="mt-2"><Badge tone="info">waiver held</Badge></div>
                          )}
                          {

 }
                          {standing.ruleCheck.concentration.indeterminate && (
                            <p className="text-[11px] text-amber-300/80 mt-2">
                              At or above a published ceiling but not flagged by the evaluator — treat
                              as indeterminate and escalate.
                            </p>
                          )}
                        </>
                      )}
                    </div>

                    { }
                    <div className="border border-zinc-700/60 rounded-lg p-3">
                      <div className="text-xs font-semibold text-zinc-200 mb-2">
                        Single-trade risk ({standing.ruleCheck.mae.denyPct}% of drawdown)
                      </div>
                      {

 }
                      {!standing.ruleCheck.mae.dataComplete ? (
                        <p className="text-[11px] text-amber-300/80">
                          Not measurable — {standing.ruleCheck.mae.positionsMissingMae} of{' '}
                          {standing.ruleCheck.mae.positionsChecked + standing.ruleCheck.mae.positionsMissingMae}{' '}
                          positions carry no MAE from the provider. This is NOT a clean result; the
                          payout evaluator reconstructs the missing values before it judges.
                        </p>
                      ) : !standing.ruleCheck.mae.measurable ? (
                        <p className="text-[11px] text-zinc-500">No positions to measure this cycle.</p>
                      ) : (
                        <>
                          <div className={`text-2xl font-semibold ${standing.ruleCheck.mae.breach ? 'text-red-300' : 'text-zinc-100'}`}>
                            {standing.ruleCheck.mae.maxMaePctDd.toFixed(1)}%
                          </div>
                          <div className="text-[11px] text-zinc-500 mt-1">
                            Worst single position, against {fmtMoney(standing.ruleCheck.mae.drawdownLimit)} drawdown.
                            {standing.ruleCheck.mae.positionsOverDenyLine > 0
                              ? ` ${standing.ruleCheck.mae.positionsOverDenyLine} position(s) at or over the line.`
                              : ''}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  <p className="text-[11px] text-zinc-600 mt-3">
                    {standing.ruleCheck.positionsAnalyzed} logical position(s) analyzed
                    {standing.ruleCheck.cycleStartIso ? ` since ${fmtDate(standing.ruleCheck.cycleStartIso)}` : ' over the account lifetime'}.
                    These are collapsed positions, not raw fills, so the count will not match a platform export.
                  </p>
                </>
              )}
            </>
          )}
        </Card>
      )}

      {overlap && (
          <Card>
            <SectionTitle>Shared card / ID check</SectionTitle>
            {

 }
            <p className="text-[11px] text-zinc-600 leading-relaxed mb-3">
              Card numbers are never shown here. Each shared instrument is labelled by position only,
              and matching is on brand + last-four, which is a lead to verify — not a unique card id.
            </p>

            {overlap.instrumentsChecked === 0 ? (
              <div className="text-sm text-zinc-400 mb-4">
                No card attempts on file for this trader (crypto or guest checkout), so there is
                nothing to compare. This is not the same as “no overlap”.
              </div>
            ) : overlap.instrumentsShared === 0 ? (
              <div className="text-sm text-emerald-300 mb-4">
                None of this trader’s {overlap.instrumentsChecked} card(s) appear on any other account.
              </div>
            ) : (
              <div className="grid gap-3 mb-4">
                {overlap.instruments.map(inst => (
                  <div key={inst.label} className="border border-zinc-700/60 rounded-lg p-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-zinc-200">{inst.label}</span>
                      <span className="text-[11px] text-zinc-500">{inst.brand}</span>
                      <Badge tone={inst.confidence === 'possible_collision' ? 'warning' : 'error'}>
                        {inst.confidence === 'possible_collision' ? 'likely coincidence' : 'shared'}
                      </Badge>
                      <span className="text-[11px] text-zinc-500">
                        {inst.peerCount} other account{inst.peerCount === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-2 break-all">
                      {inst.peerEmails.join(', ')}
                      {inst.peersTruncated ? ' …' : ''}
                    </div>
                    <p className="text-[11px] text-amber-300/70 mt-2 leading-relaxed">{inst.caveat}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-zinc-800 pt-3">
              <div className="text-xs font-semibold text-zinc-200 mb-1">Identity document</div>
              {!overlap.kycDocOnFile ? (
                <p className="text-[11px] text-zinc-500">No verified identity document on file yet.</p>
              ) : overlap.kycDuplicatePeers.length === 0 ? (
                <p className="text-[11px] text-emerald-300">
                  This trader’s identity document is not on any other account.
                </p>
              ) : (
                <>
                  {
 }
                  <Badge tone="error">duplicate document</Badge>
                  <p className="text-[11px] text-zinc-300 mt-2 break-all">
                    The same identity document is on: {overlap.kycDuplicatePeers.join(', ')}
                  </p>
                  <p className="text-[11px] text-zinc-500 mt-1">
                    This is a strong signal — it matches the document itself, not a partial number.
                    Escalate rather than acting from this tab.
                  </p>
                </>
              )}
            </div>
          </Card>
        )}

      {failures && (
        <Card>
          <SectionTitle>Why did it fail?</SectionTitle>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <span className="text-[11px] text-zinc-500">Show:</span>
            <Button
              variant={!failIncludeLive ? 'primary' : 'default'}
              onClick={() => loadFailures(false)}
              disabled={failLoading}
            >
              Closed accounts{failMeta ? ` (${failMeta.deadCount})` : ''}
            </Button>
            <Button
              variant={failIncludeLive ? 'primary' : 'default'}
              onClick={() => loadFailures(true)}
              disabled={failLoading}
            >
              All accounts{failMeta ? ` (${failMeta.deadCount + failMeta.liveCount})` : ''}
            </Button>
          </div>

          {

 }
          <p className="text-[11px] text-amber-300/80 mb-4 leading-relaxed">
            The cause is <strong>worked out from evidence</strong>, not read off the status column — that column is also
            written by admin force-fails, the 14-day inactivity forfeiture and the Rithmic &ldquo;Done for Day&rdquo;
            mirror. Check the <strong>confidence</strong> badge before you quote anything: only{' '}
            <strong>proven</strong> is backed by a provider sample at or below the floor.
          </p>

          {failures.length === 0 ? (
            <EmptyState>
              {failIncludeLive
                ? 'No accounts on this trader.'
                : `No closed accounts on this trader${failMeta?.liveCount ? ` — they have ${failMeta.liveCount} live one(s). Switch to "All accounts" to see standing.` : '.'}`}
            </EmptyState>
          ) : (
            <div className="space-y-3">
              {failMeta?.truncated && (
                <p className="text-[11px] text-amber-300/80">
                  More accounts matched than are shown — look one up by id for the rest.
                </p>
              )}
              {failures.map(f => <SupportFailureCard key={f.account.accountId} row={f} />)}
            </div>
          )}
        </Card>
      )}

      {drawdown && (
        <Card>
          <SectionTitle>Drawdown floor check</SectionTitle>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <span className="text-[11px] text-zinc-500">Scope:</span>
            <Button
              variant={ddScope === 'lifetime' ? 'primary' : 'default'}
              onClick={() => loadDrawdown('lifetime')}
              disabled={ddLoading}
            >
              Lifetime
            </Button>
            <Button
              variant={ddScope === 'cycle' ? 'primary' : 'default'}
              onClick={() => loadDrawdown('cycle')}
              disabled={ddLoading}
            >
              Current cycle
            </Button>
          </div>
          {

 }
          <p className="text-[11px] text-amber-300/80 mb-4 leading-relaxed">
            A sample at or below the floor <strong>proves</strong> a breach. The absence of one does <strong>not</strong>{' '}
            prove the account stayed above it — providers enforce against live equity between our samples, so an
            intraday dip that recovered is invisible here. Read each row&rsquo;s note before quoting it to a trader.
          </p>
          {drawdown.length === 0 ? (
            <EmptyState>No accounts to check.</EmptyState>
          ) : (
            <div className="space-y-3">
              {drawdown.map(d => (
                <div key={d.account.accountId} className="border border-zinc-800 rounded-lg p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="font-mono text-[11px] text-zinc-400">
                      {d.account.volHeader || d.account.vendorAccountId || d.account.accountId}
                      <span className="ml-2 text-zinc-600">
                        {d.account.provider} · {d.account.accountType || '—'} ·{' '}
                        {d.account.accountSize ? `${(d.account.accountSize / 1000).toFixed(0)}K` : '—'}
                      </span>
                    </div>
                    <Badge tone={verdictTone(d.verdict)}>{VERDICT_LABEL[d.verdict] ?? d.verdict}</Badge>
                  </div>

                  <p className="text-xs text-zinc-200 mb-3">{d.summary}</p>

                  <div className="grid gap-x-8 md:grid-cols-2">
                    <div>
                      <Field label="Max loss allowed" value={signedUsd(d.maxLoss)} />
                      <Field label="Floor kind" value={FLOOR_KIND_LABEL[d.floorKind] ?? d.floorKind} />
                      <Field label="Current floor" value={signedUsd(d.currentFloor)} />
                    </div>
                    <div>
                      <Field label="Latest value" value={signedUsd(d.currentRiskValue)} />
                      <Field
                        label="Buffer to floor"
                        value={
                          d.currentBuffer == null
                            ? '—'
                            : <span className={d.currentBuffer <= 0 ? 'text-red-300 font-semibold' : 'text-emerald-300'}>
                                {signedUsd(d.currentBuffer)}
                              </span>
                        }
                      />
                      <Field
                        label="Samples"
                        value={`${d.framesChecked} checked${d.framesSkipped ? ` · ${d.framesSkipped} unusable` : ''}${d.truncated ? ' · capped' : ''}`}
                      />
                    </div>
                  </div>

                  {d.worst && (
                    <div className="mt-3 pt-3 border-t border-zinc-800/60 text-[11px] text-zinc-400">
                      Worst point: <span className="text-zinc-200">{signedUsd(d.worst.riskValue)}</span> against a floor
                      of <span className="text-zinc-200">{signedUsd(d.worst.floor)}</span> on {fmtDate(d.worst.at)} —{' '}
                      <span className={d.worst.buffer <= 0 ? 'text-red-300 font-semibold' : 'text-zinc-200'}>
                        {signedUsd(d.worst.buffer)}
                      </span>{' '}
                      {d.worst.buffer <= 0 ? 'through the line' : 'of room'}.
                    </div>
                  )}

                  {d.providerTerminalStatus && (
                    <div className="mt-2 text-[11px] text-red-300/90">
                      Provider status: {d.providerTerminalStatus}
                    </div>
                  )}

                  <p className="mt-3 text-[11px] text-zinc-500 leading-relaxed">
                    {d.limitation}
                  </p>
                  <p className="mt-1 text-[10px] text-zinc-600">
                    source: {d.source}
                    {d.cycleStartedAt ? ` · cycle from ${fmtDate(d.cycleStartedAt)}` : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {diagnostics && (
        <Card>
          <SectionTitle>Winning-day diagnostics</SectionTitle>
          {diagnostics.length === 0 ? (
            <EmptyState>No accounts to diagnose.</EmptyState>
          ) : (
            <>
              <p className="text-[11px] text-zinc-500 mb-4">
                Counts are for the <strong className="text-zinc-300">current payout cycle</strong>, not lifetime. The
                system counts <strong className="text-zinc-300">session</strong> days: a trade closed at or after
                16:00 CT rolls into the <em>next</em> session date, which is why a trader&rsquo;s own calendar count
                can legitimately differ. &ldquo;Counted&rdquo; is the figure the payout gate enforces. Tradesea and
                WealthCharts accounts report counts only — they have no calendar/session breakdown.
              </p>
              <Table head={['Account', 'Counted (trading/winning)', 'Source', 'Cycle from', 'Calendar', 'Session', 'Straddles', 'Overrides']}>
                {diagnostics.map(d => (
                  <tr key={d.account.accountId} className="text-zinc-300">
                    <td className="py-2 pr-4 font-mono text-[11px]">
                      {d.account.volHeader || d.account.vendorAccountId || d.account.accountId}
                    </td>
                    <td className="py-2 pr-4 font-semibold text-white">
                      {d.authoritative.tradingDays} / {d.authoritative.winningDays}
                    </td>
                    <td className="py-2 pr-4">
                      <Badge tone={d.authoritative.source === 'empty' ? 'warning' : 'neutral'}>
                        {d.authoritative.source}
                      </Badge>
                    </td>
                    <td className="py-2 pr-4 text-zinc-400">{fmtDate(d.cycleStartedAt)}</td>
                    <td className="py-2 pr-4">
                      {d.calendar ? `${d.calendar.tradingDays} / ${d.calendar.winningDays}` : <span className="text-zinc-600">n/a</span>}
                    </td>
                    <td className="py-2 pr-4">
                      {d.session ? `${d.session.tradingDays} / ${d.session.winningDays}` : <span className="text-zinc-600">n/a</span>}
                    </td>
                    <td className="py-2 pr-4">
                      {d.straddleCount == null
                        ? <span className="text-zinc-600">n/a</span>
                        : d.straddleCount > 0
                          ? <Badge tone="warning">{d.straddleCount}</Badge>
                          : <span className="text-zinc-600">0</span>}
                    </td>
                    <td className="py-2 pr-4">
                      {d.overrides.tradingDaysOverride != null || d.overrides.winningDaysOverride != null
                        ? <Badge tone="info">
                            {d.overrides.tradingDaysOverride ?? '—'} / {d.overrides.winningDaysOverride ?? '—'}
                          </Badge>
                        : <span className="text-zinc-600">none</span>}
                    </td>
                  </tr>
                ))}
              </Table>
            </>
          )}
        </Card>
      )}

      <Card>
        <SectionTitle>Grant an account (PIN required)</SectionTitle>
        <p className="text-[11px] text-zinc-600 mb-3">
          Requires your personal grant PIN — the grant is recorded under the PIN holder&apos;s name.
          Registered traders with a completed profile only; for anyone else, escalate to an admin.
        </p>
        <p className="text-[11px] text-amber-300/80 mb-3 leading-relaxed">
          Check the platform before you grant. An account is created on the platform picked here and
          <strong> cannot be moved afterwards</strong> — a wrong pick means a new account on the right
          platform and an admin retiring the wrong one. Tradesea is not grantable here; escalate to an admin.
        </p>
        <div className="grid gap-2 md:grid-cols-2">
          <TextInput
            value={grantEmail}
            onChange={e => setGrantEmail(e.target.value)}
            placeholder="trader@example.com"
          />
          <select
            value={grantProvider}
            onChange={e => setGrantProvider(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200"
          >
            <option value="volumetrica">DeepCharts (Volumetrica)</option>
            <option value="wealthcharts">WealthCharts</option>
          </select>
          <div className="flex gap-2">
            <select
              value={grantType}
              onChange={e => setGrantType(e.target.value)}
              className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200"
            >
              <option value="evaluation">Evaluation</option>
              <option value="funded">Funded</option>
            </select>
            <select
              value={grantSize}
              onChange={e => setGrantSize(e.target.value)}
              className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200"
            >
              <option value="25000">$25,000</option>
              <option value="50000">$50,000</option>
              <option value="100000">$100,000</option>
              <option value="150000">$150,000</option>
            </select>
          </div>
          <div className="flex gap-2">
            <select
              value={grantStyle}
              onChange={e => setGrantStyle(e.target.value)}
              className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200"
            >
              <option value="track">Gas (track)</option>
              <option value="street">Electric/Diesel (street)</option>
            </select>
            <select
              value={grantBilling}
              onChange={e => setGrantBilling(e.target.value)}
              className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200"
            >
              <option value="standard">Standard billing</option>
              <option value="activation">Activation billing</option>
              <option value="instant">Instant billing (forces street rules)</option>
            </select>
          </div>
          <TextInput
            value={grantReason}
            onChange={e => setGrantReason(e.target.value)}
            placeholder="Reason (required — why does this comp account exist?)"
          />
          <TextInput
            type="password"
            value={grantPin}
            onChange={e => setGrantPin(e.target.value)}
            placeholder="Your personal grant PIN"
            autoComplete="off"
          />
          <Button
            variant="primary"
            onClick={grantAccount}
            disabled={granting || !grantEmail.trim() || !grantReason.trim() || !grantPin.trim()}
          >
            {granting ? 'Granting…' : 'Grant account'}
          </Button>
        </div>
      </Card>
    </div>
  )
}
