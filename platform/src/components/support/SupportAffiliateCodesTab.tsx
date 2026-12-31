'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Card, SectionTitle, Badge, Button, TextInput, Field, Table,
  Spinner, EmptyState, ErrorNote, fmtDate,
} from './SupportUI'

interface CodeUsage { signups: number; payments: number }

interface AliasRow {
  code: string
  createdAt: string | null
  createdBy: string | null
  note: string | null
  usage: CodeUsage
}

interface AffiliateCodeView {
  affiliate: {
    userId: string
    email: string
    name: string | null
    isAffiliate: boolean
    affiliateStatus: string | null
  }
  primaryCode: string
  primaryUsage: CodeUsage
  aliases: AliasRow[]
  matchedAlias: string | null
}

interface DirectoryRow {
  userId: string
  email: string
  name: string
  primaryCode: string
  commissionRate: number | null
  enrolled: boolean
  createdAt: string | null
  aliasCount: number | null
  signups: number | null
  sales: number | null
}

type Toast = (type: 'success' | 'error', text: string) => void

const PAGE_SIZE = 25

function count(value: number | null): string {
  return value == null ? '—' : String(value)
}

function pct(rate: number | null): string {
  return rate == null ? '—' : `${(rate * 100).toFixed(1)}%`
}

export default function SupportAffiliateCodesTab({ showToast }: { showToast: Toast }) {

  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [dirRows, setDirRows] = useState<DirectoryRow[]>([])
  const [dirTotal, setDirTotal] = useState(0)
  const [dirLoading, setDirLoading] = useState(false)
  const [dirError, setDirError] = useState('')

  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState<AffiliateCodeView | null>(null)

  const [newCode, setNewCode] = useState('')
  const [reason, setReason] = useState('')
  const [pin, setPin] = useState('')
  const [retireOld, setRetireOld] = useState(false)
  const [busy, setBusy] = useState('')

  const [enrollEmail, setEnrollEmail] = useState('')
  const [enrollCode, setEnrollCode] = useState('')
  const [enrollRate, setEnrollRate] = useState('10')
  const [enrollReason, setEnrollReason] = useState('')
  const [enrollPin, setEnrollPin] = useState('')
  const [enrolling, setEnrolling] = useState(false)

  const lookup = useCallback(async (raw?: string) => {
    const q = (raw ?? query).trim()
    if (!q) return
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/support/affiliate-code?q=${encodeURIComponent(q)}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Lookup failed')
      setView(data)
    } catch (err: any) {
      setView(null)
      setError(err?.message || 'Lookup failed')
    } finally {
      setLoading(false)
    }
  }, [query])

  const loadDirectory = useCallback(async () => {
    setDirLoading(true)
    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) })
      if (appliedSearch) params.set('search', appliedSearch)
      const res = await fetch(`/api/support/affiliates?${params.toString()}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Directory failed to load')
      setDirRows(data.affiliates || [])
      setDirTotal(Number(data.total) || 0)
      setDirError('')
    } catch (err: any) {

      setDirRows([])
      setDirTotal(0)
      setDirError(err?.message || 'Directory failed to load')
      showToast('error', err?.message || 'Directory failed to load')
    } finally {
      setDirLoading(false)
    }
  }, [appliedSearch, offset, showToast])

  useEffect(() => { loadDirectory() }, [loadDirectory])

  const applySearch = useCallback(() => {
    setOffset(0)
    setAppliedSearch(search.trim())
  }, [search])

  const inspect = useCallback((email: string) => {
    setQuery(email)
    lookup(email)
  }, [lookup])

  const submit = useCallback(async (action: 'rename' | 'add_alias' | 'remove_alias', code: string) => {
    if (!view) return
    const clean = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (!clean) {
      showToast('error', 'A code is required.')
      return
    }
    if (!reason.trim() || !pin.trim()) {
      showToast('error', 'A reason and your grant PIN are both required.')
      return
    }

    const confirmText =
      action === 'rename'
        ? `Make ${clean} the PRIMARY code for ${view.affiliate.email}?\n\n`
          + (retireOld
            ? `⚠️ ${view.primaryCode} will NOT be preserved. Every published link using it stops attributing, and the code becomes claimable by another affiliate.`
            : `${view.primaryCode} will be kept as an alias, so existing links keep working.`)
        : action === 'add_alias'
          ? `Add ${clean} as an alias for ${view.affiliate.email}? It will resolve to ${view.primaryCode} at checkout.`
          : `Remove the alias ${clean}?\n\n⚠️ Any published link using it will stop attributing.`

    if (!confirm(confirmText)) return

    setBusy(action)
    try {
      const res = await fetch('/api/support/affiliate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          target: view.affiliate.email,
          code: clean,
          reason: reason.trim(),
          grantPin: pin.trim(),
          ...(action === 'rename' ? { keepOldAsAlias: !retireOld } : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Change failed')
      showToast('success', data.note || data.warning || 'Done')
      setNewCode('')
      setReason('')
      setPin('')
      setRetireOld(false)
      await lookup(view.affiliate.email)
      await loadDirectory()
    } catch (err: any) {
      showToast('error', err?.message || 'Change failed')
    } finally {
      setBusy('')
    }
  }, [view, reason, pin, retireOld, showToast, lookup, loadDirectory])

  const enroll = useCallback(async () => {
    const email = enrollEmail.trim().toLowerCase()
    const code = enrollCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')

    const rateBlank = enrollRate.trim() === ''
    const ratePct = rateBlank ? null : Number(enrollRate)

    if (!email.includes('@')) {
      showToast('error', "Enter the trader's account email.")
      return
    }
    if (!enrollReason.trim() || !enrollPin.trim()) {
      showToast('error', 'A reason and your grant PIN are both required.')
      return
    }

    if (ratePct !== null && (!Number.isFinite(ratePct) || ratePct <= 0 || ratePct > 50)) {
      showToast(
        'error',
        ratePct !== null && ratePct <= 0
          ? 'A 0% commission cannot be stored — it is read back as “no rate on file” and pays the 15% default instead. Enter a rate above 0, or leave it blank for the 10% standard.'
          : 'Commission must be above 0 and at most 50 percent.',
      )
      return
    }

    if (!confirm(
      `Make ${email} an affiliate?\n\n`
      + `Code: ${code || '(generated)'}\n`
      + `Commission: ${ratePct === null ? '10% (the standard rate)' : `${ratePct}%`} of every sale this code attributes.\n\n`
      + 'The code goes live at checkout immediately. Changing the commission percentage afterwards is admin-only, so check it now.',
    )) return

    setEnrolling(true)
    try {
      const res = await fetch('/api/support/affiliates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'enroll',
          email,
          code: code || null,
          commissionRate: ratePct === null ? null : ratePct / 100,
          reason: enrollReason.trim(),
          grantPin: enrollPin.trim(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Could not create the affiliate')
      showToast('success', data.note || `${data.primaryCode} created`)
      setEnrollEmail('')
      setEnrollCode('')
      setEnrollRate('10')
      setEnrollReason('')
      setEnrollPin('')
      await loadDirectory()
      await lookup(email)
    } catch (err: any) {
      showToast('error', err?.message || 'Could not create the affiliate')
    } finally {
      setEnrolling(false)
    }
  }, [enrollEmail, enrollCode, enrollRate, enrollReason, enrollPin, showToast, loadDirectory, lookup])

  const pageEnd = Math.min(offset + PAGE_SIZE, dirTotal)

  return (
    <div className="space-y-6">
      { }
      <Card>
        <SectionTitle>Active affiliates</SectionTitle>
        <div className="flex flex-wrap gap-2 mb-4">
          <TextInput
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') applySearch() }}
            placeholder="Filter by code, name or email — blank shows everyone"
            className="flex-1 min-w-[260px]"
          />
          <Button variant="primary" onClick={applySearch} disabled={dirLoading}>
            {dirLoading ? 'Loading…' : 'Filter'}
          </Button>
          {appliedSearch && (
            <Button onClick={() => { setSearch(''); setOffset(0); setAppliedSearch('') }} disabled={dirLoading}>
              Clear
            </Button>
          )}
        </div>

        {dirLoading && <div className="flex justify-center py-6"><Spinner /></div>}

        {!dirLoading && dirError && (
          <div className="text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3">
            <div className="mb-2">
              The affiliate list could not be read — <strong>this is not an empty list</strong>. {dirError}
            </div>
            <Button onClick={() => loadDirectory()}>Try again</Button>
          </div>
        )}

        {!dirLoading && !dirError && dirRows.length === 0 && (
          <EmptyState>
            {appliedSearch ? `No affiliate matches “${appliedSearch}”.` : 'No affiliates yet.'}
          </EmptyState>
        )}

        {!dirLoading && dirRows.length > 0 && (
          <>
            <Table head={['Code', 'Affiliate', 'Commission', 'Aliases', 'Signups', 'Sales', 'Joined', '']}>
              {dirRows.map(r => (
                <tr key={r.userId} className="text-zinc-300">
                  <td className="py-2 pr-4 font-mono text-white font-semibold">{r.primaryCode}</td>
                  <td className="py-2 pr-4">
                    <div className="text-zinc-200">{r.name}</div>
                    <div className="text-[10px] text-zinc-500 break-all">{r.email}</div>
                    {!r.enrolled && (
                      <div className="mt-1"><Badge tone="warning">flag not set</Badge></div>
                    )}
                  </td>
                  <td className="py-2 pr-4">{pct(r.commissionRate)}</td>
                  <td className="py-2 pr-4">{count(r.aliasCount)}</td>
                  <td className="py-2 pr-4">{count(r.signups)}</td>
                  <td className="py-2 pr-4">{count(r.sales)}</td>
                  <td className="py-2 pr-4 text-zinc-500">{fmtDate(r.createdAt)}</td>
                  <td className="py-2">
                    <Button onClick={() => inspect(r.email)} disabled={loading}>Inspect</Button>
                  </td>
                </tr>
              ))}
            </Table>

            <div className="flex items-center justify-between gap-3 mt-4">
              <span className="text-[11px] text-zinc-500">
                {offset + 1}–{pageEnd} of {dirTotal}
              </span>
              <div className="flex gap-2">
                <Button
                  onClick={() => setOffset(Math.max(offset - PAGE_SIZE, 0))}
                  disabled={dirLoading || offset === 0}
                >
                  Previous
                </Button>
                <Button
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  disabled={dirLoading || pageEnd >= dirTotal}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}

        <p className="text-[11px] text-zinc-600 mt-3 leading-relaxed">
          A dash means the count could not be read — treat it as unknown, not zero, before retiring a code.
          &ldquo;Flag not set&rdquo; means the row carries a code but not the affiliate flag; the code still resolves
          at checkout and commission is still owed on it.
        </p>
      </Card>

      { }
      <Card>
        <SectionTitle>Find an affiliate</SectionTitle>
        <div className="flex flex-wrap gap-2">
          <TextInput
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') lookup() }}
            placeholder="CAFX01 or affiliate@example.com"
            className="flex-1 min-w-[260px]"
          />
          <Button variant="primary" onClick={() => lookup()} disabled={loading || !query.trim()}>
            {loading ? 'Searching…' : 'Look up'}
          </Button>
        </div>
        <p className="text-[11px] text-zinc-600 mt-2">
          Searching by a retired code works here — it resolves to whoever owns it. The filter above matches live
          primary codes only. Every lookup and change is audit logged.
        </p>
      </Card>

      {error && <ErrorNote>{error}</ErrorNote>}
      {loading && <Card><div className="flex justify-center py-6"><Spinner /></div></Card>}

      {view && (
        <>
          <Card>
            <SectionTitle>Affiliate</SectionTitle>
            {view.matchedAlias && (
              <p className="text-[11px] text-sky-300/90 mb-3">
                You searched <code className="text-sky-200">{view.matchedAlias}</code> — that is a retired alias. This
                affiliate&rsquo;s live code is <strong className="text-white">{view.primaryCode}</strong>.
              </p>
            )}
            <div className="grid gap-x-8 md:grid-cols-2">
              <div>
                <Field label="Name" value={view.affiliate.name || '—'} />
                <Field label="Email" value={view.affiliate.email} />
                <Field label="User ID" value={<code className="text-zinc-400">{view.affiliate.userId}</code>} />
              </div>
              <div>
                <Field label="Primary code" value={
                  <span className="text-white font-semibold tracking-wide">{view.primaryCode}</span>
                } />
                <Field label="Status" value={
                  <Badge tone={view.affiliate.isAffiliate ? 'success' : 'warning'}>
                    {view.affiliate.affiliateStatus || (view.affiliate.isAffiliate ? 'active' : 'not an affiliate')}
                  </Badge>
                } />
                <Field label="Referred / sales on primary" value={
                  `${view.primaryUsage.signups} signups · ${view.primaryUsage.payments} sales`
                } />
              </div>
            </div>
          </Card>

          <Card>
            <SectionTitle>Codes</SectionTitle>
            <p className="text-[11px] text-zinc-500 mb-4 leading-relaxed">
              The <strong className="text-zinc-300">primary</strong> code is stamped on every new sale and is what
              commission is paid on. <strong className="text-zinc-300">Aliases</strong> resolve to the same affiliate at
              checkout — they exist so links already published under an old code keep attributing — but are never stored,
              so they can never orphan a commission.
            </p>
            <Table head={['Code', 'Role', 'Signups', 'Sales', 'Added', 'Added by', '']}>
              <tr className="text-zinc-300">
                <td className="py-2 pr-4 font-mono text-white font-semibold">{view.primaryCode}</td>
                <td className="py-2 pr-4"><Badge tone="success">primary</Badge></td>
                <td className="py-2 pr-4">{view.primaryUsage.signups}</td>
                <td className="py-2 pr-4">{view.primaryUsage.payments}</td>
                <td className="py-2 pr-4 text-zinc-600">—</td>
                <td className="py-2 pr-4 text-zinc-600">—</td>
                <td className="py-2" />
              </tr>
              {view.aliases.map(a => (
                <tr key={a.code} className="text-zinc-300">
                  <td className="py-2 pr-4 font-mono">{a.code}</td>
                  <td className="py-2 pr-4"><Badge tone="info">alias</Badge></td>
                  <td className="py-2 pr-4">{a.usage.signups}</td>
                  <td className="py-2 pr-4">{a.usage.payments}</td>
                  <td className="py-2 pr-4 text-zinc-500">{fmtDate(a.createdAt)}</td>
                  <td className="py-2 pr-4 text-zinc-500 text-[10px] max-w-[180px] break-all">{a.createdBy || '—'}</td>
                  <td className="py-2">
                    <Button onClick={() => submit('remove_alias', a.code)} disabled={busy !== ''}>
                      {busy === 'remove_alias' ? '…' : 'Remove'}
                    </Button>
                  </td>
                </tr>
              ))}
            </Table>
            {view.aliases.length === 0 && (
              <p className="text-[11px] text-zinc-600 mt-3">No aliases — only {view.primaryCode} resolves today.</p>
            )}
          </Card>

          <Card>
            <SectionTitle>Change a code (PIN required)</SectionTitle>
            <p className="text-[11px] text-zinc-600 mb-3">
              Requires your personal grant PIN — the change is recorded under the PIN holder&apos;s name. Commission
              rates and discount rates are not editable here; escalate to an admin for those.
            </p>

            <div className="grid gap-2 md:grid-cols-2 mb-3">
              <TextInput
                value={newCode}
                onChange={e => setNewCode(e.target.value.toUpperCase())}
                placeholder="New code, e.g. CAFX (3-20 letters/numbers)"
              />
              <TextInput
                value={reason}
                onChange={e => setReason(e.target.value)}
                placeholder="Reason (required — why is this changing?)"
              />
              <TextInput
                type="password"
                value={pin}
                onChange={e => setPin(e.target.value)}
                placeholder="Your personal grant PIN"
                autoComplete="off"
              />
            </div>

            <label className="flex items-start gap-2 mb-4 cursor-pointer">
              <input
                type="checkbox"
                checked={retireOld}
                onChange={e => setRetireOld(e.target.checked)}
                className="mt-0.5 accent-red-500"
              />
              <span className="text-[11px] text-zinc-400 leading-relaxed">
                Also <strong className="text-red-300">retire</strong> {view.primaryCode} completely (do not keep it as an
                alias).
                {retireOld && (
                  <span className="block text-red-300/90 mt-1">
                    ⚠️ Every published link using {view.primaryCode} will stop attributing, and the code becomes
                    claimable by another affiliate. Leave this unchecked unless the affiliate explicitly asked for it.
                  </span>
                )}
              </span>
            </label>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                onClick={() => submit('rename', newCode)}
                disabled={busy !== '' || !newCode.trim() || !reason.trim() || !pin.trim()}
              >
                {busy === 'rename' ? 'Renaming…' : `Make it the primary code`}
              </Button>
              <Button
                onClick={() => submit('add_alias', newCode)}
                disabled={busy !== '' || !newCode.trim() || !reason.trim() || !pin.trim()}
              >
                {busy === 'add_alias' ? 'Adding…' : 'Add as an extra alias'}
              </Button>
            </div>
            <p className="text-[11px] text-zinc-600 mt-3">
              <strong className="text-zinc-400">Make it the primary code</strong> — the affiliate starts using the new
              code and the old one keeps working (this is the usual answer).{' '}
              <strong className="text-zinc-400">Add as an extra alias</strong> — the primary stays as it is and the new
              code simply also resolves to them.
            </p>
          </Card>
        </>
      )}

      { }
      <Card>
        <SectionTitle>Create a new affiliate (PIN required)</SectionTitle>
        <p className="text-[11px] text-zinc-500 mb-4 leading-relaxed">
          The trader must already have an account on the site — this turns that account into an affiliate and claims
          their first code. Leave the code blank to generate one.{' '}
          <strong className="text-amber-300">
            The commission percentage is paid on every sale this code attributes, for as long as the code exists.
          </strong>{' '}
          Editing it later is admin-only, so set it correctly now — leave it blank for the 10% standard signup rate.
          A 0% code is not possible: every payout path reads a stored zero as &ldquo;no rate on file&rdquo; and pays
          the 15% default, so it would pay <em>more</em>, not less.
        </p>

        <div className="grid gap-2 md:grid-cols-2 mb-3">
          <TextInput
            value={enrollEmail}
            onChange={e => setEnrollEmail(e.target.value)}
            placeholder="Their account email (required)"
            autoComplete="off"
          />
          <TextInput
            value={enrollCode}
            onChange={e => setEnrollCode(e.target.value.toUpperCase())}
            placeholder="Code, e.g. CAFX (blank = generate one)"
          />
          <TextInput
            type="number"
            min={0.5}
            max={50}
            step={0.5}
            value={enrollRate}
            onChange={e => setEnrollRate(e.target.value)}
            placeholder="Commission % (above 0, up to 50 — blank = 10%)"
          />
          <TextInput
            value={enrollReason}
            onChange={e => setEnrollReason(e.target.value)}
            placeholder="Reason (required — who approved these terms?)"
          />
          <TextInput
            type="password"
            value={enrollPin}
            onChange={e => setEnrollPin(e.target.value)}
            placeholder="Your personal grant PIN"
            autoComplete="off"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            onClick={enroll}
            disabled={enrolling || !enrollEmail.trim() || !enrollReason.trim() || !enrollPin.trim()}
          >
            {enrolling ? 'Creating…' : `Create affiliate at ${enrollRate.trim() === '' ? '10' : enrollRate}%`}
          </Button>
          <span className="text-[11px] text-zinc-600">
            Recorded under your PIN holder name in the audit log.
          </span>
        </div>
      </Card>
    </div>
  )
}
