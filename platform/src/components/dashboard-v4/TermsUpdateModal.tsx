'use client'

import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Z_LAYERS } from './z-layers'
import { useOverlaySlot } from './overlay-coordinator'

export default function TermsUpdateModal({ onAccepted }: { onAccepted?: () => void }) {
  const [needsAck, setNeedsAck] = useState(false)
  const [agreementText, setAgreementText] = useState('')
  const [holderName, setHolderName] = useState('')
  const [signature, setSignature] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/agreements/acknowledge-update', { cache: 'no-store' })
      if (!r.ok) return
      const d = await r.json()
      if (d?.needsAck) {
        setNeedsAck(true)
        setAgreementText(d.agreementText || '')
        setHolderName(d.holderName || '')
      }
    } catch {   }
  }, [])

  useEffect(() => { load() }, [load])

  async function accept() {
    if (submitting || !signature.trim()) return
    setSubmitting(true); setError(null)
    try {
      const r = await fetch('/api/agreements/acknowledge-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signatureName: signature.trim(), agree: true }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setError(d?.error || 'Could not record your acceptance. Please try again.'); return }
      setNeedsAck(false)
      onAccepted?.()
    } catch {
      setError('Could not record your acceptance. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const mayRender = useOverlaySlot('TERMS_UPDATE', needsAck)

  if (!mayRender) return null

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Updated Terms of Service"
      style={{

        position: 'fixed', inset: 0, zIndex: Z_LAYERS.TERMS_UPDATE,
        background: 'rgba(0,0,0,0.72)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          background: 'var(--v4-surface, #14141a)', color: 'var(--v4-text, #e8e8ea)',
          border: '1px solid rgba(255,255,255,0.12)', borderRadius: 14,
          width: '100%', maxWidth: 640, maxHeight: '90vh',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          boxShadow: '0 24px 80px rgba(0,0,0,0.5)',
        }}
      >
        <div style={{ padding: '20px 22px 14px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '1px', textTransform: 'uppercase', color: '#dc143c' }}>
            Action needed
          </div>
          <h2 style={{ fontSize: 20, fontWeight: 800, margin: '4px 0 6px' }}>We&apos;ve updated our Terms of Service</h2>
          <p style={{ fontSize: 13, color: 'var(--v4-text-dim, #9a9aa2)', lineHeight: 1.5 }}>
            Please review and accept our updated Terms to continue using your dashboard. You can keep
            trading on the platform in the meantime. Your acceptance is recorded for your account.
          </p>
        </div>

        <div
          style={{
            padding: '16px 22px', overflowY: 'auto', flex: 1,
            fontSize: 12.5, lineHeight: 1.55, whiteSpace: 'pre-wrap',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            color: 'var(--v4-text-dim, #b6b6bd)',
            background: 'rgba(255,255,255,0.02)',
          }}
        >
          {agreementText || 'Loading the updated agreement…'}
        </div>

        <div style={{ padding: '16px 22px', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          <label style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.6px', color: 'var(--v4-text-dim, #9a9aa2)' }}>
            Type your full name to accept{holderName ? ` (${holderName})` : ''}
          </label>
          <input
            value={signature}
            onChange={e => { setSignature(e.target.value); setError(null) }}
            placeholder="Your full legal name"
            disabled={submitting}
            style={{
              width: '100%', marginTop: 6, padding: '10px 12px',
              background: 'rgba(255,255,255,0.06)', color: 'inherit',
              border: '1px solid rgba(255,255,255,0.15)', borderRadius: 8, fontSize: 14,
            }}
          />
          {error && <div style={{ fontSize: 12.5, color: '#ff4d6d', marginTop: 8 }}>{error}</div>}
          <button
            type="button"
            onClick={accept}
            disabled={submitting || !signature.trim()}
            style={{
              width: '100%', marginTop: 12, padding: '11px 14px',
              background: '#dc143c', color: '#fff', border: 'none', borderRadius: 9,
              fontSize: 14.5, fontWeight: 700, cursor: 'pointer',
              opacity: submitting || !signature.trim() ? 0.5 : 1,
            }}
          >
            {submitting ? 'Recording…' : 'Accept and continue'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
