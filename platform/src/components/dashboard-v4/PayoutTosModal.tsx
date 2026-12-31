'use client'

import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Z_LAYERS } from './z-layers'
import { useOverlaySlot } from './overlay-coordinator'

export default function PayoutTosModal({
  accountId,
  amount,
  method,
  onConfirm,
  onClose,
}: {
  accountId: string
  amount: number
  method: string

  onConfirm: (signature: string) => Promise<void>
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const [holderName, setHolderName] = useState('')
  const [loading, setLoading] = useState(true)
  const [signature, setSignature] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({ accountId, amount: String(amount), method })
      const r = await fetch(`/api/payouts/tos?${qs.toString()}`, { cache: 'no-store' })
      const d = await r.json().catch(() => ({}))
      if (r.ok) {
        setText(d?.text || '')
        setHolderName(d?.holderName || '')
      } else {
        setError(d?.error || 'Could not load the payout agreement.')
      }
    } catch {
      setError('Could not load the payout agreement.')
    } finally {
      setLoading(false)
    }
  }, [accountId, amount, method])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  const mayRender = useOverlaySlot('PAYOUT_TOS', true)

  async function confirm() {

    if (submitting || !text || !signature.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      await onConfirm(signature.trim())

    } catch (e: any) {
      setError(e?.message || 'Could not submit your payout. Please try again.')
      setSubmitting(false)
    }
  }

  if (!mayRender) return null

  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Payout agreement"
      style={{

        position: 'fixed', inset: 0, zIndex: Z_LAYERS.PAYOUT_TOS,
        background: 'rgba(0,0,0,0.72)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          background: 'var(--v4-surface, #14141a)', color: 'var(--v4-text, #e8e8ea)',
          border: '1px solid rgba(255,255,255,0.12)', borderRadius: 14,

          width: '100%', maxWidth: 640, maxHeight: '90dvh',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          boxShadow: '0 24px 80px rgba(0,0,0,0.5)',
        }}
      >
        {

 }
        <div style={{ padding: '20px 22px 14px', borderBottom: '1px solid rgba(255,255,255,0.08)', flexShrink: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '1px', textTransform: 'uppercase', color: '#dc143c' }}>
            One last step
          </div>
          <h2 style={{ fontSize: 20, fontWeight: 800, margin: '4px 0 6px' }}>Sign your payout agreement</h2>
          <p style={{ fontSize: 13, color: 'var(--v4-text-dim, #9a9aa2)', lineHeight: 1.5 }}>
            Please review and sign the acknowledgment for this payout request. Signing is required before we can process it.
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
          {loading ? 'Loading the agreement…' : text || 'Agreement unavailable.'}
        </div>

        {

 }
        <div style={{ padding: '16px 22px', borderTop: '1px solid rgba(255,255,255,0.08)', flexShrink: 0 }}>
          <label style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.6px', color: 'var(--v4-text-dim, #9a9aa2)' }}>
            Type your full legal name to sign{holderName ? ` (${holderName})` : ''}
          </label>
          <input
            value={signature}
            onChange={e => { setSignature(e.target.value); setError(null) }}
            placeholder="Your full legal name"
            disabled={submitting || loading || !text}
            style={{
              width: '100%', marginTop: 6, padding: '10px 12px',
              background: 'rgba(255,255,255,0.06)', color: 'inherit',
              border: '1px solid rgba(255,255,255,0.15)', borderRadius: 8, fontSize: 14,
            }}
          />
          {error && <div style={{ fontSize: 12.5, color: '#ff4d6d', marginTop: 8 }}>{error}</div>}
          <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              style={{
                flex: '0 0 auto', padding: '11px 16px',
                background: 'transparent', color: 'var(--v4-text-dim, #9a9aa2)',
                border: '1px solid rgba(255,255,255,0.15)', borderRadius: 9,
                fontSize: 14, fontWeight: 600, cursor: 'pointer',
                opacity: submitting ? 0.5 : 1,
              }}
            >
              Cancel
            </button>
            {!loading && !text ? (

              <button
                type="button"
                onClick={() => { void load() }}
                style={{
                  flex: 1, padding: '11px 14px',
                  background: '#dc143c', color: '#fff', border: 'none', borderRadius: 9,
                  fontSize: 14.5, fontWeight: 700, cursor: 'pointer',
                }}
              >
                Retry loading the agreement
              </button>
            ) : (
              <button
                type="button"
                onClick={confirm}
                disabled={submitting || loading || !text || !signature.trim()}
                style={{
                  flex: 1, padding: '11px 14px',
                  background: '#dc143c', color: '#fff', border: 'none', borderRadius: 9,
                  fontSize: 14.5, fontWeight: 700, cursor: 'pointer',
                  opacity: submitting || loading || !text || !signature.trim() ? 0.5 : 1,
                }}
              >
                {submitting ? 'Submitting…' : 'Sign and request payout'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
