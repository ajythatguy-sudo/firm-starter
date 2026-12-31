'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useState, useCallback } from 'react'

interface BlockedRow {
  id: string
  email: string
  name: string
  purchaseBlockReason: string | null
  purchaseBlockedAt: string | null
  purchaseBlockedBy: string | null
  createdAt: string
}

interface LookupResult {
  id: string
  email: string
  name: string
  purchaseBlocked: boolean
  purchaseBlockReason: string | null
  purchaseBlockedAt: string | null
  createdAt: string
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

const DEFAULT_BLOCK_REASON = 'Chargeback dispute'
const DEFAULT_EMAIL_SUBJECT = `Important: Your ${BRAND.name} account`
const DEFAULT_EMAIL_MESSAGE = `We're reaching out because a chargeback was filed on a recent purchase made with your ${BRAND.name} account.

As a result, your account has been placed on hold and you will not be able to make new purchases.

If you believe this was filed in error, please reply to this email or contact ${BRAND.support} so we can sort it out.`

export default function PurchaseBlocksTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [rows, setRows] = useState<BlockedRow[]>([])
  const [loading, setLoading] = useState(false)

  const [lookupEmail, setLookupEmail] = useState('')
  const [lookup, setLookup] = useState<LookupResult | null>(null)
  const [lookupBusy, setLookupBusy] = useState(false)
  const [lookupAttempted, setLookupAttempted] = useState(false)

  const [reason, setReason] = useState(DEFAULT_BLOCK_REASON)
  const [notifyEmail, setNotifyEmail] = useState(true)
  const [emailSubject, setEmailSubject] = useState(DEFAULT_EMAIL_SUBJECT)
  const [emailMessage, setEmailMessage] = useState(DEFAULT_EMAIL_MESSAGE)
  const [blocking, setBlocking] = useState(false)
  const [banning, setBanning] = useState(false)

