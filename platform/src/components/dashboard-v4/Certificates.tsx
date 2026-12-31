'use client'

import { BRAND } from '@/config/brand'
import {
  V4_ACCOUNTS,
  maskVolId,
  fmtMoney,
  V4_LIFETIME_PAYOUT,
  V4_LIFETIME_TRADER_NAME,
  V4_LIFETIME_TRADER_HANDLE,
  type V4Account,
} from './demo'
import { useIsLive } from './live/V4Mode'
import { useLiveCertificates } from './live/hooks'
import { Icon } from './icons'

interface CertItem {
  kind: 'funded' | 'payout'
  title: string
  sub: string
  date: string
  amount?: number

  acct?: string

  href?: string
}

function fmtDate(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function buildDemoCerts(): CertItem[] {
  const funded = V4_ACCOUNTS.filter((a) => a.accountType === 'funded' && a.uiStatus !== 'breached')
  return funded.map((a) => ({
    kind: 'funded' as const,
    title: `${a.styleLabel} ${a.accountSize / 1000}K Funded`,
    sub: 'Funded trader certificate',
    date: fmtDate(a.createdAt),
    acct: maskVolId(a.volId),
  }))
}

const isFundedStatus = (a: V4Account) =>
  ['funded', 'passed', 'upgraded'].includes(String(a.status).toLowerCase()) ||
  a.accountType === 'funded'

function buildLiveCerts(accounts: V4Account[], payoutCerts: any[]): CertItem[] {
  const out: CertItem[] = []
  for (const a of accounts.filter(isFundedStatus)) {
    out.push({
      kind: 'funded',
      title: `${a.styleLabel} ${a.accountSize / 1000}K Funded`,
      sub: 'Funded trader certificate',
      date: fmtDate(a.createdAt),
      acct: maskVolId(a.volId),
      href: `/certificate?id=${a.id}`,
    })
  }
  for (const c of payoutCerts) {
    out.push({
      kind: 'payout',
      title: `Payout ${c.payoutId ?? ''}`.trim() || 'Payout milestone',
      sub: 'Payout milestone certificate',
      amount: c.amount,
      date: fmtDate(c.issuedAt),
      href: `/api/payout-certificates/${c.verificationToken}/pdf`,
    })
  }
  return out
}

function CertCard({ cert, i }: { cert: CertItem; i: number }) {
  return (
    <article className={`pf-cert pf-cert--${cert.kind}`} key={`${cert.title}-${i}`}>
      <div className="pf-cert__sheen" aria-hidden />
      <div className="pf-cert__top">
        <img src="/pilot-logo-white.png" alt={BRAND.name} className="pf-cert__logo" />
        <span className={`pf-cert__seal pf-cert__seal--${cert.kind}`}>
          <Icon name={cert.kind === 'funded' ? 'certificates' : 'payouts'} />
        </span>
      </div>
      <div className="pf-cert__body">
        <div className="pf-cert__kicker">{cert.sub}</div>
        <div className="pf-cert__title">{cert.title}</div>
        {cert.amount != null && <div className="pf-cert__amount mono">{fmtMoney(cert.amount)}</div>}
        <div className="pf-cert__meta mono">
          {cert.acct ? `${cert.acct} • ${cert.date}` : cert.date}
        </div>
      </div>
      <div className="pf-cert__actions">
        {cert.href ? (
          <>
            <a className="pf-cert__btn" href={cert.href} target="_blank" rel="noopener noreferrer">
              <Icon name="download" /> Download
            </a>
            {cert.kind === 'funded' && (
              <a
                className="pf-cert__btn pf-cert__btn--ghost"
                href={cert.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                View
              </a>
            )}
          </>
        ) : (
          <>
            <button type="button" className="pf-cert__btn" disabled title="Preview only">
              <Icon name="download" /> Download
            </button>
            <button type="button" className="pf-cert__btn pf-cert__btn--ghost" disabled title="Preview only">
              Share
            </button>
          </>
        )}
      </div>
    </article>
  )
}

function LifetimeCert({
  total,
  trader,
  handle,
  href,
}: {
  total: number
  trader: string
  handle?: string
  href?: string
}) {
  return (
    <article className="pf-cert pf-cert--lifetime">
      <div className="pf-cert__sheen" aria-hidden />
      <div className="pf-cert__top">
        <img src="/pilot-logo-white.png" alt={BRAND.name} className="pf-cert__logo" />
        <span className="pf-cert__verified">
          <Icon name="check" /> Verified by {BRAND.name}
        </span>
      </div>
      <div className="pf-cert__hero">
        <span className="pf-cert__hero-seal">
          <Icon name="trophy" />
        </span>
        <div className="pf-cert__hero-body">
          <div className="pf-cert__kicker">Lifetime Payout</div>
          <div className="pf-cert__hero-figure mono">{fmtMoney(total)}</div>
          <div className="pf-cert__hero-sub">All-time paid out to this trader</div>
          <div className="pf-cert__hero-trader">
            <span className="pf-cert__hero-name">{trader}</span>
            {handle && <span className="pf-cert__hero-handle mono">{handle}</span>}
          </div>
        </div>
      </div>
      <div className="pf-cert__actions">
        {href ? (
          <a className="pf-cert__btn" href={href} target="_blank" rel="noopener noreferrer">
            <Icon name="download" /> Download
          </a>
        ) : (
          <>
            <button type="button" className="pf-cert__btn" disabled title="Preview only">
              <Icon name="download" /> Download
            </button>
            <button type="button" className="pf-cert__btn pf-cert__btn--ghost" disabled title="Preview only">
              Verify
            </button>
          </>
        )}
      </div>
    </article>
  )
}

function liveLifetimeTotal(payoutCerts: any[]): number {
  const lifetimeRow = payoutCerts.find((c) => c.payoutId == null)
  if (lifetimeRow && typeof lifetimeRow.amount === 'number') return lifetimeRow.amount
  return payoutCerts.reduce((sum, c) => sum + (typeof c.amount === 'number' ? c.amount : 0), 0)
}

export default function Certificates({ accounts = [] }: { accounts?: V4Account[] }) {
  const live = useIsLive()
  const { data: pc, loading } = useLiveCertificates()

  if (!live) {
    const certs = buildDemoCerts()
    return (
      <CertificatesShell>
        <LifetimeCert
          total={V4_LIFETIME_PAYOUT}
          trader={V4_LIFETIME_TRADER_NAME}
          handle={V4_LIFETIME_TRADER_HANDLE}
        />
        {certs.length > 0 && (
          <div className="pf-v4__grid pf-cert__grid">
            {certs.map((cert, i) => (
              <CertCard cert={cert} i={i} key={`${cert.title}-${i}`} />
            ))}
          </div>
        )}
      </CertificatesShell>
    )
  }

  if (pc == null && loading) {
    return (
      <CertificatesShell>
        <div className="pf-empty">
          <div className="pf-empty__title">Loading…</div>
        </div>
      </CertificatesShell>
    )
  }

  const payoutCerts = pc?.certs ?? []
  const certs = buildLiveCerts(accounts, payoutCerts)

  const lifetimeTotal = liveLifetimeTotal(payoutCerts)
  return (
    <CertificatesShell>
      {lifetimeTotal > 0 && (
        <LifetimeCert
          total={lifetimeTotal}
          trader={pc?.traderName?.trim() || 'Funded Trader'}
        />
      )}
      {certs.length === 0 && lifetimeTotal <= 0 ? (
        <EmptyCerts />
      ) : (
        certs.length > 0 && (
          <div className="pf-v4__grid pf-cert__grid">
            {certs.map((cert, i) => (
              <CertCard cert={cert} i={i} key={`${cert.title}-${i}`} />
            ))}
          </div>
        )
      )}
    </CertificatesShell>
  )
}

function CertificatesShell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Milestones</div>
          <h2>Certificates</h2>
          <p>Your funded-trader and payout-milestone certificates. Download or share them anywhere.</p>
        </div>
      </div>
      {children}
    </>
  )
}

function EmptyCerts() {
  return (
    <div className="pf-empty">
      <div className="pf-empty__title">No certificates yet</div>
      <p className="pf-empty__sub">Pass an evaluation or take your first payout to earn a certificate.</p>
    </div>
  )
}
