'use client'

import { useCallback, useEffect, useState } from 'react'
import { kycDuplicateDocumentSubjectKey } from '@/lib/kyc-duplicate-document-subject-key'

interface Summary {
  flaggedUsers: number
  purchaseBlocked: number
  caseFrozen: number
  fraudOrders: number
  openChargebacks: number
  cardRings: number
  kycDupClusters: number
  payoutRailRings: number
  breakerTripped: boolean
}

interface FlaggedUser {
  userId: string
  email: string
  name: string
  reason: string
  at: string
}

interface BlockedUser {
  userId: string
  email: string
  name: string
  at: string
  by: string
}

interface CaseFrozenUser {
  userId: string
  email: string
  name: string
  frozenAt: string
  reason: string
  openActions: number
}

interface FraudOrder {
  orderId: string
  userId: string
  email: string
  status: string
  amountUsd: number
  clearedAt: string | null
}

interface CardRing {
  last4: string
  brands: string[]
  userCount: number
  emails: string[]
  userIds: string[]
}

interface KycDupCluster {
  docHash: string
  last4: string
  userCount: number
  users: { userId: string; email: string }[]
}

type FraudLabelValue = 'confirmed_fraud' | 'cleared' | 'watching' | 'needs_review'

interface FraudCaseLabelRow {
  subjectType: 'ring' | 'user'
  subjectKey: string
  label: FraudLabelValue
  note: string | null
  actorId: string | null
  createdAt: string
}

interface PayoutRailRingMember {
  userId: string
  email: string
  name: string | null
  paidUsd: number
  pendingUsd: number
  rejectedUsd: number
  statuses: string[]
}

interface PayoutRailRing {
  ringType: 'bank' | 'wise'
  fingerprint: string
  maskedDest: string
  memberCount: number
  members: PayoutRailRingMember[]
  paidUsd: number
  pendingUsd: number
  topStatus: 'paid' | 'pending' | 'rejected' | 'other'
  label: { label: FraudLabelValue; note: string | null; actorId: string | null; createdAt: string } | null
}

interface ChargebackDispute {
  familyId: string
  caseStatus: string
  reasonDesc: string
  amountUsd: number
  transactionDate: string | null
  responseDueDate: string | null
}

interface Breaker {
  mode: string
  tripped: boolean
  declineCount: number
  ceiling: number
  windowMs: number
}

interface FraudOverview {
  ok: boolean
  summary: Summary
  flaggedUsers: FlaggedUser[]
  blockedUsers: BlockedUser[]
  caseFrozen: CaseFrozenUser[]
  fraudOrders: FraudOrder[]
  cardRings: CardRing[]
  kycDupClusters: KycDupCluster[]
  payoutRailRings: PayoutRailRing[]
  chargebacks: ChargebackDispute[]
  breaker: Breaker
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

function formatDay(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' })
  } catch {
    return iso
  }
}

function formatUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  return `$${Math.abs(n).toFixed(2)}`
}

function shortHash(h: string | null | undefined): string {
  if (!h) return '—'
  return h.length > 12 ? `${h.slice(0, 8)}…${h.slice(-4)}` : h
}

function Section({
  title,
  subtitle,
  count,
  empty,
  children,
}: {
  title: string
  subtitle?: string
  count: number
  empty: boolean
  children: React.ReactNode
}) {
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h3 className="text-sm font-semibold text-white">{title}</h3>
          {subtitle && <p className="text-xs text-zinc-500 mt-0.5">{subtitle}</p>}
        </div>
        <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300">{count}</span>
      </div>
      {empty ? (
        <div className="px-4 py-6 text-center text-sm text-zinc-600">None</div>
      ) : (
        children
      )}
    </div>
  )
}