  const [emailingUser, setEmailingUser] = useState<BlockedRow | null>(null)
  const [emailOnlySubject, setEmailOnlySubject] = useState(DEFAULT_EMAIL_SUBJECT)
  const [emailOnlyMessage, setEmailOnlyMessage] = useState(DEFAULT_EMAIL_MESSAGE)
  const [emailOnlyBusy, setEmailOnlyBusy] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/admin/purchase-blocks', { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Load failed')
      setRows(Array.isArray(j.blocked) ? j.blocked : [])
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to load blocks')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    refresh()
  }, [refresh])

  async function doLookup() {
    const email = lookupEmail.trim().toLowerCase()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast('error', 'Enter a valid email')
      return
    }
    setLookupBusy(true)
    setLookupAttempted(true)
    try {
      const r = await fetch(`/api/admin/purchase-blocks?lookup=${encodeURIComponent(email)}`, { cache: 'no-store' })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Lookup failed')
      setLookup(j.lookup || null)
    } catch (err: any) {
      showToast('error', err?.message || 'Lookup failed')
      setLookup(null)
    } finally {
      setLookupBusy(false)
    }
  }

  async function blockUser() {
    if (!lookup) return
    if (!reason.trim()) {
      showToast('error', 'Reason is required')
      return
    }
    setBlocking(true)
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(lookup.id)}/purchase-block`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: reason.trim(),
          notifyEmail,
          emailSubject: emailSubject.trim() || DEFAULT_EMAIL_SUBJECT,
          emailMessage: emailMessage.trim() || DEFAULT_EMAIL_MESSAGE,
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Block failed')
      showToast(
        'success',
        notifyEmail
          ? j.emailSent
            ? `${lookup.email} blocked + email sent`
            : `${lookup.email} blocked (email failed: ${j.emailError || 'unknown'})`
          : `${lookup.email} blocked`,
      )
      setLookup(null)
      setLookupEmail('')
      setLookupAttempted(false)
      setReason(DEFAULT_BLOCK_REASON)
      setEmailSubject(DEFAULT_EMAIL_SUBJECT)
      setEmailMessage(DEFAULT_EMAIL_MESSAGE)
      await refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Block failed')
    } finally {
      setBlocking(false)
    }
  }

  async function chargebackBan() {
    if (!lookup) return
    if (!confirm(
      `CHARGEBACK BAN ${lookup.email}?\n\nThis immediately:\n` +
      `• blocks all purchases\n` +
      `• auto-denies every payout (submit + pipeline + propose)\n` +
      `• DISABLES all their trading accounts on Volumetrica (open positions force-closed)\n\n` +
      `Reversal is manual (unblock + re-enable each account). Continue?`,
    )) return
    setBanning(true)
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(lookup.id)}/chargeback-ban`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Chargeback ban failed')
      const volNote = j.volFailureCount > 0
        ? ` — ${j.volFailureCount} Vol disable(s) FAILED, re-run to retry`
        : ''
      showToast(
        j.volFailureCount > 0 ? 'error' : 'success',
        `${lookup.email} banned: ${j.frozen.length} account(s) frozen${volNote}`,
      )
      if (j.volFailureCount === 0) {
        setLookup(null)
        setLookupEmail('')
        setLookupAttempted(false)
        setReason(DEFAULT_BLOCK_REASON)
      }
      await refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Chargeback ban failed')
    } finally {
      setBanning(false)
    }
  }

  async function unblock(row: BlockedRow) {
    if (!confirm(`Unblock ${row.email}? They will be able to purchase again immediately.`)) return
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(row.id)}/purchase-block`, {
        method: 'DELETE',
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Unblock failed')
      showToast('success', `${row.email} unblocked`)
      await refresh()
    } catch (err: any) {
      showToast('error', err?.message || 'Unblock failed')
    }
  }

  async function sendEmailOnly() {
    if (!emailingUser) return
    if (!emailOnlySubject.trim() || !emailOnlyMessage.trim()) {
      showToast('error', 'Subject and message are required')
      return
    }
    setEmailOnlyBusy(true)
    try {
      const r = await fetch(`/api/admin/users/${encodeURIComponent(emailingUser.id)}/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: emailOnlySubject.trim(),
          message: emailOnlyMessage.trim(),
        }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Email failed')
      showToast('success', `Email sent to ${emailingUser.email}`)
      setEmailingUser(null)
    } catch (err: any) {
      showToast('error', err?.message || 'Email failed')
    } finally {
      setEmailOnlyBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Purchase blocks</h2>
        <p className="text-xs text-zinc-500 mt-0.5">
          Block a user (typically a chargeback offender) from buying new accounts. Optionally send them an email explaining why. Blocks take effect immediately at <span className="font-mono text-zinc-400">/api/checkout</span>.
        </p>
      </div>

      { }
      <div className="bg-zinc-900/40 border border-zinc-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-semibold text-white">Block a user</h3>
          {lookup && (
            <button
              onClick={() => { setLookup(null); setLookupEmail(''); setLookupAttempted(false) }}
              className="text-xs text-zinc-400 hover:text-zinc-200"
            >
              Cancel
            </button>
          )}
        </div>

        {!lookup && (
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="email"
              value={lookupEmail}
              onChange={e => setLookupEmail(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') doLookup() }}
              placeholder="user@example.com"
              className="flex-1 px-3 py-2 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-red-500/50"
            />
            <button
              onClick={doLookup}
              disabled={lookupBusy || !lookupEmail.trim()}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-red-500/15 border border-red-400/40 text-red-200 hover:bg-red-500/25 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {lookupBusy ? 'Looking up…' : 'Look up'}
            </button>
          </div>
        )}

        {lookupAttempted && !lookup && !lookupBusy && (
          <div className="text-xs text-amber-300/80">
            No user with that email. They may have purchased as a guest under a different address.
          </div>
        )}

        {lookup && (
          <div className="space-y-4">
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-sm">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="text-zinc-100 font-medium">{lookup.name || '(no name)'}</div>
                  <div className="text-xs text-zinc-400 font-mono">{lookup.email}</div>
                  <div className="text-xs text-zinc-500 mt-0.5">Signed up {formatDate(lookup.createdAt)}</div>
                </div>
                {lookup.purchaseBlocked && (
                  <span className="px-2 py-0.5 text-xs rounded bg-red-500/20 border border-red-400/40 text-red-200">
                    Already blocked
                  </span>
                )}
              </div>
              {lookup.purchaseBlocked && (
                <div className="mt-2 text-xs text-zinc-400">
                  Current reason: <span className="text-zinc-300">{lookup.purchaseBlockReason || '—'}</span> ({formatDate(lookup.purchaseBlockedAt)})
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Reason (shown only to admins)</label>
              <input
                type="text"
                value={reason}
                onChange={e => setReason(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-zinc-100 focus:outline-none focus:border-red-500/50"
              />
            </div>

            <div>
              <label className="flex items-center gap-2 text-xs text-zinc-300 select-none">
                <input
                  type="checkbox"
                  checked={notifyEmail}
                  onChange={e => setNotifyEmail(e.target.checked)}
                  className="rounded border-zinc-600 bg-zinc-800"
                />
                Send the user an email when blocked
              </label>
            </div>

            {notifyEmail && (
              <div className="space-y-2 border-l-2 border-red-500/30 pl-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">Email subject</label>
                  <input
                    type="text"
                    value={emailSubject}
                    onChange={e => setEmailSubject(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-zinc-100 focus:outline-none focus:border-red-500/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1">Email body</label>
                  <textarea
                    value={emailMessage}
                    onChange={e => setEmailMessage(e.target.value)}
                    rows={7}
                    className="w-full px-3 py-2 text-sm bg-zinc-900 border border-zinc-700 rounded-lg text-zinc-100 focus:outline-none focus:border-red-500/50 font-mono"
                  />
                  <div className="text-xs text-zinc-500 mt-1">
                    Blank lines become paragraph breaks. Greeting (“Hey {`{name}`},”) and the support footer are added automatically.
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 flex-wrap">
              <button
                onClick={chargebackBan}
                disabled={banning || blocking}
                title="Purchase block + auto-deny payouts + disable ALL their trading accounts on Volumetrica (open positions force-closed)"
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-red-950 hover:bg-red-900 text-red-200 border border-red-500/60 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {banning ? 'Banning…' : 'Chargeback ban — freeze everything'}
              </button>
              <button
                onClick={blockUser}
                disabled={blocking || banning || !reason.trim()}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-red-500 hover:bg-red-600 text-white disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {blocking
                  ? 'Blocking…'
                  : lookup.purchaseBlocked
                    ? 'Update block'
                    : notifyEmail ? 'Block + send email' : 'Block'}
              </button>
            </div>
          </div>
        )}
      </div>

      { }
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-white">Currently blocked ({rows.length})</h3>
          <button
            onClick={refresh}
            disabled={loading}
            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 disabled:opacity-50"
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>

        {rows.length === 0 ? (
          <div className="text-center py-12 bg-zinc-900/40 border border-zinc-800 rounded-xl text-zinc-500 text-sm">
            {loading ? 'Loading…' : 'No users are currently blocked from purchasing.'}
          </div>
        ) : (
          <div className="overflow-x-auto bg-zinc-900/40 border border-zinc-800 rounded-xl">
            <table className="w-full text-sm">
              <thead className="text-xs uppercase tracking-wider text-zinc-500 bg-zinc-900/60">
                <tr>
                  <th className="text-left px-3 py-2.5 font-medium">User</th>
                  <th className="text-left px-3 py-2.5 font-medium">Reason</th>
                  <th className="text-left px-3 py-2.5 font-medium">Blocked</th>
                  <th className="text-right px-3 py-2.5 font-medium">—</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {rows.map(r => (
                  <tr key={r.id} className="hover:bg-zinc-800/30">
                    <td className="px-3 py-3">
                      <div className="text-zinc-100">{r.name || '(no name)'}</div>
                      <div className="text-xs text-zinc-400 font-mono">{r.email}</div>
                    </td>
                    <td className="px-3 py-3 text-zinc-300 max-w-xs">{r.purchaseBlockReason || '—'}</td>
                    <td className="px-3 py-3 text-xs text-zinc-400 whitespace-nowrap">{formatDate(r.purchaseBlockedAt)}</td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      <button
                        onClick={() => {
                          setEmailingUser(r)
                          setEmailOnlySubject(DEFAULT_EMAIL_SUBJECT)
                          setEmailOnlyMessage(DEFAULT_EMAIL_MESSAGE)
                        }}
                        className="text-xs text-zinc-300 hover:text-white mr-3"
                      >
                        Email
                      </button>
                      <button
                        onClick={() => unblock(r)}
                        className="text-xs text-red-400/80 hover:text-red-300"
                      >
                        Unblock
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      { }
      {emailingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 max-w-lg w-full space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Email {emailingUser.email}</h3>
              <p className="text-xs text-zinc-500 mt-0.5">{emailingUser.name}</p>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Subject</label>
              <input
                type="text"
                value={emailOnlySubject}
                onChange={e => setEmailOnlySubject(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-zinc-950 border border-zinc-700 rounded-lg text-zinc-100 focus:outline-none focus:border-red-500/50"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Message</label>
              <textarea
                value={emailOnlyMessage}
                onChange={e => setEmailOnlyMessage(e.target.value)}
                rows={8}
                className="w-full px-3 py-2 text-sm bg-zinc-950 border border-zinc-700 rounded-lg text-zinc-100 focus:outline-none focus:border-red-500/50 font-mono"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setEmailingUser(null)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700"
              >
                Cancel
              </button>
              <button
                onClick={sendEmailOnly}
                disabled={emailOnlyBusy || !emailOnlySubject.trim() || !emailOnlyMessage.trim()}
                className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-red-500 hover:bg-red-600 text-white disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {emailOnlyBusy ? 'Sending…' : 'Send email'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
