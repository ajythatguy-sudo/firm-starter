'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useState } from 'react'

const CRIMSON = '#DC143C'

interface Hold {
  frozen?: boolean
  count?: number
}

export default function ChargebackFrozenModal() {
  const [hold, setHold] = useState<Hold | null>(null)

  useEffect(() => {
    let alive = true
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setHold(d?.user?.chargebackHold ?? null) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  const frozen = hold?.frozen === true

  useEffect(() => {
    if (!frozen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [frozen])

  if (!frozen) return null

  const count = hold?.count ?? 0
  const disputeLabel = count > 1 ? `${count} open payment disputes` : 'an open payment dispute'

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="Account frozen"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2147483000,
        background: 'rgba(0, 0, 0, 0.88)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 560,
          border: `1px solid ${CRIMSON}`,
          borderTop: `4px solid ${CRIMSON}`,
          borderRadius: 16,
          background: '#0b0b0d',
          boxShadow: '0 24px 80px rgba(220, 20, 60, 0.25)',
          padding: '28px 30px',
        }}
      >
        <div
          style={{
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: '0.1em',
            textTransform: 'uppercase',
            color: CRIMSON,
            marginBottom: 12,
          }}
        >
          Account frozen
        </div>

        <h2
          style={{
            fontSize: 26,
            lineHeight: 1.2,
            fontWeight: 800,
            color: '#fff',
            margin: '0 0 16px',
          }}
        >
          Your account is under investigation for a chargeback / fraud dispute.
        </h2>

        <p style={{ fontSize: 15, lineHeight: 1.6, color: '#d4d4d8', margin: '0 0 12px' }}>
          We have {disputeLabel} on file associated with your {BRAND.name} account. Under our{' '}
          <a href="/legal/terms" style={{ color: CRIMSON, textDecoration: 'underline' }}>Terms of Service (Section 4.2)</a>{' '}
          and your account agreement, while a chargeback or payment dispute is open your account is{' '}
          <strong style={{ color: '#fff' }}>frozen</strong>, and any pending or approved payout is{' '}
          <strong style={{ color: '#fff' }}>held and will not be processed</strong>.
        </p>

        <p style={{ fontSize: 15, lineHeight: 1.6, color: '#d4d4d8', margin: '0 0 22px' }}>
          To resolve this, withdraw the dispute with your bank or card issuer, or email{' '}
          <a href={`mailto:${BRAND.support}`} style={{ color: CRIMSON }}>{BRAND.support}</a>{' '}
          with any documentation you believe is relevant. Once the dispute is resolved, we will review your account and any held payout.
        </p>

        <a
          href={`mailto:${BRAND.support}`}
          style={{
            display: 'inline-block',
            background: CRIMSON,
            color: '#fff',
            fontSize: 14,
            fontWeight: 700,
            padding: '12px 22px',
            borderRadius: 10,
            textDecoration: 'none',
          }}
        >
          Contact support
        </a>
      </div>
    </div>
  )
}