export function FraudConsoleTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [data, setData] = useState<FraudOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [busyKey, setBusyKey] = useState<string | null>(null)

  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  const [kycDupLabels, setKycDupLabels] = useState<Record<string, FraudCaseLabelRow>>({})
  const [kycDupLabelsReadable, setKycDupLabelsReadable] = useState(true)

  const loadKycDupLabels = useCallback(async (clusters: KycDupCluster[]) => {
    const keys = Array.from(new Set(
      (clusters || [])
        .map(c => c?.docHash)
        .filter(Boolean)
        .map(h => kycDuplicateDocumentSubjectKey(String(h))),
    ))
    if (keys.length === 0) {
      setKycDupLabels({})
      setKycDupLabelsReadable(true)
      return
    }
    try {
      const r = await fetch(
        `/api/admin/fraud/label?subjectKeys=${encodeURIComponent(keys.join(','))}`,
        { credentials: 'include', cache: 'no-store' },
      )
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.ok) throw new Error(j?.error || `HTTP ${r.status}`)
      setKycDupLabels((j.labels || {}) as Record<string, FraudCaseLabelRow>)
      setKycDupLabelsReadable(true)
    } catch {

      setKycDupLabels({})
      setKycDupLabelsReadable(false)
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await fetch('/api/admin/fraud-overview', {
        credentials: 'include',
        cache: 'no-store',
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.ok) throw new Error(j?.error || `Failed to load fraud overview (HTTP ${r.status})`)
      setData(j as FraudOverview)
      await loadKycDupLabels(Array.isArray(j.kycDupClusters) ? j.kycDupClusters : [])
    } catch (err: any) {
      setError(err?.message || 'Failed to load fraud overview')
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [loadKycDupLabels])

  useEffect(() => {
    load()
  }, [load])

  async function clearAwarenessFlag(u: FlaggedUser) {
    const key = `flag:${u.userId}`
    setBusyKey(key)
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(u.userId)}/clear-fraud-signal`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'awareness_flag' }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.ok) throw new Error(j?.error || `Clear flag failed (HTTP ${r.status})`)
      showToast('success', `Cleared awareness flag for ${u.email}`)
      await load()
    } catch (err: any) {
      showToast('error', err?.message || 'Clear flag failed')
    } finally {
      setBusyKey(null)
    }
  }

  async function clearRefundedOrder(o: FraudOrder) {
    const key = `order:${o.orderId}`
    setBusyKey(key)
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(o.userId)}/clear-fraud-signal`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'order_refund', orderId: o.orderId }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.ok) throw new Error(j?.error || `Clear order failed (HTTP ${r.status})`)
      showToast('success', `Cleared refunded order ${o.orderId} for ${o.email}`)
      await load()
    } catch (err: any) {
      showToast('error', err?.message || 'Clear order failed')
    } finally {
      setBusyKey(null)
    }
  }

  async function unfreeze(u: CaseFrozenUser) {
    if (!confirm(
      `Unfreeze ${u.email}?\n\n` +
      `This starts an exact-generation release. Recorded Vol/WC pauses are ` +
      `reverted now; money gates lift only after every provider, including ` +
      `signed TradeSea current-state evidence, has settled. Continue?`,
    )) return

    const key = `unfreeze:${u.userId}`
    setBusyKey(key)
    try {
      const post = (ack: boolean) => fetch(
        `/api/admin/users/${encodeURIComponent(u.userId)}/case-freeze`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ack ? { freeze: false, acknowledgeNoActions: true } : { freeze: false }),
        },
      )

      let r = await post(false)
      let j = await r.json().catch(() => ({}))

      if (r.status === 409 && j?.auditTrailMissing) {
        if (confirm(
          `${j.error}\n\nConfirm that every unrecorded live vendor pause ` +
          `was manually verified/reverted, then start the fenced provider ` +
          `release? The freeze flag and money gates remain active until all ` +
          `provider evidence settles.`,
        )) {
          r = await post(true)
          j = await r.json().catch(() => ({}))
        } else {
          showToast('error', 'Unfreeze cancelled — audit trail missing.')
          return
        }
      }

      if (!r.ok || !j?.ok) throw new Error(j?.error || `Unfreeze failed (HTTP ${r.status})`)
      if (j.frozen && j.retryRequired) {
        showToast(
          'error',
          j.message || `Release for ${u.email} needs an admin retry; money gates remain active.`,
        )
      } else if (j.frozen && j.releaseFinalizationBlocked) {
        showToast(
          'error',
          j.message || `Release evidence can settle, but the commit-bound app-unfreeze gate remains closed for ${u.email}.`,
        )
      } else if (j.frozen && j.releasePending) {
        showToast(
          'success',
          j.message || `Release started for ${u.email}; money gates remain active while provider evidence settles.`,
        )
      } else if (j.frozen) {
        showToast('error', j.message || `Unfreeze incomplete for ${u.email} — flag kept, re-run to retry.`)
      } else {
        showToast('success', `Unfroze ${u.email}`)
      }
      await load()
    } catch (err: any) {
      showToast('error', err?.message || 'Unfreeze failed')
    } finally {
      setBusyKey(null)
    }
  }

  async function lockForReview(opts: {
    key: string
    userIds: string[]
    reason: string
    label: string
  }) {
    const ids = Array.from(new Set((opts.userIds || []).filter(Boolean)))
    if (ids.length === 0) {
      showToast('error', `No user IDs to lock for ${opts.label}.`)
      return
    }
    if (!confirm(
      `Lock ${ids.length} account${ids.length === 1 ? '' : 's'} for review?\n\n` +
      `They'll be blocked from trading, purchases, and payouts and emailed, ` +
      `until you Unfreeze them.`,
    )) return

    setBusyKey(opts.key)
    try {
      const r = await fetch('/api/admin/fraud/lock', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: ids, reason: opts.reason }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.ok) throw new Error(j?.error || `Lock failed (HTTP ${r.status})`)
      const locked = Array.isArray(j.locked) ? j.locked.length : 0
      const alreadyLocked = Array.isArray(j.alreadyLocked) ? j.alreadyLocked.length : 0
      const failed = Array.isArray(j.failed) ? j.failed.length : 0
      showToast('success', `Locked ${locked}, already locked ${alreadyLocked}, failed ${failed}`)
      await load()
    } catch (err: any) {
      showToast('error', err?.message || 'Lock failed')
    } finally {
      setBusyKey(null)
    }
  }

  async function labelRing(ring: PayoutRailRing, label: FraudLabelValue) {
    const key = `label-${ring.fingerprint}`
    let note = ''
    if (label === 'confirmed_fraud' || label === 'cleared') {
      const entered = prompt(`Note for labeling ${ring.maskedDest} as "${label.replace('_', ' ')}" (required):`, ring.label?.note || '')
      if (entered === null) return
      if (!entered.trim()) { showToast('error', 'A note is required for this label.'); return }
      note = entered.trim()
    }
    setBusyKey(key)
    try {
      const r = await fetch('/api/admin/fraud/label', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectType: 'ring', subjectKey: ring.fingerprint, label, note: note || undefined }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.ok) throw new Error(j?.error || `Label failed (HTTP ${r.status})`)
      showToast('success', `Labeled ${ring.maskedDest} → ${label.replace('_', ' ')}`)
      await load()
    } catch (err: any) {
      showToast('error', err?.message || 'Label failed')
    } finally {
      setBusyKey(null)
    }
  }

  async function labelKycDupCluster(cluster: KycDupCluster, label: FraudLabelValue) {
    const subjectKey = cluster.docHash ? kycDuplicateDocumentSubjectKey(cluster.docHash) : ''
    if (!subjectKey) {
      showToast('error', 'This cluster has no document hash to adjudicate.')
      return
    }
    const key = `kyclabel-${subjectKey}`
    const current = kycDupLabels[subjectKey]

    if (label === 'cleared' && !confirm(
      `Clear the duplicate-document cluster ${shortHash(cluster.docHash)} ` +
      `(${cluster.userCount} account${cluster.userCount === 1 ? '' : 's'})?\n\n` +
      `This is the ONLY disposition that stops the KYC worker from ` +
      `re-freezing these accounts the next time either party re-verifies. ` +
      `It does NOT unfreeze anyone who is already frozen — use Unfreeze in the ` +
      `Case-frozen section for that. Your admin id is recorded on the label.`,
    )) return

    let note = ''
    if (label === 'confirmed_fraud' || label === 'cleared') {
      const entered = prompt(
        `Note for labeling doc ${shortHash(cluster.docHash)} as "${label.replace('_', ' ')}" (required):`,
        current?.note || '',
      )
      if (entered === null) return
      if (!entered.trim()) { showToast('error', 'A note is required for this label.'); return }
      note = entered.trim()
    }

    setBusyKey(key)
    try {
      const r = await fetch('/api/admin/fraud/label', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectType: 'ring', subjectKey, label, note: note || undefined }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j?.ok) throw new Error(j?.error || `Label failed (HTTP ${r.status})`)
      showToast('success', `Doc ${shortHash(cluster.docHash)} → ${label.replace('_', ' ')}`)
      await load()
    } catch (err: any) {
      showToast('error', err?.message || 'Label failed')
    } finally {
      setBusyKey(null)
    }
  }

  function investigate(email: string) {
    try {
      navigator.clipboard?.writeText(email)
      showToast('success', `Copied ${email} — paste it into the Investigate tab`)
    } catch {
      showToast('error', `Search ${email} in the Investigate tab`)
    }
  }

  function toggleExpand(id: string) {
    setExpanded(prev => ({ ...prev, [id]: !prev[id] }))
  }

  if (loading && !data) {
    return (
      <div className="bg-zinc-900/40 border border-zinc-800 rounded-xl p-12 text-center text-sm text-zinc-500">
        Loading fraud overview…
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="space-y-4">
        <div className="bg-red-950/30 border border-red-800/50 rounded-xl px-4 py-3 text-sm text-red-200">
          {error}
        </div>
        <button
          onClick={load}
          className="px-4 py-2 text-sm font-semibold rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
        >
          Retry
        </button>
      </div>
    )
  }

  if (!data) return null

  const { summary, breaker } = data
  const tiles: { label: string; value: number; hint?: string }[] = [
    { label: 'Flagged users', value: summary.flaggedUsers, hint: 'awareness flag' },
    { label: 'Purchase-blocked', value: summary.purchaseBlocked, hint: 'blocked / banned' },
    { label: 'Case-frozen', value: summary.caseFrozen, hint: 'reversible hold' },
    { label: 'Fraud-signal orders', value: summary.fraudOrders, hint: 'refund / chargeback' },
    { label: 'Open chargebacks', value: summary.openChargebacks, hint: 'Mentom disputes' },
    { label: 'Card rings', value: summary.cardRings, hint: 'one card, many emails' },
    { label: 'KYC dup clusters', value: summary.kycDupClusters, hint: 'one doc, many accts' },
    { label: 'Payout-rail rings', value: summary.payoutRailRings, hint: 'one bank/Wise, many users' },
  ]

  return (
    <div className="space-y-6">
      { }
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-xl font-semibold text-white mb-1">Fraud Console</h2>
          <p className="text-sm text-zinc-400">
            Every fraud &amp; risk signal in one place. Read-first — the actions here are conveniences; the value is visibility.
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="px-3 py-2 text-sm font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      { }
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {tiles.map(t => (
          <div key={t.label} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">{t.label}</div>
            <div className={`text-2xl font-bold mt-1 ${t.value > 0 ? 'text-white' : 'text-zinc-500'}`}>{t.value}</div>
            {t.hint && <div className="text-xs text-zinc-500 mt-1">{t.hint}</div>}
          </div>
        ))}

        { }
        <div
          className={`rounded-xl p-4 border ${
            breaker.tripped
              ? 'bg-red-950/40 border-red-700/60'
              : 'bg-emerald-950/30 border-emerald-800/50'
          }`}
        >
          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Charge breaker</div>
          <div className="flex items-center gap-2 mt-1">
            <span className={`w-2.5 h-2.5 rounded-full ${breaker.tripped ? 'bg-red-400' : 'bg-emerald-400'}`} />
            <span className={`text-lg font-bold ${breaker.tripped ? 'text-red-300' : 'text-emerald-300'}`}>
              {breaker.tripped ? 'TRIPPED' : 'Armed / OK'}
            </span>
          </div>
          <div className="text-xs text-zinc-500 mt-1">
            mode <span className="text-zinc-400 font-mono">{breaker.mode || '—'}</span>
            {' · '}
            <span className={breaker.tripped ? 'text-red-300' : 'text-zinc-400'}>
              {breaker.declineCount}/{breaker.ceiling}
            </span>
            {' declines'}
            {Number.isFinite(breaker.windowMs) && breaker.windowMs > 0 && (
              <> {' · '}{Math.round(breaker.windowMs / 1000)}s window</>
            )}
          </div>
        </div>
      </div>

      { }
      <Section
        title="Flagged users"
        subtitle="awareness_flag — soft fraud signal"
        count={data.flaggedUsers.length}
        empty={data.flaggedUsers.length === 0}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">User</th>
                <th className="px-4 py-3 text-left font-semibold">Reason</th>
                <th className="px-4 py-3 text-left font-semibold">When</th>
                <th className="px-4 py-3 text-right font-semibold">—</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.flaggedUsers.map(u => {
                const key = `flag:${u.userId}`
                return (
                  <tr key={u.userId} className="hover:bg-zinc-800/40">
                    <td className="px-4 py-3">
                      <div className="text-zinc-100">{u.name || '(no name)'}</div>
                      <div className="text-xs text-zinc-400 font-mono">{u.email}</div>
                    </td>
                    <td className="px-4 py-3 text-zinc-300 max-w-md">{u.reason || '—'}</td>
                    <td className="px-4 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDate(u.at)}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => clearAwarenessFlag(u)}
                        disabled={busyKey === key}
                        className="text-xs text-red-400/80 hover:text-red-300 disabled:opacity-40"
                      >
                        {busyKey === key ? 'Clearing…' : 'Clear flag'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      { }
      <Section
        title="Blocked / banned"
        subtitle="purchase_blocked — cannot buy at /api/checkout"
        count={data.blockedUsers.length}
        empty={data.blockedUsers.length === 0}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">User</th>
                <th className="px-4 py-3 text-left font-semibold">When</th>
                <th className="px-4 py-3 text-left font-semibold">By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.blockedUsers.map(u => (
                <tr key={u.userId} className="hover:bg-zinc-800/40">
                  <td className="px-4 py-3">
                    <div className="text-zinc-100">{u.name || '(no name)'}</div>
                    <div className="text-xs text-zinc-400 font-mono">{u.email}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDate(u.at)}</td>
                  <td className="px-4 py-3 text-xs text-zinc-400">{u.by || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      { }
      <Section
        title="Case-frozen"
        subtitle="reversible mid-investigation hold — money gated, vendor accounts paused"
        count={data.caseFrozen.length}
        empty={data.caseFrozen.length === 0}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">User</th>
                <th className="px-4 py-3 text-left font-semibold">Reason</th>
                <th className="px-4 py-3 text-left font-semibold">Frozen</th>
                <th className="px-4 py-3 text-center font-semibold">Open actions</th>
                <th className="px-4 py-3 text-right font-semibold">—</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.caseFrozen.map(u => {
                const key = `unfreeze:${u.userId}`
                return (
                  <tr key={u.userId} className="hover:bg-zinc-800/40">
                    <td className="px-4 py-3">
                      <div className="text-zinc-100">{u.name || '(no name)'}</div>
                      <div className="text-xs text-zinc-400 font-mono">{u.email}</div>
                    </td>
                    <td className="px-4 py-3 text-zinc-300 max-w-md">{u.reason || '—'}</td>
                    <td className="px-4 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDate(u.frozenAt)}</td>
                    <td className="px-4 py-3 text-center">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${u.openActions > 0 ? 'bg-amber-950 text-amber-300 border border-amber-800' : 'bg-zinc-800 text-zinc-400'}`}>
                        {u.openActions}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => unfreeze(u)}
                        disabled={busyKey === key}
                        className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                      >
                        {busyKey === key ? 'Unfreezing…' : 'Unfreeze'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      { }
      <Section
        title="Fraud-signal orders"
        subtitle="refunded / chargeback orders that gate payouts"
        count={data.fraudOrders.length}
        empty={data.fraudOrders.length === 0}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Order</th>
                <th className="px-4 py-3 text-left font-semibold">Email</th>
                <th className="px-4 py-3 text-left font-semibold">Status</th>
                <th className="px-4 py-3 text-right font-semibold">Amount</th>
                <th className="px-4 py-3 text-right font-semibold">—</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.fraudOrders.map(o => {
                const key = `order:${o.orderId}`
                const status = String(o.status || '').toLowerCase()
                const isRefund = status === 'refunded'
                const isChargeback = status === 'chargeback'
                const cleared = !!o.clearedAt
                return (
                  <tr key={o.orderId} className="hover:bg-zinc-800/40">
                    <td className="px-4 py-3 font-mono text-xs text-zinc-300">{o.orderId}</td>
                    <td className="px-4 py-3 text-xs text-zinc-400 font-mono">{o.email || '—'}</td>
                    <td className="px-4 py-3">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${
                        isChargeback
                          ? 'bg-red-950 text-red-300 border border-red-800'
                          : 'bg-amber-950 text-amber-300 border border-amber-800'
                      }`}>
                        {o.status || '—'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-zinc-200 font-semibold">{formatUsd(o.amountUsd)}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {isChargeback ? (
                        <span className="text-xs text-zinc-500">not clearable</span>
                      ) : isRefund && cleared ? (
                        <span className="text-xs text-zinc-500" title={formatDate(o.clearedAt)}>cleared</span>
                      ) : isRefund ? (
                        <button
                          onClick={() => clearRefundedOrder(o)}
                          disabled={busyKey === key}
                          className="text-xs text-red-400/80 hover:text-red-300 disabled:opacity-40"
                        >
                          {busyKey === key ? 'Clearing…' : 'Clear (benign refund)'}
                        </button>
                      ) : (
                        <span className="text-xs text-zinc-600">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      { }
      <div className="bg-zinc-900/40 border border-zinc-800 rounded-lg px-4 py-3 text-xs text-zinc-400">
        <span className="text-zinc-300 font-medium">Auto-lock</span> already case-freezes accounts on same-document KYC
        matches, chargebacks, shared-bank links, and detected card rings. Use{' '}
        <span className="text-zinc-300 font-medium">Lock all for review</span> below to freeze a cluster your team spots
        manually. Locked accounts appear in <span className="text-zinc-300 font-medium">Case-frozen</span> above, where{' '}
        <span className="text-zinc-300 font-medium">Unfreeze</span> is the reversal.
      </div>

      { }
      <Section
        title="Payout-rail rings"
        subtitle="≥2 different users cashing out to ONE bank account / Wise email — the decisive payout-collusion signal"
        count={data.payoutRailRings.length}
        empty={data.payoutRailRings.length === 0}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Destination</th>
                <th className="px-4 py-3 text-center font-semibold">Users</th>
                <th className="px-4 py-3 text-left font-semibold">Members</th>
                <th className="px-4 py-3 text-right font-semibold">Paid / Pending</th>
                <th className="px-4 py-3 text-left font-semibold">Label</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.payoutRailRings.map((ring) => {
                const id = `rail:${ring.fingerprint}`
                const open = !!expanded[id]
                const lockKey = `lock-${id}`
                const labelKey = `label-${ring.fingerprint}`
                const userIds = ring.members.map(m => m.userId).filter(Boolean)
                const shown = open ? ring.members : ring.members.slice(0, 4)
                const badge = ring.topStatus === 'paid'
                  ? 'bg-red-950 text-red-300 border-red-800'
                  : ring.topStatus === 'pending'
                    ? 'bg-amber-950 text-amber-300 border-amber-800'
                    : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                const cur = ring.label?.label
                const labelChip = cur === 'confirmed_fraud'
                  ? 'bg-red-500/15 text-red-200 border-red-400/40'
                  : cur === 'cleared'
                    ? 'bg-emerald-500/15 text-emerald-200 border-emerald-400/40'
                    : cur === 'watching'
                      ? 'bg-amber-500/15 text-amber-200 border-amber-400/40'
                      : 'bg-zinc-700/30 text-zinc-300 border-zinc-600/40'
                return (
                  <tr key={id} className="hover:bg-zinc-800/40 align-top">
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs text-zinc-200">{ring.maskedDest}</div>
                      <span className={`mt-1 inline-block text-[10px] px-1.5 py-0.5 rounded-full border ${badge}`}>
                        {ring.ringType} · {ring.topStatus}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className="text-xs px-2 py-0.5 rounded-full bg-red-950 text-red-300 border border-red-800">{ring.memberCount}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-300">
                      <div className="flex flex-col gap-1">
                        {shown.map(m => (
                          <div key={m.userId} className="flex items-center gap-2">
                            <button
                              onClick={() => investigate(m.email)}
                              title="Copy email to investigate"
                              className="text-zinc-400 hover:text-zinc-100"
                            >🔍</button>
                            <span className="font-mono">{m.email}</span>
                            <span className="text-zinc-500">{m.name || ''}</span>
                            {m.paidUsd > 0 && <span className="text-red-300">paid {formatUsd(m.paidUsd)}</span>}
                            {m.pendingUsd > 0 && <span className="text-amber-300">pending {formatUsd(m.pendingUsd)}</span>}
                          </div>
                        ))}
                      </div>
                      {ring.members.length > 4 && (
                        <button onClick={() => toggleExpand(id)} className="mt-1 text-[11px] text-zinc-400 hover:text-zinc-200">
                          {open ? 'Show less' : `Show all ${ring.members.length}`}
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap text-xs">
                      <div className="text-red-300">{formatUsd(ring.paidUsd)}</div>
                      <div className="text-amber-300">{formatUsd(ring.pendingUsd)}</div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {ring.label && (
                        <span className={`inline-block mb-1 text-[10px] px-1.5 py-0.5 rounded-full border ${labelChip}`} title={ring.label.note || ''}>
                          {ring.label.label.replace('_', ' ')}
                        </span>
                      )}
                      <select
                        value={cur || ''}
                        disabled={busyKey === labelKey}
                        onChange={(e) => { const v = e.target.value; if (v) labelRing(ring, v as FraudLabelValue) }}
                        className="block w-full bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-zinc-200 px-2 py-1 disabled:opacity-40"
                      >
                        <option value="">Set label…</option>
                        <option value="confirmed_fraud">Confirmed fraud</option>
                        <option value="watching">Watching</option>
                        <option value="needs_review">Needs review</option>
                        <option value="cleared">Cleared</option>
                      </select>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => lockForReview({
                          key: lockKey,
                          userIds,
                          reason: 'shared_bank_ring',
                          label: ring.maskedDest,
                        })}
                        disabled={busyKey === lockKey || userIds.length === 0}
                        title="Case-freeze every account on this destination (blocks payouts) and email them"
                        className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-400/40 text-red-200 hover:bg-red-500/25 disabled:opacity-40"
                      >
                        {busyKey === lockKey ? 'Locking…' : 'Lock ring for review'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      { }
      <Section
        title="Card rings"
        subtitle="one card (last4) used across many email accounts"
        count={data.cardRings.length}
        empty={data.cardRings.length === 0}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Last 4</th>
                <th className="px-4 py-3 text-left font-semibold">Brands</th>
                <th className="px-4 py-3 text-center font-semibold">Accounts</th>
                <th className="px-4 py-3 text-left font-semibold">Emails</th>
                <th className="px-4 py-3 text-right font-semibold">—</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.cardRings.map((c, i) => {
                const id = `ring:${c.last4}:${i}`
                const open = !!expanded[id]
                const lockKey = `lock-${id}`
                const lockableCount = (c.userIds?.length ?? 0)
                return (
                  <tr key={id} className="hover:bg-zinc-800/40 align-top">
                    <td className="px-4 py-3 font-mono text-zinc-200">•••• {c.last4}</td>
                    <td className="px-4 py-3 text-xs text-zinc-400">{c.brands?.length ? c.brands.join(', ') : '—'}</td>
                    <td className="px-4 py-3 text-center">
                      <span className="text-xs px-2 py-0.5 rounded-full bg-red-950 text-red-300 border border-red-800">{c.userCount}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-300">
                      {c.emails.length === 0 ? (
                        <span className="text-zinc-500">—</span>
                      ) : (
                        <>
                          <div className="flex flex-col gap-0.5 font-mono">
                            {(open ? c.emails : c.emails.slice(0, 3)).map(e => (
                              <span key={e}>{e}</span>
                            ))}
                          </div>
                          {c.emails.length > 3 && (
                            <button
                              onClick={() => toggleExpand(id)}
                              className="mt-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                            >
                              {open ? 'Show less' : `Show all ${c.emails.length}`}
                            </button>
                          )}
                        </>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => lockForReview({
                          key: lockKey,
                          userIds: c.userIds || [],
                          reason: 'card_ring',
                          label: `card •••• ${c.last4}`,
                        })}
                        disabled={busyKey === lockKey || lockableCount === 0}
                        title={lockableCount === 0 ? 'No registered user IDs on this card (guest checkouts)' : 'Case-freeze every account on this card and email them'}
                        className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-400/40 text-red-200 hover:bg-red-500/25 disabled:opacity-40"
                      >
                        {busyKey === lockKey ? 'Locking…' : 'Lock all for review'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      { }
      <Section
        title="KYC duplicate documents"
        subtitle={'one identity document reused across many accounts — a "Cleared" disposition is what stops the KYC worker re-freezing an adjudicated cluster'}
        count={data.kycDupClusters.length}
        empty={data.kycDupClusters.length === 0}
      >
        {!kycDupLabelsReadable && data.kycDupClusters.length > 0 && (
          <div className="px-4 py-2 bg-amber-950/30 border-b border-amber-800/40 text-xs text-amber-200">
            Dispositions could not be read — the labels below are UNKNOWN, not absent. A cluster may already
            carry a &quot;Cleared&quot; disposition that is suppressing the automatic freeze. Refresh before acting.
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Doc hash</th>
                <th className="px-4 py-3 text-left font-semibold">Last 4</th>
                <th className="px-4 py-3 text-center font-semibold">Accounts</th>
                <th className="px-4 py-3 text-left font-semibold">Users</th>
                <th className="px-4 py-3 text-left font-semibold">Disposition</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.kycDupClusters.map((c, i) => {
                const id = `kyc:${c.docHash}:${i}`
                const open = !!expanded[id]
                const shown = open ? c.users : c.users.slice(0, 3)
                const lockKey = `lock-${id}`
                const clusterUserIds = c.users.map(u => u.userId)
                const lockableCount = clusterUserIds.filter(Boolean).length
                const subjectKey = c.docHash ? kycDuplicateDocumentSubjectKey(c.docHash) : ''
                const labelKey = `kyclabel-${subjectKey}`

                const rawLabel = subjectKey ? kycDupLabels[subjectKey] : undefined
                const clusterLabel = rawLabel && rawLabel.subjectType === 'ring' ? rawLabel : null
                const cur = kycDupLabelsReadable ? clusterLabel?.label : undefined
                const labelChip = cur === 'confirmed_fraud'
                  ? 'bg-red-500/15 text-red-200 border-red-400/40'
                  : cur === 'cleared'
                    ? 'bg-emerald-500/15 text-emerald-200 border-emerald-400/40'
                    : cur === 'watching'
                      ? 'bg-amber-500/15 text-amber-200 border-amber-400/40'
                      : 'bg-zinc-700/30 text-zinc-300 border-zinc-600/40'
                return (
                  <tr key={id} className="hover:bg-zinc-800/40 align-top">
                    <td className="px-4 py-3 font-mono text-xs text-zinc-300" title={c.docHash}>{shortHash(c.docHash)}</td>
                    <td className="px-4 py-3 font-mono text-zinc-300">{c.last4 ? `•••• ${c.last4}` : '—'}</td>
                    <td className="px-4 py-3 text-center">
                      <span className="text-xs px-2 py-0.5 rounded-full bg-red-950 text-red-300 border border-red-800">{c.userCount}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-300">
                      {c.users.length === 0 ? (
                        <span className="text-zinc-500">—</span>
                      ) : (
                        <>
                          <div className="flex flex-col gap-0.5 font-mono">
                            {shown.map(u => (
                              <span key={u.userId}>{u.email}</span>
                            ))}
                          </div>
                          {c.users.length > 3 && (
                            <button
                              onClick={() => toggleExpand(id)}
                              className="mt-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                            >
                              {open ? 'Show less' : `Show all ${c.users.length}`}
                            </button>
                          )}
                        </>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {!kycDupLabelsReadable ? (
                        <span className="inline-block mb-1 text-[10px] px-1.5 py-0.5 rounded-full border bg-amber-500/15 text-amber-200 border-amber-400/40">
                          unknown
                        </span>
                      ) : cur ? (
                        <span
                          className={`inline-block mb-1 text-[10px] px-1.5 py-0.5 rounded-full border ${labelChip}`}
                          title={[
                            clusterLabel?.note || '',
                            clusterLabel?.actorId ? `by ${clusterLabel.actorId}` : '',
                            clusterLabel?.createdAt ? formatDate(clusterLabel.createdAt) : '',
                          ].filter(Boolean).join(' · ')}
                        >
                          {cur.replace('_', ' ')}
                        </span>
                      ) : (
                        <span className="inline-block mb-1 text-[10px] text-zinc-500">not adjudicated</span>
                      )}
                      <select
                        value={cur || ''}
                        disabled={busyKey === labelKey || !subjectKey}
                        onChange={(e) => { const v = e.target.value; if (v) labelKycDupCluster(c, v as FraudLabelValue) }}
                        title={
                          subjectKey
                            ? 'Records who adjudicated this document cluster. "Cleared" suppresses the automatic re-freeze; it does not unfreeze anyone already frozen.'
                            : 'No document hash on this cluster'
                        }
                        className="block w-full bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-zinc-200 px-2 py-1 disabled:opacity-40"
                      >
                        <option value="">Set disposition…</option>
                        <option value="confirmed_fraud">Confirmed fraud</option>
                        <option value="watching">Watching</option>
                        <option value="needs_review">Needs review</option>
                        <option value="cleared">Cleared (stops auto re-freeze)</option>
                      </select>
                      {cur === 'cleared' && (
                        <div className="mt-1 text-[10px] text-emerald-300/80">
                          auto re-freeze suppressed for this document
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => lockForReview({
                          key: lockKey,
                          userIds: clusterUserIds,
                          reason: 'kyc_duplicate_document',
                          label: `doc ${shortHash(c.docHash)}`,
                        })}
                        disabled={busyKey === lockKey || lockableCount === 0}
                        title={lockableCount === 0 ? 'No user IDs in this cluster' : 'Case-freeze every account on this document and email them'}
                        className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-400/40 text-red-200 hover:bg-red-500/25 disabled:opacity-40"
                      >
                        {busyKey === lockKey ? 'Locking…' : 'Lock all for review'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      { }
      <Section
        title="Chargeback disputes"
        subtitle="Mentom CSV — imported disputes"
        count={data.chargebacks.length}
        empty={data.chargebacks.length === 0}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-xs text-zinc-400 uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">Family ID</th>
                <th className="px-4 py-3 text-left font-semibold">Status</th>
                <th className="px-4 py-3 text-left font-semibold">Reason</th>
                <th className="px-4 py-3 text-right font-semibold">Amount</th>
                <th className="px-4 py-3 text-left font-semibold">Txn date</th>
                <th className="px-4 py-3 text-left font-semibold">Response due</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {data.chargebacks.map(cb => (
                <tr key={cb.familyId} className="hover:bg-zinc-800/40">
                  <td className="px-4 py-3 font-mono text-xs text-zinc-300">{cb.familyId}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300">{cb.caseStatus || '—'}</span>
                  </td>
                  <td className="px-4 py-3 text-zinc-300 max-w-xs">{cb.reasonDesc || '—'}</td>
                  <td className="px-4 py-3 text-right text-zinc-200 font-semibold">{formatUsd(cb.amountUsd)}</td>
                  <td className="px-4 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDay(cb.transactionDate)}</td>
                  <td className="px-4 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDay(cb.responseDueDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  )
}
