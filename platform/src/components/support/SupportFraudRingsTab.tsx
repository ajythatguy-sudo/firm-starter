'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Card, SectionTitle, Badge, Button, Table, Spinner, EmptyState, ErrorNote,
} from './SupportUI'

interface RingMember {
  userId: string
  email: string
  name: string | null
  awarenessFlagged: boolean
  purchaseBlocked: boolean
  caseFrozen: boolean
  chargebackLinked: boolean
}

interface Ring {
  ringId: string
  ringType: 'payout_destination' | 'card' | 'kyc_document'
  reason: string
  connectedUserCount: number
  members: RingMember[]
  chargebackConnectionCount: number
  reviewStatus: string | null
}

interface Summary {
  totalRings: number
  payoutDestinationRings: number
  cardRings: number
  kycDocumentRings: number
}

function reviewTone(status: string | null): 'error' | 'success' | 'warning' | 'neutral' {
  switch (status) {
    case 'confirmed_fraud': return 'error'
    case 'cleared': return 'success'
    case 'watching':
    case 'needs_review': return 'warning'
    default: return 'neutral'
  }
}

export default function SupportFraudRingsTab({ showToast }: { showToast: (t: 'success' | 'error', m: string) => void }) {
  const [rings, setRings] = useState<Ring[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [degraded, setDegraded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/support/fraud-rings', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Failed to load fraud rings')
      setRings(Array.isArray(data.rings) ? data.rings : [])
      setSummary(data.summary ?? null)
      setDegraded(data.degraded === true)
    } catch (err: any) {
      setError(err?.message || 'Failed to load fraud rings')
      showToast('error', err?.message || 'Failed to load fraud rings')
      setRings([])
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => { load() }, [load])

  return (
    <div className="space-y-6">
      <Card>
        <SectionTitle>Connected accounts</SectionTitle>
        <div className="flex flex-wrap items-center gap-4">
          {summary && (
            <div className="flex gap-4 text-xs text-zinc-400">
              <span>Total <strong className="text-white">{summary.totalRings}</strong></span>
              <span>Payout destination <strong className="text-white">{summary.payoutDestinationRings}</strong></span>
              <span>Card <strong className="text-white">{summary.cardRings}</strong></span>
              <span>KYC document <strong className="text-white">{summary.kycDocumentRings}</strong></span>
            </div>
          )}
          <Button onClick={load} disabled={loading} className="ml-auto">
            {loading ? 'Loading…' : 'Refresh'}
          </Button>
        </div>
        <p className="text-[11px] text-zinc-600 mt-2">
          Read-only. The instrument behind a ring — bank details, card numbers, document identifiers — is not part of
          this view. Locking, freezing, clearing and labelling are admin actions; escalate rather than act.
        </p>
      </Card>

      {error && <ErrorNote>{error}</ErrorNote>}
      {degraded && (
        <div className="text-[11px] text-amber-300/80">
          One or more ring sources failed to load. This list is incomplete — treat an empty section as unknown, not clear.
        </div>
      )}

      <Card>
        {loading ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : rings.length === 0 ? (
          <EmptyState>No connected-account rings found.</EmptyState>
        ) : (
          <Table head={['Reason', 'Connected users', 'Chargeback links', 'Review status', '']}>
            {rings.map(r => (
              <tr key={r.ringId} className="text-zinc-300 align-top">
                <td className="py-2 pr-4">{r.reason}</td>
                <td className="py-2 pr-4">
                  <div className="font-semibold text-white mb-1">{r.connectedUserCount}</div>
                  {open === r.ringId && (
                    <ul className="space-y-1.5 mt-2">
                      {r.members.map((m, i) => (
                        <li key={`${r.ringId}-${m.userId || m.email || i}`} className="text-[11px]">
                          <span className="text-zinc-200">{m.email}</span>
                          {m.name && <span className="text-zinc-500"> · {m.name}</span>}
                          <span className="ml-2 inline-flex gap-1 flex-wrap">
                            {m.awarenessFlagged && <Badge tone="warning">flagged</Badge>}
                            {m.purchaseBlocked && <Badge tone="error">blocked</Badge>}
                            {m.caseFrozen && <Badge tone="warning">frozen</Badge>}
                            {m.chargebackLinked && <Badge tone="error">chargeback</Badge>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="py-2 pr-4">
                  {r.chargebackConnectionCount > 0
                    ? <Badge tone="error">{r.chargebackConnectionCount}</Badge>
                    : <span className="text-zinc-600">0</span>}
                </td>
                <td className="py-2 pr-4">
                  {r.reviewStatus
                    ? <Badge tone={reviewTone(r.reviewStatus)}>{r.reviewStatus.replace(/_/g, ' ')}</Badge>
                    : <span className="text-zinc-600">unreviewed</span>}
                </td>
                <td className="py-2">
                  <Button onClick={() => setOpen(open === r.ringId ? null : r.ringId)}>
                    {open === r.ringId ? 'Hide members' : 'Show members'}
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  )
}
