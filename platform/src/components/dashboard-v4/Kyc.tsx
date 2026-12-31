'use client'

import { BRAND } from '@/config/brand'
import { useState } from 'react'
import { Icon } from './icons'
import { useIsLive } from './live/V4Mode'
import { useLiveKyc } from './live/hooks'
import { initiateKyc } from './live/fetchers'

type KycStatus = 'unverified' | 'pending' | 'in_review' | 'verified'

const STATUS_META: Record<KycStatus, { label: string; tone: 'crimson' | 'neutral' | 'emerald'; sub: string }> = {
  unverified: { label: 'Not verified', tone: 'crimson', sub: 'Verify your identity to unlock payouts.' },

  pending: { label: 'In progress', tone: 'neutral', sub: 'Your verification is not finished yet. Continue below — or if you emailed documents to support, our team is reviewing them.' },
  in_review: { label: 'In review', tone: 'neutral', sub: 'We are reviewing your documents. This usually takes a few minutes.' },
  verified: { label: 'Verified', tone: 'emerald', sub: 'Your identity is verified. You are clear to request payouts.' },
}

const STEPS = [
  { title: 'Government ID', body: 'A clear photo of a valid passport, driver license, or national ID card.' },
  { title: 'Selfie check', body: 'A quick liveness selfie to match your face to your document.' },
]

function mapLiveStatus(kyc: { idenfyVerified?: boolean; kycStatus?: string | null } | null | undefined): KycStatus {
  if (kyc?.idenfyVerified === true) return 'verified'
  if (kyc?.kycStatus === 'in_review') return 'in_review'
  if (kyc?.kycStatus === 'pending') return 'pending'

  return 'unverified'
}

export default function Kyc() {
  const live = useIsLive()
  const { data: kyc } = useLiveKyc()

  const [demoStatus, setDemoStatus] = useState<KycStatus>('unverified')
  const status: KycStatus = live ? mapLiveStatus(kyc) : demoStatus

  const idenfyAttemptActive = status === 'pending' && kyc?.kycProvider === 'idenfy'

  const meta = idenfyAttemptActive
    ? {
        ...STATUS_META.pending,
        sub: 'You started verification but did not finish. If you closed the verification window, this unlocks automatically once that session expires — the restart button reappears here then.',
      }
    : STATUS_META[status]

  const [manualMsg, setManualMsg] = useState<{ message: string; instructions: string; supportEmail?: string } | null>(null)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)

  const [proHistory, setProHistory] = useState<string>('')

  const actionable = status !== 'verified' && status !== 'in_review' && !idenfyAttemptActive
  const canStart = live && !!kyc?.eligible && actionable

  const buttonLabel = status === 'pending' ? 'Restart verification' : 'Start verification'

  async function handleStart() {
    if (!canStart || starting) return
    if (!proHistory) {
      setStartError('Please answer the professional-trading question below first.')
      return
    }
    setStarting(true)
    setStartError(null)
    try {
      const res = await initiateKyc(proHistory)
      if (res?.mode === 'idenfy' && res.redirectUrl) {
        window.location.href = res.redirectUrl
        return
      }
      if (res?.mode === 'manual') {
        setManualMsg({
          message: res.message || 'KYC submitted for manual review.',
          instructions: res.instructions || '',
          supportEmail: res.supportEmail,
        })
      }
    } catch (e: any) {
      setStartError(e?.payload?.error || e?.message || 'Could not start verification. Please try again.')
    } finally {
      setStarting(false)
    }
  }

  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Compliance</div>
          <h2>Identity Verification</h2>
          <p>
            {BRAND.name} verifies every trader before the first payout. It keeps your earnings secure and
            keeps us compliant. Verification is one-time.
          </p>
        </div>
      </div>

      { }
      <div className={`pf-card pf-kyc__status pf-kyc__status--${meta.tone}`}>
        <div className="pf-kyc__status-left">
          <span className={`pf-kyc__status-emblem pf-kyc__status-emblem--${meta.tone}`}>
            <Icon name="kyc" />
          </span>
          <div>
            <div className="pf-kyc__status-label">{meta.label}</div>
            <div className="pf-kyc__status-sub">{meta.sub}</div>
          </div>
        </div>
        {actionable && (
          <button
            type="button"
            className="pf-kyc__start"
            disabled={!canStart || starting || !proHistory}
            onClick={handleStart}
            title={
              canStart
                ? (proHistory ? 'Verify your identity with iDenfy.' : 'Answer the professional-trading question first.')
                : 'Verification unlocks once an account is payout-eligible.'
            }
          >
            {starting ? 'Starting…' : buttonLabel}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </button>
        )}
      </div>

      {

 }
      {live && actionable && (
        <div className="pf-card pf-kyc__status pf-kyc__status--neutral">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
            <div className="pf-kyc__status-label" style={{ fontSize: 14 }}>
              Have you ever traded as a registered professional?
            </div>
            <div className="pf-kyc__status-sub">
              This includes any period as an industry-registered, licensed, or professional prop-desk trader.
              Required once before verification.
            </div>
            <select
              value={proHistory}
              onChange={(e) => setProHistory(e.target.value)}
              style={{
                background: 'rgba(255,255,255,0.06)', color: 'inherit',
                border: '1px solid rgba(255,255,255,0.15)', borderRadius: 8,
                padding: '8px 10px', fontSize: 13.5, maxWidth: 420,
              }}
            >
              <option value="">Select an answer…</option>
              <option value="never">No — never a professional trader</option>
              <option value="former">Formerly — I was a professional trader in the past</option>
              <option value="current">Currently — I am a registered professional trader</option>
            </select>
          </div>
        </div>
      )}

      { }
      {live && manualMsg && (
        <div className="pf-card pf-kyc__status pf-kyc__status--neutral">
          <div className="pf-kyc__why">
            <p>{manualMsg.message}</p>
            {manualMsg.instructions && <p style={{ whiteSpace: 'pre-line' }}>{manualMsg.instructions}</p>}
            {manualMsg.supportEmail && <p>{manualMsg.supportEmail}</p>}
          </div>
        </div>
      )}
      {live && startError && (
        <div className="pf-card pf-kyc__status pf-kyc__status--crimson">
          <div className="pf-kyc__status-sub">{startError}</div>
        </div>
      )}

      <div className="pf-v4__grid pf-v4__grid--2">
        { }
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">What you will need</div>
            <div className="pf-card__label">{STEPS.length} steps</div>
          </div>
          <ol className="pf-kyc__steps">
            {STEPS.map((step, i) => (
              <li key={step.title} className="pf-kyc__step">
                <span className="pf-kyc__step-num">{i + 1}</span>
                <div>
                  <div className="pf-kyc__step-title">{step.title}</div>
                  <div className="pf-kyc__step-body">{step.body}</div>
                </div>
              </li>
            ))}
          </ol>
        </div>

        { }
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Why we verify</div>
            <div className="pf-card__label">Payout gate</div>
          </div>
          <div className="pf-kyc__why">
            <p>
              Verification confirms the funds reach the right person and that we meet our reporting
              obligations. It is the final requirement on every payout checklist.
            </p>
            <div className="pf-kyc__tie">
              <span className="pf-kyc__tie-icon" aria-hidden>
                <Icon name="payouts" />
              </span>
              <span>
                {status === 'verified'
                  ? 'Verified. Eligible accounts can request a payout now.'
                  : 'Until you verify, the payout request button stays locked, even on an eligible account.'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
