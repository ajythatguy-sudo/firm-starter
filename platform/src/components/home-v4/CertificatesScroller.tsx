'use client'

import { BRAND } from '@/config/brand'

import { STATIC_CERTIFICATES } from '../../data/certificates'

type CertCard = {
  name: string
  amount: number
  token: string
}

function formatAmount(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`
}

function toInitials(name: string): string {
  const parts = name
    .split(/\s+/)
    .map((p) => p.replace(/[^A-Za-z]/g, ''))
    .filter(Boolean)
  if (parts.length === 0) return ''
  const letters =
    parts.length === 1
      ? [parts[0][0]]
      : [parts[0][0], parts[parts.length - 1][0]]
  return letters.map((l) => `${l.toUpperCase()}.`).join('')
}

function CertSeal() {
  return (
    <span className="hv4-cert-seal" aria-hidden>
      <svg viewBox="0 0 48 48" width="40" height="40" role="img">
        <circle cx="24" cy="22" r="15" fill="none" stroke="#dc143c" strokeWidth="2" />
        <circle cx="24" cy="22" r="11" fill="none" stroke="rgba(220,20,60,0.45)" strokeWidth="1" />
        <text
          x="24"
          y="27"
          textAnchor="middle"
          fontFamily="'JetBrains Mono', monospace"
          fontSize="14"
          fontWeight="800"
          fill="#f4f4f6"
        >
          {BRAND.name.charAt(0)}
        </text>
        { }
        <path d="M18 33 L15 44 L21 40 L24 44 L24 35 Z" fill="#d4af37" opacity="0.9" />
        <path d="M30 33 L33 44 L27 40 L24 44 L24 35 Z" fill="#b8932e" opacity="0.9" />
      </svg>
    </span>
  )
}

function VerifiedChip() {
  return (
    <span className="hv4-cert-verified">
      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
        <path
          d="M6.5 11.2 3.3 8l1.1-1.1 2.1 2.1 4.9-4.9L12.5 5.2z"
          fill="#34d399"
        />
      </svg>
      Verified
    </span>
  )
}

function Card({ card }: { card: CertCard }) {

  return (
    <div
      className="hv4-cert-card"
      aria-label={`Verified funded trader certificate for ${toInitials(card.name)}`}
    >
      <div className="hv4-cert-top">
        <CertSeal />
        <div className="hv4-cert-titles">
          <span className="hv4-cert-eyebrow">{BRAND.name} Certificate</span>
          <span className="hv4-cert-label">Funded Trader</span>
        </div>
        <VerifiedChip />
      </div>

      <div className="hv4-cert-name">{toInitials(card.name)}</div>

      <div className="hv4-cert-amount hv4-cert-tabular">{formatAmount(card.amount)}</div>
    </div>
  )
}

const MARQUEE_SUBSET = 28

const CARDS: CertCard[] = STATIC_CERTIFICATES.slice(0, MARQUEE_SUBSET).map((c) => ({
  name: c.name,
  amount: c.amount,
  token: c.token,
}))

export default function CertificatesScroller() {

  return <MarqueeShell cards={CARDS} />
}

function MarqueeShell({
  cards,
}: {
  cards: CertCard[]
}) {
  return (
    <div className="hv4-certs-wrap">
      <div className="hv4-certs-mask">
        <div className="hv4-certs-track" aria-hidden={false}>
          {
 }
          {[0, 1].map((dup) => (
            <div className="hv4-certs-group" key={dup} aria-hidden={dup === 1}>
              {cards.map((card, i) => (
                <Card card={card} key={`${dup}-${card.token}-${i}`} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
