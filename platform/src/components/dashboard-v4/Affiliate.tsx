'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons'
import { PowerIcon } from './PowerUps'
import { BalanceChart } from './Charts'
import { ACTIVE_PROMO, walletDiscountedPrice, walletPromoRateForTier } from '@/lib/promo'
import { useIsLive } from './live/V4Mode'
import { useLiveAffiliate } from './live/hooks'
import {
  fmtMoney,
  V4_AFF_LINK,
  V4_AFF_STATS,
  V4_AFF_EARNINGS,
  V4_SUB_AFFILIATES,
  V4_AFF_PAYOUTS,
  V4_GIVEAWAY_SEED,
  V4_AFF_CREDIT,
  V4_MARKET_ACCOUNTS,
  V4_MARKET_POWERUPS,
  V4_BALANCE_BOOST,
  v4BalanceBoostCost,
  COMMISSION_CREDIT_MIN_AGE_DAYS,
  type V4GiveawayRequest,
  type V4MarketAccount,
  type V4MarketPowerUp,
} from './demo'

type AffTab = 'overview' | 'codes' | 'marketplace' | 'giveaway' | 'network' | 'payouts'

const TABS: { key: AffTab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'codes', label: 'Codes' },
  { key: 'marketplace', label: 'Wallet' },
  { key: 'giveaway', label: 'Account requests' },
  { key: 'network', label: 'Network' },
  { key: 'payouts', label: 'Payouts' },
]

const GIVEAWAY_TYPES: V4GiveawayRequest['type'][] = ['Gas', 'Electric', 'Diesel']
const GIVEAWAY_SIZES = ['25K', '50K', '100K', '150K']

const STANDARD_AFF_RATE = 0.1

const TAKEN_CODES = ['PILOT', 'ADMIN', 'TEST', 'FREE', 'GASUP10', 'DIESEL20']

function codeAvailability(raw: string, currentCode: string): 'idle' | 'invalid' | 'taken' | 'available' {
  const code = raw.trim().toUpperCase()
  if (!code) return 'idle'
  if (code === currentCode.toUpperCase()) return 'available'
  if (!/^[A-Z0-9]{3,20}$/.test(code)) return 'invalid'
  if (TAKEN_CODES.includes(code)) return 'taken'
  return 'available'
}

export default function Affiliate() {
  const live = useIsLive()
  const { data: aff, loading } = useLiveAffiliate()

  if (!live || (aff && aff.demo)) {
    return <DemoAffiliate />
  }

  return <LiveAffiliate aff={aff} loading={loading} />
}

function AffiliateHead() {
  return (
    <div className="pf-v4__section-head">
      <div>
        <div className="pf-v4__eyebrow">Earnings</div>
        <h2>Affiliate</h2>
        <p>
          Your referral link, performance, discount codes, sub-affiliate network, giveaway-account
          requests, and commission payouts - all in one place.
        </p>
      </div>
    </div>
  )
}

