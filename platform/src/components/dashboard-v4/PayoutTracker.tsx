'use client'

import { BRAND } from '@/config/brand'
import { useState } from 'react'
import { derivePayoutStage, PAYOUT_STAGES } from '@/lib/payoutStages'
import { PAYOUT_RULES } from '@/lib/accountRules'

const EMERALD = '#10b981'
const BLUE = '#3b82f6'
const CRIMSON = '#ef4444'
const DIM = '#8b8b93'
const LINE = 'rgba(255,255,255,0.12)'

interface PayoutEventLite {
  id: string
  stage: string | null
  message: string | null
  createdAt: string
  eventType: string
  actorKind?: string
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export default function PayoutTracker({
  payout,
  onVerify,
}: {
  payout: {
    id: string
    status?: string | null
    mercurySendStatus?: string | null
    wiseSendStatus?: string | null
    resolutionState?: 'system_correction' | null

    denialMessage?: string | null

    slaDueAt?: string | null
  }
  onVerify?: () => void
}) {

  const d = derivePayoutStage({
    ...payout,
    status: payout.resolutionState === 'system_correction'
      ? 'pending'
      : payout.status,
  })

  const dueDate = fmtDate(payout.slaDueAt)
  const stageNote = d.rejected || payout.resolutionState === 'system_correction'
    ? null
    : d.currentKey === 'approved' || d.currentKey === 'processing'
      ? (dueDate
          ? `Expected by ${dueDate} — up to ${PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS} business days from approval.`
          : `Payments are sent within ${PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS} business days of approval.`)
      : d.currentIndex <= 2
        ? `Still in review — no payment date yet. The ${PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS}-business-day payment window starts the day your payout is approved.`
        : null
  const [showActivity, setShowActivity] = useState(false)
  const [events, setEvents] = useState<PayoutEventLite[] | null>(null)
  const [loadingEvents, setLoadingEvents] = useState(false)
  const [eventsError, setEventsError] = useState(false)

  async function loadEvents() {
    if (events || loadingEvents) return
    setLoadingEvents(true)
    setEventsError(false)
    try {
      const r = await fetch(`/api/payouts/${encodeURIComponent(payout.id)}/events`, { cache: 'no-store' })
      if (r.ok) {
        const j = await r.json()
        setEvents(Array.isArray(j?.events) ? j.events : [])
      } else {

        setEventsError(true)
      }
    } catch {
      setEventsError(true)
    } finally {
      setLoadingEvents(false)
    }
  }

  function toggleActivity() {
    const next = !showActivity
    setShowActivity(next)
    if (next) void loadEvents()
  }

  return (
    <div style={{ marginTop: 10 }}>
      { }
      <div
        role="list"
        aria-label="Payout progress"
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 0,
          overflowX: 'auto',
          paddingBottom: 4,
        }}
      >
        {PAYOUT_STAGES.map((s, i) => {
          const node = d.nodes[i]
          const isComplete = node.state === 'complete'
          const isCurrent = node.state === 'current' && !d.rejected
          const dotColor = d.rejected
            ? 'rgba(255,255,255,0.14)'
            : isComplete
              ? EMERALD
              : isCurrent
                ? BLUE
                : 'rgba(255,255,255,0.14)'
          const labelColor = d.rejected
            ? DIM
            : isComplete || isCurrent
              ? '#e8e8ea'
              : DIM

          const leftFilled = !d.rejected && i < d.currentIndex
          const rightFilled = !d.rejected && i < d.currentIndex - 1
          return (
            <div
              key={s.key}
              role="listitem"
              aria-current={isCurrent ? 'step' : undefined}
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: '1 1 0', minWidth: 68 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                { }
                <div style={{ height: 2, flex: 1, background: i === 0 ? 'transparent' : (leftFilled ? EMERALD : LINE) }} />
                <div
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    background: isComplete ? dotColor : 'transparent',
                    border: `2px solid ${dotColor}`,
                    color: isComplete ? '#04120c' : isCurrent ? BLUE : DIM,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 12,
                    fontWeight: 800,
                    flexShrink: 0,
                    boxShadow: isCurrent ? `0 0 0 4px rgba(59,130,246,0.18)` : 'none',
                  }}
                >
                  {isComplete ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  ) : (
                    s.index
                  )}
                </div>
                { }
                <div
                  style={{
                    height: 2,
                    flex: 1,
                    background: i === PAYOUT_STAGES.length - 1 ? 'transparent' : (rightFilled ? EMERALD : LINE),
                  }}
                />
              </div>
              <span
                style={{
                  marginTop: 6,
                  fontSize: 11,
                  fontWeight: isCurrent ? 700 : 500,
                  color: labelColor,
                  textAlign: 'center',
                  lineHeight: 1.2,
                }}
              >
                {s.label}
              </span>
            </div>
          )
        })}
      </div>

      { }
      {d.rejected && (
        <div
          style={{
            marginTop: 10,
            padding: '8px 12px',
            borderRadius: 8,
            background: 'rgba(239,68,68,0.10)',
            border: `1px solid rgba(239,68,68,0.35)`,
            color: '#ffb4b4',
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          {

 }
          {payout.denialMessage && (
            <div style={{ marginBottom: 6, fontWeight: 700, lineHeight: 1.45 }}>
              {payout.denialMessage}
            </div>
          )}
          <div style={{ fontWeight: 600 }}>
            Not approved. You can request again next cycle once the rule is cleared. If you think this is a mistake, contact support.
          </div>
        </div>
      )}

      { }
      {stageNote && (
        <div style={{ marginTop: 8, fontSize: 12, color: DIM }}>{stageNote}</div>
      )}

      { }
      {!d.rejected && d.substatus && (
        <div style={{ marginTop: 8, fontSize: 12, color: DIM }}>{d.substatus}</div>
      )}

      {payout.resolutionState === 'system_correction' && (
        <div
          style={{
            marginTop: 10,
            padding: '8px 12px',
            borderRadius: 8,
            background: 'rgba(59,130,246,0.10)',
            border: '1px solid rgba(59,130,246,0.35)',
            color: '#b9d4ff',
            fontSize: 12.5,
          }}
        >
          We found a legacy {BRAND.name} data record that cannot be reconstructed
          from the post-request account state. This is not a rule violation or
          denial, and no compliance sign-off is waiting. Your request is
          preserved for corrective resolution.
        </div>
      )}

      { }
      {d.needsKyc && (
        <div
          style={{
            marginTop: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '8px 12px',
            borderRadius: 8,
            background: 'rgba(245,158,11,0.10)',
            border: '1px solid rgba(245,158,11,0.35)',
          }}
        >
          <span style={{ fontSize: 12.5, color: '#f6c667' }}>
            Verify your identity to keep this payout moving.
          </span>
          {onVerify && (
            <button
              type="button"
              onClick={onVerify}
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: '#04120c',
                background: '#f59e0b',
                border: 'none',
                borderRadius: 7,
                padding: '5px 10px',
                cursor: 'pointer',
              }}
            >
              Verify identity
            </button>
          )}
        </div>
      )}

      { }
      <button
        type="button"
        onClick={toggleActivity}
        style={{
          marginTop: 10,
          fontSize: 11.5,
          fontWeight: 600,
          color: DIM,
          background: 'transparent',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        {showActivity ? '▾' : '▸'} {showActivity ? 'Hide activity' : 'Show activity'}
      </button>

      {showActivity && (
        <div style={{ marginTop: 8, borderLeft: `2px solid ${LINE}`, paddingLeft: 12 }}>
          {loadingEvents ? (
            <div style={{ fontSize: 12, color: DIM }}>Loading…</div>
          ) : eventsError ? (
            <button
              type="button"
              onClick={() => void loadEvents()}
              style={{ fontSize: 12, color: DIM, background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}
            >
              Couldn’t load activity. Tap to retry.
            </button>
          ) : !events || events.length === 0 ? (
            <div style={{ fontSize: 12, color: DIM }}>No activity yet.</div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {events.map((e) => (
                <li key={e.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 12.5, color: '#d6d6db' }}>{e.message || e.eventType}</span>
                  <span style={{ fontSize: 10.5, color: DIM, fontVariantNumeric: 'tabular-nums' }}>
                    {fmtDateTime(e.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
