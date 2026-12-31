'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Card, SectionTitle, Badge, Button, TextInput, Table, Spinner,
  EmptyState, ErrorNote, fmtMoney,
} from './SupportUI'

interface SupportCase {
  familyId: string
  caseNumber: string | null
  caseStatus: string | null
  caseType: string | null
  reasonCode: string | null
  reasonDesc: string | null
  transactionDate: string | null
  chargebackDate: string | null
  responseDueDate: string | null
  matchedEmail: string | null
  caseAmountUsd: number
}

function dueTone(due: string | null): 'error' | 'warning' | 'neutral' {
  if (!due) return 'neutral'
  const d = new Date(due).getTime()
  if (Number.isNaN(d)) return 'neutral'
  const daysLeft = Math.floor((d - Date.now()) / 86_400_000)
  if (daysLeft < 0) return 'error'
  if (daysLeft <= 3) return 'warning'
  return 'neutral'
}

export default function SupportChargebacksTab({ showToast }: { showToast: (t: 'success' | 'error', m: string) => void }) {
  const [cases, setCases] = useState<SupportCase[]>([])
  const [statuses, setStatuses] = useState<string[]>([])
  const [status, setStatus] = useState('')

  const [email, setEmail] = useState('')
  const [appliedEmail, setAppliedEmail] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [truncated, setTruncated] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (status) params.set('status', status)
      if (appliedEmail) params.set('email', appliedEmail)
      const res = await fetch(`/api/support/chargebacks?${params}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Failed to load chargebacks')
      setCases(Array.isArray(data.cases) ? data.cases : [])
      setTruncated(data.truncated === true)

      setStatuses(Array.isArray(data.availableStatuses) ? data.availableStatuses : [])
    } catch (err: any) {
      setError(err?.message || 'Failed to load chargebacks')
      showToast('error', err?.message || 'Failed to load chargebacks')
      setCases([])
    } finally {
      setLoading(false)
    }
  }, [status, appliedEmail, showToast])

  useEffect(() => { load() }, [load])

  return (
    <div className="space-y-6">
      <Card>
        <SectionTitle>Dispute cases</SectionTitle>
        <div className="flex flex-wrap gap-2 items-center">
          <TextInput
            value={email}
            onChange={e => setEmail(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') setAppliedEmail(email.trim().toLowerCase()) }}
            placeholder="Customer email"
            className="flex-1 min-w-[240px]"
          />
          <select
            value={status}
            onChange={e => setStatus(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-200"
          >
            <option value="">All statuses</option>
            {statuses.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <Button onClick={() => setAppliedEmail(email.trim().toLowerCase())} disabled={loading}>
            {loading ? 'Loading…' : 'Search'}
          </Button>
        </div>
        <p className="text-[11px] text-zinc-600 mt-2">
          Read-only, case level. Card numbers, acquirer references and auth codes are not part of this view, and
          uploads, clawbacks and case actions are admin-only.
        </p>
      </Card>

      {error && <ErrorNote>{error}</ErrorNote>}
      {truncated && (
        <div className="text-[11px] text-amber-300/80">
          More cases matched than were shown. Search by the customer&rsquo;s email to narrow it.
        </div>
      )}

      <Card>
        {loading ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : cases.length === 0 ? (
          <EmptyState>No dispute cases match this search.</EmptyState>
        ) : (
          <Table head={['Case', 'Family ID', 'Customer', 'Status', 'Reason', 'Transaction', 'Response due', 'Amount']}>
            {cases.map(c => (
              <tr key={c.familyId} className="text-zinc-300">
                <td className="py-2 pr-4 font-mono text-[11px]">{c.caseNumber || '—'}</td>
                <td className="py-2 pr-4 font-mono text-[11px] text-zinc-500">{c.familyId}</td>
                <td className="py-2 pr-4">{c.matchedEmail || <span className="text-zinc-600">unmatched</span>}</td>
                <td className="py-2 pr-4">
                  {c.caseStatus || '—'}
                  {c.caseType && <div className="text-[10px] text-zinc-600">{c.caseType}</div>}
                </td>
                <td className="py-2 pr-4 max-w-[240px]">
                  <div>{c.reasonDesc || '—'}</div>
                  {c.reasonCode && <div className="text-[10px] text-zinc-600">{c.reasonCode}</div>}
                </td>
                <td className="py-2 pr-4">{c.transactionDate || '—'}</td>
                <td className="py-2 pr-4">
                  {c.responseDueDate
                    ? <Badge tone={dueTone(c.responseDueDate)}>{c.responseDueDate}</Badge>
                    : <span className="text-zinc-600">—</span>}
                </td>
                <td className="py-2 pr-4 font-semibold text-white">{fmtMoney(c.caseAmountUsd)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  )
}