function stripProto(url: string): string {
  return String(url || '').replace(/^https?:\/\//, '')
}

function fmtAffDate(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

interface LiveStat {
  label: string
  value: string
  pos?: boolean
  hint?: string
}

function LiveAffiliate({ aff, loading }: { aff: any; loading: boolean }) {
  const [tab, setTab] = useState<AffTab>('overview')
  const [copied, setCopied] = useState(false)

  if (aff == null && loading) {
    return (
      <>
        <AffiliateHead />
        <div className="pf-empty">
          <div className="pf-empty__title">Loading…</div>
        </div>
      </>
    )
  }

  if (!aff || aff.isAffiliate === false) {
    return (
      <>
        <AffiliateHead />
        <div className="pf-empty">
          <div className="pf-empty__title">You're not an affiliate yet</div>
          <p className="pf-empty__sub">
            Join the {BRAND.name} affiliate program to earn commission on every funded account your
            referrals activate. Enable your referral link from the Affiliate page to get started.
          </p>
        </div>
      </>
    )
  }

  const link = stripProto(aff.trackingLink || aff.referralLink || '')
  const stats = aff.stats || {}
  const commissionRate = Number(aff.commissionRate ?? 0)

  const copy = () => {
    try {
      navigator.clipboard?.writeText(aff.trackingLink || aff.referralLink || '')
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {

    }
  }

  const paid = Number(stats.paidEarnings ?? 0) / 100
  const pending = Number(stats.pendingEarnings ?? 0) / 100
  const available = Number(aff.availableBalance ?? 0) / 100

  const statCards: LiveStat[] = [
    { label: 'Clicks', value: Number(stats.clicksRecent ?? 0).toLocaleString('en-US'), hint: 'Last 30 days' },
    { label: 'Signups', value: Number(stats.totalReferrals ?? 0).toLocaleString('en-US'), hint: 'All time' },
    { label: 'Purchases', value: Number(stats.activeReferrals ?? 0).toLocaleString('en-US'), hint: 'Referrals who bought' },
    { label: 'Conversion rate', value: `${Number(stats.conversionRate ?? 0)}%`, hint: 'Sales / clicks' },
    { label: 'Commission earned', value: fmtMoney(paid + pending), pos: true, hint: 'Lifetime' },
    { label: 'Available to withdraw', value: fmtMoney(available), pos: true, hint: 'Cleared balance' },
    { label: 'Pending commission', value: fmtMoney(pending), hint: 'Clearing' },
    { label: 'Lifetime payout', value: fmtMoney(paid), pos: true, hint: 'Paid out' },
  ]

  const payoutHistory: any[] = Array.isArray(aff.payoutHistory) ? aff.payoutHistory : []

  const cashPayouts = payoutHistory.filter((p: any) => p?.payoutKind !== 'commission_credit')
  const referredUsers: any[] = Array.isArray(aff.referredUsers) ? aff.referredUsers : []
  const partnerEnabled = !!aff.partnerProgramEnabled && !!aff.partner

  const liveTabs = TABS.filter((t) => {
    if (t.key === 'network') return partnerEnabled
    return true
  })

  return (
    <>
      <AffiliateHead />

      { }
      <div className="pf-card pf-card--accent">
        <div className="pf-card__head">
          <div className="pf-card__title">Your referral link</div>
          <Icon name="share" className="pf-prof__head-icon" />
        </div>
        <div className="pf-prof__reflink">
          <span className="pf-prof__reflink-url mono">{link}</span>
          <button type="button" className="pf-prof__copy" onClick={copy}>
            <Icon name="copy" />
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="pf-prof__reflink-note">
          Earn commission on every funded account a referral activates. Share your link or your
          discount code below.
        </p>
      </div>

      { }
      <div className="pf-tabs pf-aff__tabs">
        {liveTabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`pf-tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      { }
      {tab === 'overview' && (
        <>
          <div className="pf-v4__grid pf-aff__stats">
            {statCards.map((s) => (
              <div className="pf-card pf-aff__stat" key={s.label}>
                <div className="pf-card__label">{s.label}</div>
                <div className={`pf-aff__stat-val ${s.pos ? 'is-pos' : ''}`}>{s.value}</div>
                {s.hint && <div className="pf-aff__stat-hint">{s.hint}</div>}
              </div>
            ))}
          </div>

          {
 }
          {referredUsers.length > 0 && (
            <div className="pf-card">
              <div className="pf-card__head">
                <div className="pf-card__title">Your referrals</div>
                <div className="pf-card__label">{referredUsers.length}</div>
              </div>
              <div className="pf-table-wrap">
                <table className="pf-table">
                  <thead>
                    <tr>
                      <th>Referral</th>
                      <th className="when">Signed up</th>
                      <th className="num">Purchases</th>
                      <th className="num">Commission</th>
                    </tr>
                  </thead>
                  <tbody>
                    {referredUsers.map((u) => (
                      <tr key={u.id}>
                        <td className="sym">{u.name}</td>
                        <td className="when mono">{fmtAffDate(u.signedUp)}</td>
                        <td className="num mono">{Number(u.purchases ?? 0)}</td>
                        <td className="num mono pf-prof__pos">
                          {u.commissionAmount != null ? fmtMoney(Number(u.commissionAmount) / 100) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      { }
      {tab === 'codes' && (
        <>
          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">Your code</div>
            </div>
            <div className="pf-table-wrap">
              <table className="pf-table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th className="num">Rate</th>
                    <th className="num">Redemptions</th>
                    <th className="num">Commission</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="sym mono">{aff.affiliateCode}</td>
                    <td className="num mono">{Math.round(commissionRate * 100)}%</td>
                    <td className="num mono">{Number(stats.totalSales ?? 0)}</td>
                    <td className="num mono pf-prof__pos">
                      {fmtMoney(Number(stats.totalCut ?? 0) / 100)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <ChangeCodeCard currentCode={String(aff.affiliateCode || '')} />
        </>
      )}

      { }
      {tab === 'network' && partnerEnabled && (
        <>
          <div className="pf-v4__grid pf-aff__stats">
            <div className="pf-card pf-aff__stat">
              <div className="pf-card__label">Override rate</div>
              <div className="pf-aff__stat-val">{Math.round(Number(aff.partner.overrideRate ?? 0) * 100)}%</div>
              <div className="pf-aff__stat-hint">On recruits' sales</div>
            </div>
            <div className="pf-card pf-aff__stat">
              <div className="pf-card__label">Override pending</div>
              <div className="pf-aff__stat-val">
                {fmtMoney(Number(aff.partner.overrideEarningsPending ?? 0) / 100)}
              </div>
              <div className="pf-aff__stat-hint">Clearing</div>
            </div>
            <div className="pf-card pf-aff__stat">
              <div className="pf-card__label">Override paid</div>
              <div className="pf-aff__stat-val is-pos">
                {fmtMoney(Number(aff.partner.overrideEarningsPaid ?? 0) / 100)}
              </div>
              <div className="pf-aff__stat-hint">Paid out</div>
            </div>
          </div>

          <div className="pf-card pf-card--accent">
            <div className="pf-card__head">
              <div className="pf-card__title">Recruitment link</div>
              <Icon name="share" className="pf-prof__head-icon" />
            </div>
            <div className="pf-prof__reflink">
              <span className="pf-prof__reflink-url mono">{stripProto(aff.partner.recruitmentLink || '')}</span>
            </div>
            <p className="pf-prof__reflink-note">
              Share this link to recruit sub-affiliates. You earn an override on their sales.
            </p>
          </div>

          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">Your network</div>
              <div className="pf-card__label">
                {(aff.partner.subAffiliates?.length ?? 0)} sub-affiliates
              </div>
            </div>
            <div className="pf-table-wrap">
              <table className="pf-table">
                <thead>
                  <tr>
                    <th>Affiliate</th>
                    <th className="when">Joined</th>
                    <th className="num">Referrals</th>
                    <th className="num">Commission generated</th>
                  </tr>
                </thead>
                <tbody>
                  {(aff.partner.subAffiliates ?? []).map((s: any) => (
                    <tr key={s.key}>
                      <td className="sym">{s.name}</td>
                      <td className="when mono">{fmtAffDate(s.joinedAt)}</td>
                      <td className="num mono">—</td>
                      <td className="num mono">—</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      { }
      {tab === 'marketplace' && <LiveWallet aff={aff} />}

      { }
      {tab === 'giveaway' && <LiveAccountRequests />}

      { }
      {tab === 'payouts' && (
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Commission payouts</div>
            <button type="button" className="pf-prof__withdraw" disabled title="Payouts are automatic on the 1st">
              Auto-paid on the 1st
            </button>
          </div>
          {cashPayouts.length === 0 ? (
            <div className="pf-empty">
              <div className="pf-empty__title">No payouts yet</div>
              <p className="pf-empty__sub">
                Commission payouts are sent automatically on the 1st of each month once your cleared
                balance meets the minimum.
              </p>
            </div>
          ) : (
            <div className="pf-table-wrap">
              <table className="pf-table">
                <thead>
                  <tr>
                    <th className="when">Date</th>
                    <th>Method</th>
                    <th className="num">Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {cashPayouts.map((p: any) => {
                    const isPaid = String(p.status).toLowerCase() === 'paid'
                    return (
                      <tr key={p.id}>
                        <td className="when mono">{fmtAffDate(p.createdAt)}</td>
                        <td>{p.payoutMethod || '—'}</td>
                        <td className="num mono pf-prof__pos">{fmtMoney(Number(p.amount ?? 0) / 100)}</td>
                        <td>
                          <span className={`pf-aff__status pf-aff__status--${isPaid ? 'paid' : 'processing'}`}>
                            {isPaid ? 'Paid' : 'Processing'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  )
}

function LiveWallet({ aff }: { aff: any }) {
  const spendable = Number(aff?.creditSpendableBalanceCents ?? 0) / 100
  const available = Number(aff?.availableBalance ?? 0) / 100
  const aging = Math.max(0, available - spendable)

  const [balance, setBalance] = useState(spendable)
  useEffect(() => setBalance(spendable), [spendable])

  const ptDay = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', day: 'numeric' }).format(new Date()),
  )
  const gapLocked = Number.isFinite(ptDay) && ptDay <= 8

  const [walletCat, setWalletCat] = useState<'Gas' | 'Electric'>('Gas')
  const catalog = V4_MARKET_ACCOUNTS.filter((a) => a.styleLabel === walletCat)

  const [modalSize, setModalSize] = useState<string | null>(null)
  const [modalStyle, setModalStyle] = useState<'Gas' | 'Electric'>('Gas')
  const [modalProvider, setModalProvider] = useState<'wealthcharts' | 'volumetrica' | null>(null)

  const modalAccount = modalSize
    ? V4_MARKET_ACCOUNTS.find((a) => a.styleLabel === modalStyle && a.sizeLabel === modalSize) ?? null
    : null

  const providerName = (p?: string | null) =>
    p === 'wealthcharts' ? 'WealthCharts' : p === 'volumetrica' ? 'DeepCharts' : '—'
  const REDEMPTIONS_TRACKED_SINCE_MS = Date.parse('2026-07-21T00:00:00-07:00')
  const redemptionHistory: any[] = (Array.isArray(aff?.payoutHistory) ? aff.payoutHistory : []).filter(
    (p: any) =>
      p?.payoutKind === 'commission_credit'
      && Date.parse(p?.createdAt ?? '') >= REDEMPTIONS_TRACKED_SINCE_MS,
  )
  const [buying, setBuying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [granted, setGranted] = useState<{ acct: V4MarketAccount; accountId: string; chargedUsd: number; provider: string } | null>(null)

  const sizeKeyOf = (n: number) => (n >= 150000 ? '150k' : n >= 100000 ? '100k' : n >= 50000 ? '50k' : '25k')

  const tierOf = (a: V4MarketAccount) => ({
    accountStyle: (a.styleLabel === 'Electric' ? 'street' : 'track') as 'track' | 'street',
    billingStyle: 'standard' as const,
  })
  const priceOf = (a: V4MarketAccount) => walletDiscountedPrice(a.priceUsd, tierOf(a))
  const rateOf = (a: V4MarketAccount) => walletPromoRateForTier(tierOf(a))
  const anyPromo = catalog.some((a) => rateOf(a) > 0)

  const buy = async () => {
    if (buying || !modalAccount || !modalProvider) return
    const a = modalAccount
    const chosenProvider = modalProvider
    setBuying(true)
    setError(null)
    try {
      const res = await fetch('/api/affiliate/redeem-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountSize: sizeKeyOf(a.accountSize),
          billingStyle: 'standard',
          accountStyle: a.styleLabel === 'Electric' ? 'street' : 'track',
          provider: chosenProvider,
          idempotencyToken: crypto.randomUUID(),
        }),
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok || !data?.ok) throw new Error(data?.error || 'Redemption failed. Please try again.')

      const chargedUsd = Number(data?.amountCents) > 0 ? Number(data.amountCents) / 100 : priceOf(a)
      setGranted({ acct: a, accountId: String(data?.accountId ?? ''), chargedUsd, provider: String(data?.provider || chosenProvider) })
      setBalance((b) => Math.max(0, b - chargedUsd))
      setModalSize(null)
    } catch (e: any) {
      setError(e?.message || 'Redemption failed. Please try again.')
    } finally {
      setBuying(false)
    }
  }

  return (
    <>
      { }
      <div className="pf-card pf-card--accent">
        <div className="pf-card__head">
          <div className="pf-card__title">Wallet - spend your commission credit</div>
          <Icon name="share" className="pf-prof__head-icon" />
        </div>
        <div className="pf-mkt__credit">
          <div className="pf-mkt__credit-main">
            <div className="pf-card__label">Spendable credit</div>
            <div className="pf-mkt__credit-val is-pos">{fmtMoney(balance)}</div>
            <div className="pf-aff__stat-hint">Cleared and aged {COMMISSION_CREDIT_MIN_AGE_DAYS}+ days</div>
          </div>
          <div className="pf-mkt__credit-sub">
            <div className="pf-card__label">Still aging</div>
            <div className="pf-mkt__credit-pending">{fmtMoney(aging)}</div>
            <div className="pf-aff__stat-hint">
              Becomes spendable {COMMISSION_CREDIT_MIN_AGE_DAYS} days after it is earned
            </div>
          </div>
        </div>
        <p className="pf-prof__reflink-note" style={{ marginTop: 14 }}>
          Turn earned commission into a Gas evaluation instead of cashing out. The account is granted
          instantly and the price is deducted from your balance. No card, no checkout.
        </p>
      </div>

      { }
      {gapLocked && (
        <div className="pf-card" role="status">
          <div className="pf-card__head">
            <div className="pf-card__title">Wallet paused - payout processing</div>
            <span className="pf-reset__badge">Reopens on the 9th</span>
          </div>
          <p className="pf-prof__reflink-note">
            Purchases are paused during the first 8 days of each month while affiliate payouts
            process. Your balance is safe. Redemptions reopen on the 9th (Pacific time).
          </p>
        </div>
      )}

      { }
      {granted && (
        <div className="pf-mkt__success" role="status" aria-live="polite">
          <Icon name="check" className="pf-mkt__success-icon" />
          <div>
            <div className="pf-mkt__success-title">
              {granted.acct.styleLabel} {granted.acct.sizeLabel} evaluation granted on {providerName(granted.provider)}
            </div>
            <div className="pf-mkt__success-sub">
              {fmtMoney(granted.chargedUsd)} was deducted from your commission credit.
              {granted.accountId ? ` Account ${granted.accountId} is provisioning - ` : ' '}
              check the Accounts tab and your email for platform credentials.
            </div>
          </div>
        </div>
      )}
      {error && (
        <div className="pf-card" role="alert">
          <p className="pf-prof__reflink-note" style={{ color: '#ff8fa3', margin: 0 }}>{error}</p>
        </div>
      )}

      {
 }
      <div className="pf-tabs pf-mkt__seg" role="tablist" aria-label="Wallet catalog">
        {(['Gas', 'Electric'] as const).map((c) => (
          <button
            key={c}
            type="button"
            role="tab"
            aria-selected={walletCat === c}
            className={`pf-tab ${walletCat === c ? 'active' : ''}`}
            onClick={() => setWalletCat(c)}
          >
            {c}
          </button>
        ))}
      </div>
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">{walletCat} evaluations</div>
          <div className="pf-card__label">{catalog.length} sizes</div>
        </div>
        <div className="pf-v4__grid pf-mkt__grid">
          {catalog.map((a) => {
            const price = priceOf(a)
            const rate = rateOf(a)
            const onPromo = rate > 0 && price < a.priceUsd
            const affordable = balance >= price
            const shortBy = price - balance
            const disabled = gapLocked || !affordable || buying
            return (
              <div className="pf-mkt__card" key={a.productKey}>
                <div className="pf-mkt__card-head">
                  <span className={`pf-mkt__badge pf-mkt__badge--${a.styleLabel.toLowerCase()}`}>
                    {a.styleLabel}
                  </span>
                  <span className="pf-mkt__size">{a.sizeLabel}</span>
                </div>
                <div className="pf-mkt__price">
                  {onPromo ? (
                    <>
                      <span style={{ textDecoration: 'line-through', opacity: 0.5, fontSize: '0.72em', marginRight: 7 }}>
                        {fmtMoney(a.priceUsd)}
                      </span>
                      {fmtMoney(price)}
                      <span style={{ marginLeft: 8, fontSize: '0.6em', fontWeight: 700, letterSpacing: '0.03em', color: '#7ee08a', textTransform: 'uppercase' }}>
                        {Math.round(rate * 100)}% off
                      </span>
                    </>
                  ) : (
                    fmtMoney(price)
                  )}
                </div>
                <div className="pf-mkt__note">{a.note}</div>
                {
 }
                <button
                  type="button"
                  className="pf-aff__submit pf-mkt__buy"
                  disabled={disabled}
                  onClick={() => {
                    setModalSize(a.sizeLabel)
                    setModalStyle(walletCat)
                    setModalProvider(null)
                    setError(null)
                  }}
                  aria-label={
                    gapLocked
                      ? 'Wallet paused until the 9th'
                      : affordable
                        ? `Buy ${a.styleLabel} ${a.sizeLabel} with credit`
                        : `Need ${fmtMoney(shortBy)} more credit for ${a.styleLabel} ${a.sizeLabel}`
                  }
                >
                  {gapLocked
                    ? 'Paused until the 9th'
                    : affordable
                      ? 'Buy with credit'
                      : `Need ${fmtMoney(shortBy)} more credit`}
                </button>
              </div>
            )
          })}
        </div>
        <p className="pf-prof__reflink-note" style={{ marginTop: 14 }}>
          {anyPromo
            ? `The live ${ACTIVE_PROMO.shortLabel} site promo is applied automatically — one account per purchase, deducted from your commission credit.`
            : 'Redemptions are one account per purchase, deducted at the full sticker price.'}{' '}
          Your new evaluation follows the same rules and payout terms as any purchased account.
        </p>
      </div>

      {

 }
      {modalAccount && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm redemption"
          style={{
            position: 'fixed', inset: 0, zIndex: 1000, display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,0.72)', padding: 16,
          }}
          onClick={() => { if (!buying) setModalSize(null) }}
        >
          <div
            className="pf-card"
            style={{ width: 'min(460px, 100%)', margin: 0, maxHeight: '90dvh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pf-card__head">
              <div className="pf-card__title">Confirm redemption</div>
              <div className="pf-card__label">Paid with commission credit</div>
            </div>

            { }
            <div className="pf-mkt__card-head" style={{ marginBottom: 4 }}>
              <span className={`pf-mkt__badge pf-mkt__badge--${modalStyle.toLowerCase()}`}>{modalStyle}</span>
              <span className="pf-mkt__size">{modalAccount.sizeLabel}</span>
            </div>
            <div className="pf-mkt__price" style={{ marginBottom: 2 }}>{fmtMoney(priceOf(modalAccount))}</div>
            <div className="pf-aff__stat-hint" style={{ marginBottom: 14 }}>{modalAccount.note}</div>

            { }
            <div className="pf-card__label" style={{ marginBottom: 6 }}>Account type</div>
            <div className="pf-tabs pf-mkt__seg" role="tablist" aria-label="Account type" style={{ marginBottom: 14 }}>
              {(['Gas', 'Electric'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  role="tab"
                  aria-selected={modalStyle === c}
                  className={`pf-tab ${modalStyle === c ? 'active' : ''}`}
                  onClick={() => setModalStyle(c)}
                >
                  {c}
                </button>
              ))}
            </div>

            { }
            <div className="pf-card__label" style={{ marginBottom: 6 }}>Trading platform (required)</div>
            <div className="pf-tabs pf-mkt__seg" role="tablist" aria-label="Trading platform" style={{ marginBottom: 6 }}>
              {([['wealthcharts', 'WealthCharts'], ['volumetrica', 'DeepCharts (DXfeed)']] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  role="tab"
                  aria-selected={modalProvider === val}
                  className={`pf-tab ${modalProvider === val ? 'active' : ''}`}
                  onClick={() => setModalProvider(val)}
                >
                  {label}
                </button>
              ))}
            </div>
            {!modalProvider && (
              <p className="pf-aff__stat-hint" style={{ marginBottom: 10 }}>
                Choose the platform your evaluation is created on to continue.
              </p>
            )}

            { }
            <div className="pf-aff__stat-hint" style={{ margin: '8px 0 14px' }}>
              Credit spent: <strong>{fmtMoney(priceOf(modalAccount))}</strong>
              {' · '}Balance after: <strong>{fmtMoney(Math.max(0, balance - priceOf(modalAccount)))}</strong>
            </div>

            {error && (
              <p className="pf-prof__reflink-note" style={{ color: '#ff8fa3', margin: '0 0 12px' }}>{error}</p>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="pf-aff__submit pf-mkt__buy"
                disabled={buying || !modalProvider || balance < priceOf(modalAccount)}
                onClick={buy}
                aria-label={`Confirm: spend ${fmtMoney(priceOf(modalAccount))} credit on ${modalStyle} ${modalAccount.sizeLabel}`}
              >
                {buying
                  ? 'Granting…'
                  : balance < priceOf(modalAccount)
                    ? `Need ${fmtMoney(priceOf(modalAccount) - balance)} more credit`
                    : `Confirm ${fmtMoney(priceOf(modalAccount))}`}
              </button>
              <button
                type="button"
                className="pf-aff__submit pf-mkt__buy"
                style={{ opacity: 0.65 }}
                disabled={buying}
                onClick={() => setModalSize(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Redemption history</div>
          <div className="pf-card__label">{redemptionHistory.length} total</div>
        </div>
        {redemptionHistory.length === 0 ? (
          <div className="pf-empty">
            <div className="pf-empty__title">No redemptions yet</div>
            <p className="pf-empty__sub">
              Accounts you buy with commission credit will show here with the platform, amount
              deducted, and status.
            </p>
          </div>
        ) : (
          <div className="pf-table-wrap">
            <table className="pf-table">
              <thead>
                <tr>
                  <th className="when">Date</th>
                  <th>Account</th>
                  <th>Platform</th>
                  <th className="num">Credit spent</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {redemptionHistory.map((p: any) => {
                  const s = String(p.status).toLowerCase()
                  const label = s === 'paid' ? 'Granted' : s === 'failed' ? 'Failed' : 'Processing'
                  return (
                    <tr key={p.id}>
                      <td className="when mono">{fmtAffDate(p.createdAt)}</td>
                      <td>
                        {(p.grantedAccountSize || '—').toUpperCase()} {p.grantedBillingStyle || ''}
                        {p.grantedAccountId ? (
                          <span className="pf-aff__stat-hint" style={{ display: 'block' }}>{p.grantedAccountId}</span>
                        ) : null}
                      </td>
                      <td>{providerName(p.grantedAccountProvider)}</td>
                      <td className="num mono">{fmtMoney(Number(p.amount ?? 0) / 100)}</td>
                      <td>
                        {s === 'failed' ? (
                          <span className="pf-aff__status" style={{ color: '#ff8fa3' }}>Failed — nothing charged</span>
                        ) : (
                          <span className={`pf-aff__status pf-aff__status--${s === 'paid' ? 'paid' : 'processing'}`}>
                            {label}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

function LiveAccountRequests() {
  const [data, setData] = useState<any | null>(null)
  const [loadingReqs, setLoadingReqs] = useState(true)
  const [type, setType] = useState<'giveaway' | 'personal'>('giveaway')
  const [style, setStyle] = useState<'track' | 'street'>('track')
  const [size, setSize] = useState<number>(50000)
  const [qty, setQty] = useState<number>(1)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState(false)

  const load = async () => {
    try {
      const res = await fetch('/api/affiliate/account-requests', { cache: 'no-store' })
      const json = await res.json().catch(() => ({}))
      if (res.ok) setData(json)
    } finally {
      setLoadingReqs(false)
    }
  }
  useEffect(() => {
    load()

  }, [])

  const nextAt: string | null = data?.nextEligible?.[type] ?? null
  const locked = !!nextAt
  const cooldownDays = Number(data?.cooldownDays ?? 15)
  const requests: any[] = Array.isArray(data?.requests) ? data.requests : []

  const submit = async () => {
    if (submitting || locked) return
    setSubmitting(true)
    setError(null)
    setSubmitted(false)
    try {
      const res = await fetch('/api/affiliate/account-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, accountSize: size, accountStyle: style, quantity: qty }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'Request failed')
      setSubmitted(true)
      await load()
    } catch (e: any) {
      setError(e?.message || 'Request failed')
    } finally {
      setSubmitting(false)
    }
  }

  const [cancelingId, setCancelingId] = useState<number | null>(null)
  const cancelsUsed = Number(data?.cancelsUsed ?? 0)
  const cancelLimit = Number(data?.cancelLimit ?? 2)
  const cancelsLeft = Math.max(0, cancelLimit - cancelsUsed)

  const cancelRequest = async (id: number) => {
    if (cancelingId != null) return
    setCancelingId(id)
    setError(null)
    try {
      const res = await fetch('/api/affiliate/account-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', requestId: id }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'Could not cancel')
      await load()
    } catch (e: any) {
      setError(e?.message || 'Could not cancel')
    } finally {
      setCancelingId(null)
    }
  }

  const fmtShort = (iso: string) =>
    new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

  const Seg = ({ items, value, onPick }: { items: { key: string; label: string }[]; value: string; onPick: (k: any) => void }) => (
    <div className="pf-tabs pf-mkt__seg" role="tablist">
      {items.map((i) => (
        <button
          key={i.key}
          type="button"
          role="tab"
          aria-selected={value === i.key}
          className={`pf-tab ${value === i.key ? 'active' : ''}`}
          onClick={() => onPick(i.key)}
        >
          {i.label}
        </button>
      ))}
    </div>
  )

  return (
    <>
      <div className="pf-card pf-card--accent">
        <div className="pf-card__head">
          <div className="pf-card__title">Request an account</div>
          <span className="pf-reset__badge">1 per type / {cooldownDays} days</span>
        </div>
        <p className="pf-prof__reflink-note">
          Request a free evaluation for a giveaway to your audience, or one for personal use. Each
          type can be requested once every {cooldownDays} days; requests are reviewed and granted to
          your account, with platform credentials sent by email. Cancelling a pending request frees
          your slot ({cancelsLeft} of {cancelLimit} cancels left this cycle).
        </p>

        <div style={{ marginTop: 14 }}>
          <div className="pf-card__label" style={{ marginBottom: 6 }}>Request type</div>
          <Seg
            items={[{ key: 'giveaway', label: 'Giveaway' }, { key: 'personal', label: 'Personal' }]}
            value={type}
            onPick={setType}
          />
          <div className="pf-card__label" style={{ margin: '12px 0 6px' }}>Account style</div>
          <Seg
            items={[{ key: 'track', label: 'Gas' }, { key: 'street', label: 'Electric' }]}
            value={style}
            onPick={setStyle}
          />
          <div className="pf-card__label" style={{ margin: '12px 0 6px' }}>Size</div>
          <Seg
            items={[
              { key: '25000', label: '25K' },
              { key: '50000', label: '50K' },
              { key: '100000', label: '100K' },
              { key: '150000', label: '150K' },
            ]}
            value={String(size)}
            onPick={(k: string) => setSize(Number(k))}
          />
          <div className="pf-card__label" style={{ margin: '12px 0 6px' }}>Quantity (up to 5 accounts)</div>
          <Seg
            items={[1, 2, 3, 4, 5].map((n) => ({ key: String(n), label: String(n) }))}
            value={String(qty)}
            onPick={(k: string) => setQty(Number(k))}
          />
        </div>

        {locked && nextAt && (
          <p className="pf-prof__reflink-note" style={{ marginTop: 12 }}>
            Your next {type} request unlocks {fmtShort(nextAt)}.
          </p>
        )}
        {submitted && (
          <div className="pf-mkt__success" role="status" style={{ marginTop: 12 }}>
            <Icon name="check" className="pf-mkt__success-icon" />
            <div>
              <div className="pf-mkt__success-title">Request submitted</div>
              <div className="pf-mkt__success-sub">
                The team reviews requests quickly. Once approved, the account is granted and your
                credentials arrive by email.
              </div>
            </div>
          </div>
        )}
        {error && (
          <p className="pf-prof__reflink-note" style={{ marginTop: 12, color: '#ff8fa3' }}>{error}</p>
        )}

        <button
          type="button"
          className="pf-aff__submit pf-mkt__buy"
          style={{ marginTop: 14 }}
          disabled={submitting || locked || loadingReqs}
          onClick={submit}
        >
          {submitting
            ? 'Submitting...'
            : locked && nextAt
              ? `Available ${fmtShort(nextAt)}`
              : `Request ${qty} x ${style === 'street' ? 'Electric' : 'Gas'} ${size / 1000}K (${type})`}
        </button>
      </div>

      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Your requests</div>
          <div className="pf-card__label">{requests.length}</div>
        </div>
        {requests.length === 0 ? (
          <div className="pf-empty">
            <div className="pf-empty__title">No requests yet</div>
            <p className="pf-empty__sub">Submit your first giveaway or personal account request above.</p>
          </div>
        ) : (
          <div className="pf-table-wrap">
            <table className="pf-table">
              <thead>
                <tr>
                  <th className="when">Date</th>
                  <th>Type</th>
                  <th>Account</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r: any) => {
                  const s = String(r.status)
                  const paid = s === 'granted'
                  return (
                    <tr key={r.id}>
                      <td className="when mono">{fmtAffDate(r.created_at)}</td>
                      <td>{r.request_type === 'giveaway' ? 'Giveaway' : r.request_type === 'code_change' ? 'Code change' : 'Personal'}</td>
                      <td className="mono">
                        {r.request_type === 'code_change'
                          ? String(r.note || '').replace(/^code_request:/, '').split(' ')[0]
                          : `${Number(r.quantity ?? 1) > 1 ? `${r.quantity} x ` : ''}${(Number(r.account_size) / 1000).toFixed(0)}K ${r.account_style === 'street' ? 'Electric' : 'Gas'}`}
                      </td>
                      <td>
                        <span className={`pf-aff__status pf-aff__status--${paid ? 'paid' : 'processing'}`}>
                          {s === 'granted' ? 'Granted' : s === 'partial' ? `Granted ${r.granted_count ?? 0}/${r.quantity ?? 1}` : s === 'denied' ? 'Denied' : s === 'cancelled' ? 'Cancelled' : 'Pending review'}
                        </span>
                        {s === 'pending' && (
                          <button
                            type="button"
                            className="pf-prof__copy"
                            style={{ marginLeft: 8 }}
                            disabled={cancelingId != null || cancelsLeft <= 0}
                            title={cancelsLeft <= 0 ? `Cancel limit reached (${cancelLimit} per ${data?.cooldownDays ?? 15} days)` : 'Cancel this request and free your slot'}
                            onClick={() => cancelRequest(Number(r.id))}
                          >
                            {cancelingId === Number(r.id) ? 'Cancelling...' : 'Cancel'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

function ChangeCodeCard({ currentCode }: { currentCode: string }) {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const [suggestions, setSuggestions] = useState<string[]>([])
  const [canRequest, setCanRequest] = useState(false)
  const [requested, setRequested] = useState<string | null>(null)

  const clean = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')

  const submit = async () => {
    if (saving || clean.length < 3) return
    setSaving(true)
    setError(null)
    setSuggestions([])
    setCanRequest(false)
    setRequested(null)
    try {
      const res = await fetch('/api/affiliate/change-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newCode: clean }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (json?.taken) {
          setSuggestions(Array.isArray(json.suggestions) ? json.suggestions : [])
          setCanRequest(!!json.canRequestReview)
        }
        throw new Error(json?.error || 'Could not change code')
      }
      setDone(String(json.affiliateCode || clean))
      setValue('')
    } catch (e: any) {
      setError(e?.message || 'Could not change code')
    } finally {
      setSaving(false)
    }
  }

  const requestReview = async () => {
    if (saving || clean.length < 3) return
    setSaving(true)
    try {
      const res = await fetch('/api/affiliate/change-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newCode: clean, requestReview: true }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || 'Could not send the request')
      setRequested(String(json.code || clean))
      setError(null)
      setSuggestions([])
      setCanRequest(false)
    } catch (e: any) {
      setError(e?.message || 'Could not send the request')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="pf-card">
      <div className="pf-card__head">
        <div className="pf-card__title">Change your code</div>
        <span className="pf-reset__badge">Once every 30 days</span>
      </div>
      <p className="pf-prof__reflink-note">
        Rename {done || currentCode} to something your audience recognizes (letters and numbers,
        3-20 characters). Your link and past referrals carry over automatically; the old code stops
        working immediately.
      </p>
      <div className="pf-prof__reflink" style={{ marginTop: 12 }}>
        <input
          className="pf-prof__reflink-url mono"
          style={{ background: 'transparent', border: 'none', outline: 'none', color: 'inherit', width: '100%' }}
          placeholder="NEWCODE"
          value={value}
          maxLength={20}
          onChange={(e) => setValue(e.target.value)}
          aria-label="New affiliate code"
        />
        <button
          type="button"
          className="pf-prof__copy"
          disabled={saving || clean.length < 3 || clean === String(done || currentCode).toUpperCase()}
          onClick={submit}
        >
          {saving ? 'Saving...' : 'Change code'}
        </button>
      </div>
      {clean && clean !== value.trim().toUpperCase() && (
        <p className="pf-prof__reflink-note" style={{ marginTop: 8 }}>
          Will be saved as <span className="mono">{clean}</span>
        </p>
      )}
      {done && (
        <p className="pf-prof__reflink-note" style={{ marginTop: 8, color: '#34d399' }}>
          Code changed to {done}. Your referral link now uses it.
        </p>
      )}
      {error && (
        <p className="pf-prof__reflink-note" style={{ marginTop: 8, color: '#ff8fa3' }}>{error}</p>
      )}
      {suggestions.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div className="pf-card__label" style={{ marginBottom: 6 }}>Available right now</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {suggestions.map((sug) => (
              <button
                key={sug}
                type="button"
                className="pf-tab"
                onClick={() => { setValue(sug); setSuggestions([]); setCanRequest(false); setError(null) }}
              >
                {sug}
              </button>
            ))}
          </div>
        </div>
      )}
      {canRequest && !requested && (
        <button
          type="button"
          className="pf-aff__submit pf-mkt__buy"
          style={{ marginTop: 10 }}
          disabled={saving}
          onClick={requestReview}
        >
          Request {clean} anyway (team review)
        </button>
      )}
      {requested && (
        <p className="pf-prof__reflink-note" style={{ marginTop: 8, color: '#34d399' }}>
          Request for {requested} sent. The team will review it and your code updates automatically if approved.
        </p>
      )}
    </div>
  )
}

function BuyConfirmModal({
  title,
  priceUsd,
  creditBefore,
  onConfirm,
  onCancel,
}: {
  title: string
  priceUsd: number
  creditBefore: number
  onConfirm: () => void
  onCancel: () => void
}) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const creditAfter = creditBefore - priceUsd

  useEffect(() => {
    confirmRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel()
        return
      }
      if (e.key === 'Tab' && cardRef.current) {
        const focusables = cardRef.current.querySelectorAll<HTMLElement>(
          'button, [href], select, input, [tabindex]:not([tabindex="-1"])',
        )
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [onCancel])

  return (
    <div className="pf-modal-root" role="dialog" aria-modal="true" aria-label={`Confirm purchase of ${title}`}>
      <div className="pf-modal__scrim" onClick={onCancel} />
      <div className="pf-modal pf-modal--narrow" ref={cardRef}>
        <div className="pf-modal__head">
          <div>
            <div className="pf-v4__eyebrow">Marketplace</div>
            <h2 className="pf-modal__title">Confirm purchase</h2>
            <p className="pf-modal__sub">
              You will be using your commission credit to buy this.
            </p>
          </div>
          <button className="pf-modal__close" type="button" aria-label="Close" onClick={onCancel}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="pf-modal__body">
          <div className="pf-modal__summary">
            <div className="pf-modal__summary-row">
              <span className="lbl">Buying</span>
              <span className="val">{title}</span>
            </div>
            <div className="pf-modal__summary-row">
              <span className="lbl">Price</span>
              <span className="val">{fmtMoney(priceUsd)}</span>
            </div>
            <div className="pf-modal__summary-row pf-modal__summary-row--total">
              <span className="lbl">This will use</span>
              <span className="val">{fmtMoney(priceUsd)} of your commission credit</span>
            </div>
            <div className="pf-modal__summary-row">
              <span className="lbl">Credit after purchase</span>
              <span className="val">{fmtMoney(creditAfter)}</span>
            </div>
          </div>
        </div>

        <div className="pf-modal__foot pf-modal__foot--actions">
          <button className="pf-modal__cancel" type="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="pf-modal__cta" type="button" ref={confirmRef} onClick={onConfirm}>
            Confirm
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  )
}

function DemoAffiliate() {
  const [tab, setTab] = useState<AffTab>('overview')
  const [copied, setCopied] = useState(false)

  const [requests, setRequests] = useState<V4GiveawayRequest[]>(V4_GIVEAWAY_SEED)
  const [form, setForm] = useState({
    type: 'Gas' as V4GiveawayRequest['type'],
    size: '50K',
    quantity: 1,
    needed: '',
    reason: '',
  })

  const [savedCode, setSavedCode] = useState('JORDAN')
  const [codeDraft, setCodeDraft] = useState('JORDAN')
  const [codeSaved, setCodeSaved] = useState(false)
  const avail = codeAvailability(codeDraft, savedCode)

  const saveCode = () => {
    if (avail !== 'available') return
    setSavedCode(codeDraft.trim().toUpperCase())
    setCodeSaved(true)
    setTimeout(() => setCodeSaved(false), 1600)
  }

  const [credit, setCredit] = useState(V4_AFF_CREDIT.available)
  const pendingCredit = V4_AFF_CREDIT.pending
  const [boughtKey, setBoughtKey] = useState<string | null>(null)
  const [bought, setBought] = useState<V4MarketAccount | null>(null)

  const [boughtPowerKey, setBoughtPowerKey] = useState<string | null>(null)
  const [boughtPower, setBoughtPower] = useState<V4MarketPowerUp | null>(null)

  const BOOST_STEP = V4_BALANCE_BOOST?.stepUsd ?? 100
  const [boostAmount, setBoostAmount] = useState(1000)
  const [boostDone, setBoostDone] = useState(false)
  const [boughtBoost, setBoughtBoost] = useState<{ added: number; cost: number } | null>(null)

  type MarketCat = 'powerups' | 'Electric' | 'Gas' | 'Diesel'
  const [marketCat, setMarketCat] = useState<MarketCat>('Electric')
  const MARKET_CATS: { key: MarketCat; label: string }[] = [
    { key: 'powerups', label: 'Power-Ups' },
    { key: 'Electric', label: 'Electric' },
    { key: 'Gas', label: 'Gas' },
    { key: 'Diesel', label: 'Diesel' },
  ]

  const buyWithCredit = (acct: V4MarketAccount) => {
    if (credit < acct.priceUsd) return
    setCredit((c) => c - acct.priceUsd)
    setBoughtKey(acct.productKey)
    setBought(acct)
    setBoughtPower(null)
    setTimeout(() => setBoughtKey((k) => (k === acct.productKey ? null : k)), 4000)
  }

  const buyPowerWithCredit = (pw: V4MarketPowerUp) => {
    if (credit < pw.priceUsd) return
    setCredit((c) => c - pw.priceUsd)
    setBoughtPowerKey(pw.id)
    setBoughtPower(pw)
    setBought(null)
    setBoughtBoost(null)
    setTimeout(() => setBoughtPowerKey((k) => (k === pw.id ? null : k)), 4000)
  }

  const buyBoostWithCredit = (added: number, cost: number) => {
    if (cost <= 0 || credit < cost) return
    setCredit((c) => c - cost)
    setBoughtBoost({ added, cost })
    setBoostDone(true)
    setBought(null)
    setBoughtPower(null)
    setTimeout(() => setBoostDone(false), 4000)
  }

  type PendingBuy = {
    title: string
    priceUsd: number
    confirm: () => void
  }
  const [pendingBuy, setPendingBuy] = useState<PendingBuy | null>(null)

  const askBuyAccount = (acct: V4MarketAccount) => {
    if (credit < acct.priceUsd) return
    setPendingBuy({
      title: `${acct.styleLabel} ${acct.sizeLabel} account`,
      priceUsd: acct.priceUsd,
      confirm: () => buyWithCredit(acct),
    })
  }

  const askBuyPower = (pw: V4MarketPowerUp) => {
    if (credit < pw.priceUsd) return
    setPendingBuy({
      title: pw.name,
      priceUsd: pw.priceUsd,
      confirm: () => buyPowerWithCredit(pw),
    })
  }

  const askBuyBoost = (added: number, cost: number) => {
    if (cost <= 0 || credit < cost) return
    setPendingBuy({
      title: `Balance Boost - add ${fmtMoney(added)} to balance`,
      priceUsd: cost,
      confirm: () => buyBoostWithCredit(added, cost),
    })
  }

  const promoLive = ACTIVE_PROMO.live
  const effectiveRate = promoLive ? ACTIVE_PROMO.rate : STANDARD_AFF_RATE
  const effectivePct = Math.round(effectiveRate * 100)

  const copy = () => {
    try {
      navigator.clipboard?.writeText(`https://${V4_AFF_LINK}`)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {

    }
  }

  const submitRequest = (e: React.FormEvent) => {
    e.preventDefault()
    const row: V4GiveawayRequest = {
      id: `g-${Date.now().toString(36)}`,
      type: form.type,
      size: form.size,
      quantity: Math.max(1, Number(form.quantity) || 1),
      needed: form.needed || 'Flexible',
      reason: form.reason.trim() || 'No reason provided.',
      status: 'Pending',
    }
    setRequests((prev) => [row, ...prev])
    setForm({ type: 'Gas', size: '50K', quantity: 1, needed: '', reason: '' })
    setTab('giveaway')
  }

  return (
    <>
      <AffiliateHead />

      {

 }
      {pendingBuy && (
        <BuyConfirmModal
          title={pendingBuy.title}
          priceUsd={pendingBuy.priceUsd}
          creditBefore={credit}
          onConfirm={() => {
            pendingBuy.confirm()
            setPendingBuy(null)
          }}
          onCancel={() => setPendingBuy(null)}
        />
      )}

      { }
      <div className="pf-card pf-card--accent">
        <div className="pf-card__head">
          <div className="pf-card__title">Your referral link</div>
          <Icon name="share" className="pf-prof__head-icon" />
        </div>
        <div className="pf-prof__reflink">
          <span className="pf-prof__reflink-url mono">{V4_AFF_LINK}</span>
          <button type="button" className="pf-prof__copy" onClick={copy}>
            <Icon name="copy" />
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="pf-prof__reflink-note">
          Earn commission on every funded account a referral activates. Share your link or any of your
          discount codes below.
        </p>
      </div>

      { }
      <div className="pf-tabs pf-aff__tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`pf-tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      { }
      {tab === 'overview' && (
        <>
          <div className="pf-v4__grid pf-aff__stats">
            {V4_AFF_STATS.map((s) => (
              <div className="pf-card pf-aff__stat" key={s.label}>
                <div className="pf-card__label">{s.label}</div>
                <div className={`pf-aff__stat-val ${s.pos ? 'is-pos' : ''}`}>{s.value}</div>
                {s.hint && <div className="pf-aff__stat-hint">{s.hint}</div>}
              </div>
            ))}
          </div>

          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">Commission earned</div>
              <div className="pf-card__label">Last 12 months</div>
            </div>
            <BalanceChart snapshots={V4_AFF_EARNINGS} />
          </div>
        </>
      )}

      { }
      {tab === 'codes' && (
        <div className="pf-v4__grid pf-v4__grid--2">
          { }
          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">Your code</div>
            </div>
            <p className="pf-prof__reflink-note" style={{ marginTop: 0 }}>
              You have one referral code. Rename it below — your followers get your discount and you
              earn commission when they use it at checkout.
            </p>
            <div className="pf-field">
              <label className="pf-field__label" htmlFor="aff-code">Code</label>
              <div className="pf-aff__code-row">
                <input
                  id="aff-code"
                  type="text"
                  className="pf-field__input mono"
                  value={codeDraft}
                  maxLength={20}
                  spellCheck={false}
                  onChange={(e) => { setCodeDraft(e.target.value.toUpperCase()); setCodeSaved(false) }}
                />
                <button
                  type="button"
                  className="pf-aff__submit pf-aff__code-save"
                  disabled={avail !== 'available' || codeDraft.trim().toUpperCase() === savedCode.toUpperCase()}
                  onClick={saveCode}
                >
                  {codeSaved ? 'Saved' : 'Save'}
                </button>
              </div>
              { }
              {avail === 'available' && (
                <span className="pf-aff__avail pf-aff__avail--ok">
                  {codeDraft.trim().toUpperCase() === savedCode.toUpperCase() ? 'Your current code' : 'Available'}
                </span>
              )}
              {avail === 'taken' && <span className="pf-aff__avail pf-aff__avail--bad">Taken</span>}
              {avail === 'invalid' && (
                <span className="pf-aff__avail pf-aff__avail--bad">3-20 letters/numbers, no spaces</span>
              )}
            </div>
            <p className="pf-prof__reflink-note">
              Active code: <span className="mono">{savedCode}</span> · checkout link{' '}
              <span className="mono">{BRAND.domain}/?ref={savedCode}</span>
            </p>
          </div>

          { }
          <div className="pf-card pf-card--accent">
            <div className="pf-card__head">
              <div className="pf-card__title">Active promo</div>
              {promoLive && <span className="pf-aff__status pf-aff__status--active">{ACTIVE_PROMO.code}</span>}
            </div>
            {promoLive ? (
              <>
                <div className="pf-aff__promo-rate">{effectivePct}% off</div>
                <p className="pf-prof__reflink-note">
                  Your code <span className="mono">{savedCode}</span> currently gives {effectivePct}% off,
                  matching the live {ACTIVE_PROMO.code} promo ({ACTIVE_PROMO.label}). While the site
                  promo is running, your code inherits the same discount automatically.
                </p>
              </>
            ) : (
              <>
                <div className="pf-aff__promo-rate">{effectivePct}% off</div>
                <p className="pf-prof__reflink-note">
                  No site promo is running right now, so your code <span className="mono">{savedCode}</span>{' '}
                  gives your standard affiliate rate of {effectivePct}% off. When a site promo goes live,
                  your code automatically inherits the bigger discount.
                </p>
              </>
            )}
            <p className="pf-prof__reflink-note">
              Site promo → your code inherits it. The discount applies at checkout automatically.
            </p>
          </div>
        </div>
      )}

      {

 }
      {tab === 'marketplace' && (
        <>
          { }
          <div className="pf-card pf-card--accent">
            <div className="pf-card__head">
              <div className="pf-card__title">Reinvest your commission credit</div>
              <Icon name="share" className="pf-prof__head-icon" />
            </div>
            <div className="pf-mkt__credit">
              <div className="pf-mkt__credit-main">
                <div className="pf-card__label">Available commission credit</div>
                <div className="pf-mkt__credit-val is-pos">{fmtMoney(credit)}</div>
                <div className="pf-aff__stat-hint">Spendable now</div>
              </div>
              <div className="pf-mkt__credit-sub">
                <div className="pf-card__label">Pending (aging)</div>
                <div className="pf-mkt__credit-pending">{fmtMoney(pendingCredit)}</div>
                <div className="pf-aff__stat-hint">
                  Becomes spendable after {COMMISSION_CREDIT_MIN_AGE_DAYS} days
                </div>
              </div>
            </div>
            <p className="pf-prof__reflink-note" style={{ marginTop: 14 }}>
              Put your commission to work. Buy power-ups or accounts with your earned credit instead
              of cashing out, then trade and request payouts like any funded trader. Both sections
              draw from the same balance above.
            </p>
          </div>

          {
 }
          {bought && (
            <div className="pf-mkt__success" role="status" aria-live="polite">
              <Icon name="check" className="pf-mkt__success-icon" />
              <div>
                <div className="pf-mkt__success-title">
                  {bought.styleLabel} {bought.sizeLabel} added to your accounts
                </div>
                <div className="pf-mkt__success-sub">
                  Switch to the Accounts tab to start trading. {fmtMoney(bought.priceUsd)} was applied
                  from your commission credit.
                </div>
              </div>
            </div>
          )}
          {boughtPower && (
            <div className="pf-mkt__success" role="status" aria-live="polite">
              <Icon name="check" className="pf-mkt__success-icon" />
              <div>
                <div className="pf-mkt__success-title">{boughtPower.name} added</div>
                <div className="pf-mkt__success-sub">
                  Activate it on an account from the Power-Ups tab. {fmtMoney(boughtPower.priceUsd)}{' '}
                  was applied from your commission credit.
                </div>
              </div>
            </div>
          )}
          {boughtBoost && (
            <div className="pf-mkt__success" role="status" aria-live="polite">
              <Icon name="check" className="pf-mkt__success-icon" />
              <div>
                <div className="pf-mkt__success-title">Balance Boost added</div>
                <div className="pf-mkt__success-sub">
                  {fmtMoney(boughtBoost.cost)} applied from your commission credit to add{' '}
                  {fmtMoney(boughtBoost.added)} to your balance.
                </div>
              </div>
            </div>
          )}

          {
 }
          <div className="pf-tabs pf-mkt__seg" role="tablist" aria-label="Marketplace catalog">
            {MARKET_CATS.map((c) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={marketCat === c.key}
                className={`pf-tab ${marketCat === c.key ? 'active' : ''}`}
                onClick={() => setMarketCat(c.key)}
              >
                {c.label}
              </button>
            ))}
          </div>

          { }
          {marketCat === 'powerups' && (
            <div className="pf-card">
              <div className="pf-card__head">
                <div className="pf-card__title">Power-Up catalog</div>
                <div className="pf-card__label">
                  {V4_MARKET_POWERUPS.length + (V4_BALANCE_BOOST ? 1 : 0)} power-ups
                </div>
              </div>
              <div className="pf-v4__grid pf-mkt__grid">
                {V4_MARKET_POWERUPS.map((pw) => {
                  const affordable = credit >= pw.priceUsd
                  const justBought = boughtPowerKey === pw.id
                  const shortBy = pw.priceUsd - credit
                  return (
                    <div className="pf-mkt__card pf-mkt__card--pup" key={pw.id}>
                      <div className="pf-mkt__card-head">
                        <span className="pf-mkt__pup-emblem">
                          <PowerIcon name={pw.icon} />
                        </span>
                        <span className="pf-mkt__price pf-mkt__price--sm">{fmtMoney(pw.priceUsd)}</span>
                      </div>
                      <div className="pf-mkt__pup-label">{pw.effectLabel}</div>
                      <div className="pf-mkt__pup-name">{pw.name}</div>
                      <div className="pf-mkt__note">{pw.effect}</div>
                      <button
                        type="button"
                        className={`pf-aff__submit pf-mkt__buy ${justBought ? 'is-done' : ''}`}
                        disabled={!affordable || justBought}
                        onClick={() => askBuyPower(pw)}
                        aria-label={
                          affordable
                            ? `Buy ${pw.name} with credit`
                            : `Need ${fmtMoney(shortBy)} more credit for ${pw.name}`
                        }
                      >
                        {justBought
                          ? 'Added'
                          : affordable
                            ? 'Buy with credit'
                            : `Need ${fmtMoney(shortBy)} more credit`}
                      </button>
                    </div>
                  )
                })}

                {

 }
                {V4_BALANCE_BOOST && (() => {
                  const boost = V4_BALANCE_BOOST

                  const cost = v4BalanceBoostCost(boostAmount, boost.ratePerDollar)
                  const affordable = cost > 0 && cost <= credit
                  const shortBy = cost - credit

                  const maxAffordable =
                    boost.ratePerDollar > 0
                      ? Math.floor(credit / boost.ratePerDollar / BOOST_STEP) * BOOST_STEP
                      : 0
                  const dec = () => setBoostAmount((a) => Math.max(BOOST_STEP, a - BOOST_STEP))
                  const inc = () => setBoostAmount((a) => a + BOOST_STEP)
                  const onInput = (raw: string) => {
                    const n = Math.floor((Number(raw) || 0) / BOOST_STEP) * BOOST_STEP
                    setBoostAmount(Math.max(BOOST_STEP, n))
                  }
                  return (
                    <div className="pf-mkt__card pf-mkt__card--pup pf-mkt__card--boost" key="balance-boost">
                      <div className="pf-mkt__card-head">
                        <span className="pf-mkt__pup-emblem">
                          <PowerIcon name={boost.icon} />
                        </span>
                        <span className="pf-mkt__boost-rate" aria-label={`Rate: ${boost.rateLabel}`}>
                          {boost.rateLabel}
                        </span>
                      </div>
                      <div className="pf-mkt__pup-label">{boost.effectLabel}</div>
                      <div className="pf-mkt__pup-name">{boost.name}</div>
                      <div className="pf-mkt__note">{boost.effect}</div>

                      { }
                      <label className="pf-mkt__boost-field-label" htmlFor="pf-boost-amount">
                        How much balance to add
                      </label>
                      <div className="pf-mkt__boost-stepper">
                        <button
                          type="button"
                          className="pf-mkt__boost-step"
                          onClick={dec}
                          disabled={boostAmount <= BOOST_STEP || boostDone}
                          aria-label="Decrease balance to add by $100"
                        >
                          -
                        </button>
                        <div className="pf-mkt__boost-input-wrap">
                          <span className="pf-mkt__boost-input-prefix" aria-hidden="true">$</span>
                          <input
                            id="pf-boost-amount"
                            className="pf-mkt__boost-input"
                            type="number"
                            inputMode="numeric"
                            min={BOOST_STEP}
                            step={BOOST_STEP}
                            value={boostAmount}
                            onChange={(e) => onInput(e.target.value)}
                            disabled={boostDone}
                            aria-label="Balance to add in US dollars, in $100 increments"
                          />
                        </div>
                        <button
                          type="button"
                          className="pf-mkt__boost-step"
                          onClick={inc}
                          disabled={boostDone}
                          aria-label="Increase balance to add by $100"
                        >
                          +
                        </button>
                      </div>

                      { }
                      <div className="pf-mkt__boost-cost" aria-live="polite">
                        Adds <strong>{fmtMoney(boostAmount)}</strong> to balance - costs{' '}
                        <strong className="pf-mkt__boost-cost-val">{fmtMoney(cost)}</strong> credit
                      </div>

                      <button
                        type="button"
                        className={`pf-aff__submit pf-mkt__buy ${boostDone ? 'is-done' : ''}`}
                        disabled={!affordable || boostDone}
                        onClick={() => askBuyBoost(boostAmount, cost)}
                        aria-label={
                          affordable
                            ? `Buy Balance Boost, add ${fmtMoney(boostAmount)} to balance for ${fmtMoney(cost)} credit`
                            : `Need ${fmtMoney(shortBy)} more credit for this Balance Boost`
                        }
                      >
                        {boostDone
                          ? 'Added'
                          : affordable
                            ? 'Buy with credit'
                            : maxAffordable >= BOOST_STEP
                              ? `Need ${fmtMoney(shortBy)} more credit`
                              : 'Not enough credit'}
                      </button>
                      {!affordable && !boostDone && maxAffordable >= BOOST_STEP && (
                        <button
                          type="button"
                          className="pf-mkt__boost-max"
                          onClick={() => setBoostAmount(maxAffordable)}
                          aria-label={`Set to the most you can afford, ${fmtMoney(maxAffordable)}`}
                        >
                          Use max you can afford ({fmtMoney(maxAffordable)})
                        </button>
                      )}
                    </div>
                  )
                })()}
              </div>
            </div>
          )}

          { }
          {marketCat !== 'powerups' && (() => {
            const accts = V4_MARKET_ACCOUNTS.filter((a) => a.styleLabel === marketCat)
            return (
              <div className="pf-card">
                <div className="pf-card__head">
                  <div className="pf-card__title">{marketCat} accounts</div>
                  <div className="pf-card__label">{accts.length} sizes</div>
                </div>
                <div className="pf-v4__grid pf-mkt__grid">
                  {accts.map((a) => {
                    const affordable = credit >= a.priceUsd
                    const justBought = boughtKey === a.productKey
                    const shortBy = a.priceUsd - credit
                    return (
                      <div className="pf-mkt__card" key={a.productKey}>
                        <div className="pf-mkt__card-head">
                          <span className={`pf-mkt__badge pf-mkt__badge--${a.styleLabel.toLowerCase()}`}>
                            {a.styleLabel}
                          </span>
                          <span className="pf-mkt__size">{a.sizeLabel}</span>
                        </div>
                        <div className="pf-mkt__price">{fmtMoney(a.priceUsd)}</div>
                        <div className="pf-mkt__note">{a.note}</div>
                        <button
                          type="button"
                          className={`pf-aff__submit pf-mkt__buy ${justBought ? 'is-done' : ''}`}
                          disabled={!affordable || justBought}
                          onClick={() => askBuyAccount(a)}
                          aria-label={
                            affordable
                              ? `Buy ${a.styleLabel} ${a.sizeLabel} with credit`
                              : `Need ${fmtMoney(shortBy)} more credit for ${a.styleLabel} ${a.sizeLabel}`
                          }
                        >
                          {justBought
                            ? 'Added'
                            : affordable
                              ? 'Buy with credit'
                              : `Need ${fmtMoney(shortBy)} more credit`}
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })()}

          { }
          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">How it works</div>
            </div>
            <div className="pf-mkt__steps">
              <div className="pf-mkt__step">
                <div className="pf-mkt__step-n">1</div>
                <div>
                  <div className="pf-mkt__step-title">Earn commission</div>
                  <div className="pf-mkt__step-body">
                    Every referral who activates a funded account builds your commission credit.
                  </div>
                </div>
              </div>
              <div className="pf-mkt__step">
                <div className="pf-mkt__step-n">2</div>
                <div>
                  <div className="pf-mkt__step-title">Reinvest into power-ups or accounts</div>
                  <div className="pf-mkt__step-body">
                    Spend that credit on a power-up or a trading account here instead of cashing out.
                    Commission must age {COMMISSION_CREDIT_MIN_AGE_DAYS} days before it is spendable.
                  </div>
                </div>
              </div>
              <div className="pf-mkt__step">
                <div className="pf-mkt__step-n">3</div>
                <div>
                  <div className="pf-mkt__step-title">Trade and request payouts</div>
                  <div className="pf-mkt__step-body">
                    Trade your new account and request payouts on the same terms as any funded trader.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      { }
      {tab === 'giveaway' && (
        <div className="pf-v4__grid pf-v4__grid--2">
          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">Request giveaway accounts</div>
            </div>
            <form className="pf-aff__form" onSubmit={submitRequest}>
              <div className="pf-aff__form-row">
                <div className="pf-field">
                  <label className="pf-field__label" htmlFor="gw-type">Account type</label>
                  <select
                    id="gw-type"
                    className="pf-field__input"
                    value={form.type}
                    onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as V4GiveawayRequest['type'] }))}
                  >
                    {GIVEAWAY_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="pf-field">
                  <label className="pf-field__label" htmlFor="gw-size">Size</label>
                  <select
                    id="gw-size"
                    className="pf-field__input"
                    value={form.size}
                    onChange={(e) => setForm((f) => ({ ...f, size: e.target.value }))}
                  >
                    {GIVEAWAY_SIZES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="pf-aff__form-row">
                <div className="pf-field">
                  <label className="pf-field__label" htmlFor="gw-qty">Quantity</label>
                  <input
                    id="gw-qty"
                    type="number"
                    min={1}
                    max={50}
                    className="pf-field__input"
                    value={form.quantity}
                    onChange={(e) => setForm((f) => ({ ...f, quantity: Number(e.target.value) }))}
                  />
                </div>
                <div className="pf-field">
                  <label className="pf-field__label" htmlFor="gw-when">When needed</label>
                  <input
                    id="gw-when"
                    type="text"
                    placeholder="e.g. Jun 30, 2026"
                    className="pf-field__input"
                    value={form.needed}
                    onChange={(e) => setForm((f) => ({ ...f, needed: e.target.value }))}
                  />
                </div>
              </div>
              <div className="pf-field">
                <label className="pf-field__label" htmlFor="gw-reason">Reason / justification</label>
                <textarea
                  id="gw-reason"
                  className="pf-field__input pf-aff__textarea"
                  placeholder="Tell us how you plan to use these accounts (giveaway, community promo, content, etc.)"
                  value={form.reason}
                  onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                />
              </div>
              <button type="submit" className="pf-aff__submit">Submit request</button>
            </form>
          </div>

          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">Your requests</div>
              <div className="pf-card__label">{requests.length}</div>
            </div>
            <div className="pf-table-wrap">
              <table className="pf-table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="num">Qty</th>
                    <th>Needed</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="sym">{r.type} {r.size}</td>
                      <td className="num mono">{r.quantity}</td>
                      <td className="when mono">{r.needed}</td>
                      <td>
                        <span className={`pf-aff__status pf-aff__status--${r.status.toLowerCase()}`}>
                          {r.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      { }
      {tab === 'network' && (
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Your network</div>
            <div className="pf-card__label">{V4_SUB_AFFILIATES.length} sub-affiliates</div>
          </div>
          <div className="pf-table-wrap">
            <table className="pf-table">
              <thead>
                <tr>
                  <th>Affiliate</th>
                  <th className="when">Joined</th>
                  <th className="num">Referrals</th>
                  <th className="num">Commission generated</th>
                </tr>
              </thead>
              <tbody>
                {V4_SUB_AFFILIATES.map((s) => (
                  <tr key={s.id}>
                    <td className="sym">{s.handle}</td>
                    <td className="when mono">{s.joined}</td>
                    <td className="num mono">{s.referrals}</td>
                    <td className="num mono pf-prof__pos">{s.generated}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      { }
      {tab === 'payouts' && (
        <div className="pf-card">
          <div className="pf-card__head">
            <div className="pf-card__title">Commission payouts</div>
            <button type="button" className="pf-prof__withdraw" disabled title="Preview only">
              Withdraw $2,310
            </button>
          </div>
          <div className="pf-table-wrap">
            <table className="pf-table">
              <thead>
                <tr>
                  <th className="when">Date</th>
                  <th>Method</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {V4_AFF_PAYOUTS.map((p) => (
                  <tr key={p.id}>
                    <td className="when mono">{p.date}</td>
                    <td>{p.method}</td>
                    <td className="num mono pf-prof__pos">{p.amount}</td>
                    <td>
                      <span className={`pf-aff__status pf-aff__status--${p.status}`}>
                        {p.status === 'paid' ? 'Paid' : 'Processing'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  )
}
