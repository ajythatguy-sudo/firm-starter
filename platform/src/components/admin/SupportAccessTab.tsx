'use client'

import { BRAND } from '@/config/brand'

import { useCallback, useEffect, useState } from 'react'

interface StaffRow {
  userId: string
  email: string
  name: string
  staffRole: string
  grantedBy: string | null
  grantedAt: string | null
}

interface AuditRow {
  id: string
  actorEmail: string | null
  actorRole: string | null
  action: string
  targetEmail: string | null
  result: string
  failureReason: string | null
  detail: string | null
  createdAt: string | null
}

function fmt(value: string | null): string {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toISOString().replace('T', ' ').slice(0, 16)
}

export default function SupportAccessTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [staff, setStaff] = useState<StaffRow[]>([])
  const [audit, setAudit] = useState<AuditRow[]>([])
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/admin/support-access', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Load failed')
      setStaff(Array.isArray(data.staff) ? data.staff : [])
      setAudit(Array.isArray(data.audit) ? data.audit : [])
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load support access')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => { refresh() }, [refresh])

  const grant = useCallback(async () => {
    const target = email.trim().toLowerCase()
    if (!target) return
    setBusy('grant')
    try {
      const res = await fetch('/api/admin/support-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: target }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Grant failed')
      showToast('success', data.message)
      setEmail('')
      await refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Grant failed')
    } finally {
      setBusy('')
    }
  }, [email, refresh, showToast])

  const revoke = useCallback(async (row: StaffRow) => {
    if (!confirm(`Revoke support access for ${row.email}? It stops working on their very next request.`)) return
    setBusy(row.userId)
    try {
      const res = await fetch('/api/admin/support-access', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: row.userId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Revoke failed')
      showToast('success', data.message)
      await refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Revoke failed')
    } finally {
      setBusy('')
    }
  }, [refresh, showToast])

  return (
    <div className="space-y-6">
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5">
        <h2 className="flex items-center gap-2.5 text-[13px] font-semibold uppercase tracking-[0.14em] text-zinc-300 mb-4">
          <span className="w-1 h-4 rounded-full bg-gradient-to-b from-red-500 to-red-700" />
          Grant support access
        </h2>
        <div className="flex flex-wrap gap-2">
          <input
            value={email}
            onChange={e => setEmail(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') grant() }}
            placeholder="existing-user@example.com"
            className="flex-1 min-w-[280px] bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-red-500/60"
          />
          <button
            onClick={grant}
            disabled={busy === 'grant' || !email.trim()}
            className="px-3 py-2 rounded-lg text-xs font-semibold border transition-all bg-red-500/15 text-red-300 hover:bg-red-500/25 border-red-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy === 'grant' ? 'Granting…' : 'Grant support role'}
          </button>
        </div>
        <p className="text-[11px] text-zinc-500 mt-3">
          The email must already belong to a registered {BRAND.name} account — there is no invitation flow in this version.
          Support staff get the read-mostly <code className="text-zinc-400">/support</code> portal only: they never
          reach <code className="text-zinc-400">/admin</code>, any <code className="text-zinc-400">/api/admin/**</code>{' '}
          endpoint, or any money movement. Full admins already have this access implicitly.
        </p>
      </div>

      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5">
        <h2 className="flex items-center gap-2.5 text-[13px] font-semibold uppercase tracking-[0.14em] text-zinc-300 mb-4">
          <span className="w-1 h-4 rounded-full bg-gradient-to-b from-red-500 to-red-700" />
          Authorized support staff ({staff.length})
        </h2>
        {loading ? (
          <div className="text-sm text-zinc-500 py-6 text-center">Loading…</div>
        ) : staff.length === 0 ? (
          <div className="text-sm text-zinc-500 py-6 text-center">No support seats granted.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-zinc-500 border-b border-zinc-800">
                  <th className="py-2 pr-4 font-medium">Email</th>
                  <th className="py-2 pr-4 font-medium">Name</th>
                  <th className="py-2 pr-4 font-medium">Role</th>
                  <th className="py-2 pr-4 font-medium">Granted by</th>
                  <th className="py-2 pr-4 font-medium">Granted at</th>
                  <th className="py-2 font-medium"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {staff.map(row => (
                  <tr key={row.userId} className="text-zinc-300">
                    <td className="py-2 pr-4">{row.email}</td>
                    <td className="py-2 pr-4">{row.name}</td>
                    <td className="py-2 pr-4">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border bg-sky-500/15 text-sky-300 border-sky-500/30">
                        {row.staffRole}
                      </span>
                    </td>
                    <td className="py-2 pr-4 text-zinc-400">{row.grantedBy || '—'}</td>
                    <td className="py-2 pr-4 text-zinc-400">{fmt(row.grantedAt)}</td>
                    <td className="py-2">
                      <button
                        onClick={() => revoke(row)}
                        disabled={busy === row.userId}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all bg-red-500/15 text-red-300 hover:bg-red-500/25 border-red-500/30 disabled:opacity-40"
                      >
                        {busy === row.userId ? 'Revoking…' : 'Revoke'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5">
        <h2 className="flex items-center gap-2.5 text-[13px] font-semibold uppercase tracking-[0.14em] text-zinc-300 mb-4">
          <span className="w-1 h-4 rounded-full bg-gradient-to-b from-red-500 to-red-700" />
          Support audit log
        </h2>
        {audit.length === 0 ? (
          <div className="text-sm text-zinc-500 py-6 text-center">Nothing recorded yet.</div>
        ) : (
          <div className="overflow-x-auto max-h-[480px]">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-zinc-800">
                <tr className="text-left text-zinc-500 border-b border-zinc-800">
                  <th className="py-2 pr-4 font-medium">When</th>
                  <th className="py-2 pr-4 font-medium">Actor</th>
                  <th className="py-2 pr-4 font-medium">Action</th>
                  <th className="py-2 pr-4 font-medium">Target</th>
                  <th className="py-2 pr-4 font-medium">Result</th>
                  <th className="py-2 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {audit.map(row => (
                  <tr key={row.id} className="text-zinc-300">
                    <td className="py-2 pr-4 text-zinc-500 whitespace-nowrap">{fmt(row.createdAt)}</td>
                    <td className="py-2 pr-4">
                      {row.actorEmail || '—'}
                      {row.actorRole && <span className="text-zinc-600"> ({row.actorRole})</span>}
                    </td>
                    <td className="py-2 pr-4 font-mono text-[11px]">{row.action}</td>
                    <td className="py-2 pr-4">{row.targetEmail || '—'}</td>
                    <td className="py-2 pr-4">
                      <span className={row.result === 'success' ? 'text-emerald-300' : 'text-red-300'}>
                        {row.result}
                      </span>
                    </td>
                    <td className="py-2 text-zinc-500">{row.failureReason || row.detail || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[11px] text-zinc-600 mt-3">
          Records grants, revocations, support searches and credential/activation resends. Bank information,
          passwords, tokens and raw payment details are never written here.
        </p>
      </div>
    </div>
  )
}
