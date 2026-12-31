'use client'

import { useEffect, useState } from 'react'
import {
  V4_POWERS,
  V4_POWER_ELIGIBLE,
  v4PowerById,
  v4FundedAccounts,
  maskVolId,
  type V4Account,
  type V4Power,
  type V4PowerIcon,
  type V4PowerRarity,
  type V4OwnedPower,
} from './demo'
import { useIsLive } from './live/V4Mode'
import { useLivePowerups } from './live/hooks'
import { invalidateV4 } from './live/fetchers'
import Script from 'next/script'

import {
  PowerupPurchaseModal,
  AUTHNET_ACCEPT_JS_URL,
  type Powerup as PurchasePowerup,
} from '@/components/powerups/PowerupPurchaseModal'

const RARITY_META: Record<V4PowerRarity, { label: string; tint: string }> = {
  common: { label: 'Common', tint: 'rgba(244,244,246,0.7)' },
  rare: { label: 'Rare', tint: '#ff7a93' },
  legendary: { label: 'Legendary', tint: '#ff4d6d' },
  mythic: { label: 'Mythic', tint: '#ff1f4b' },
}

const POWER_ELIGIBLE_LIVE = 'Gas, Electric and Diesel evaluation and funded accounts (all sizes)'

const LIVE_PRESENTATION: Record<string, { name: string; rarity: V4PowerRarity; icon: V4PowerIcon }> = {
  mae: { name: 'Trade Through the Heat', rarity: 'common', icon: 'heat' },
  doubling: { name: 'Scale Your Conviction', rarity: 'common', icon: 'scale' },
  over_trading: { name: 'Trade as Often as You Want', rarity: 'common', icon: 'frequency' },
  scheduled_event: { name: 'Trade the News', rarity: 'rare', icon: 'news' },
  profit_concentration: { name: 'Let One Trade Carry the Day', rarity: 'rare', icon: 'concentrate' },
  bot: { name: 'Run Your Automation', rarity: 'legendary', icon: 'bot' },
  balance_boost: { name: 'Buy Back Your Drawdown', rarity: 'mythic', icon: 'boost' },
  profit_bonus: { name: 'Earn 10% Extra', rarity: 'mythic', icon: 'bonus' },
  session_boost_ny: { name: 'Own the New York Session', rarity: 'legendary', icon: 'bonus' },
  session_boost_asia: { name: 'Own the Asia Session', rarity: 'legendary', icon: 'bonus' },
  session_boost_london: { name: 'Own the London Session', rarity: 'legendary', icon: 'bonus' },
}

const LIVE_SLUG_ORDER = [
  'balance_boost',
  'mae',
  'doubling',
  'over_trading',
  'scheduled_event',
  'profit_concentration',
  'bot',
]

const SESSION_BOOST_VARIANTS: { key: 'ny' | 'asia' | 'london'; label: string; slug: string }[] = [
  { key: 'ny', label: 'New York', slug: 'session_boost_ny' },
  { key: 'asia', label: 'Asia', slug: 'session_boost_asia' },
  { key: 'london', label: 'London', slug: 'session_boost_london' },
]

function liveCatalogPower(slug: string, def: any): V4Power | null {
  const pres = LIVE_PRESENTATION[slug]
  if (!pres || !def) return null

  let rule: string
  if (slug === 'balance_boost') rule = 'Add funds while in drawdown'
  else if (slug === 'profit_bonus') rule = 'Bonus on winning trades'
  else if (slug.startsWith('session_boost_')) rule = '10% per trade, one session'
  else rule = def.ruleKey ?? '-'

  let price: string
  let fixedPrice = true
  if (slug === 'balance_boost') {
    price = `$${def.pricePer100Usd} per $100 added`
    fixedPrice = false
  } else if (slug === 'profit_bonus') {
    price = `$${def.usd} one-time`
  } else if (slug.startsWith('session_boost_')) {
    price = `$${def.usd} per session`
  } else {

    price = `$${Number(def.usd).toLocaleString()}`
  }

  return {
    id: slug,
    name: pres.name,
    effectLabel: def.label,
    rule,
    effect: def.description,
    price,
    fixedPrice,
    rarity: pres.rarity,
    icon: pres.icon,
    enabled: def.enabled,
    usd: def.usd,
  }
}

export function PowerIcon({ name }: { name: V4PowerIcon }) {
  const c = { width: 24, height: 24, fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, viewBox: '0 0 24 24' } as const
  switch (name) {
    case 'heat':
      return <svg {...c}><path strokeLinecap="round" strokeLinejoin="round" d="M12 3c1.5 3-1.5 4.5-1.5 7A3.5 3.5 0 0012 13.5 3.5 3.5 0 0015.5 10c0-1 .5-1.5.5-1.5 1.5 1.5 2 3.5 2 5a6 6 0 11-12 0c0-3.5 3-6.5 4-10.5z" /></svg>
    case 'news':
      return <svg {...c}><path strokeLinecap="round" strokeLinejoin="round" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h11l5 5v9a2 2 0 01-2 2zM8 8h6M8 12h8M8 16h5" /></svg>
    case 'scale':
      return <svg {...c}><path strokeLinecap="round" strokeLinejoin="round" d="M3 17l6-6 4 4 8-8M21 7v5M21 7h-5" /></svg>
    case 'frequency':
      return <svg {...c}><path strokeLinecap="round" strokeLinejoin="round" d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" /></svg>
    case 'concentrate':
      return <svg {...c}><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="8" /></svg>
    case 'bot':
      return <svg {...c}><rect x="4" y="8" width="16" height="11" rx="2" /><path strokeLinecap="round" strokeLinejoin="round" d="M12 8V4M9 13h.01M15 13h.01" /></svg>
    case 'boost':
      return <svg {...c}><path strokeLinecap="round" strokeLinejoin="round" d="M12 19V5M5 12l7-7 7 7" /></svg>
    case 'bonus':
      return <svg {...c}><path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.7 0-3 1-3 2.2 0 2.8 6 1.4 6 4.4C15 16 13.7 17 12 17m0-9V6m0 11v2m0-11c1.3 0 2.4.6 2.8 1.5M12 17c-1.3 0-2.4-.6-2.8-1.5" /></svg>
  }
}

function PowerCard({
  p,
  ownedCount,
  activeCount,
  eligibleLabel,
  onBuy,
}: {
  p: V4Power
  ownedCount: number
  activeCount: number
  eligibleLabel: string
  onBuy: (p: V4Power) => void
}) {
  const meta = RARITY_META[p.rarity]
  const numeric = p.fixedPrice !== false
  const have = ownedCount + activeCount
  const comingSoon = p.enabled === false

  const mostPopular = p.id === 'balance_boost'
  return (
    <article
      className="pf-pup"
      style={{
        ['--pup-tint' as string]: meta.tint,
        ...(mostPopular ? { borderColor: '#dc143c', boxShadow: '0 0 0 1px rgba(220,20,60,0.35)' } : {}),
      }}
    >
      {mostPopular && (
        <span
          style={{
            position: 'absolute', top: 10, right: 10, zIndex: 2,
            fontSize: 9.5, fontWeight: 800, letterSpacing: '0.6px', textTransform: 'uppercase',
            padding: '3px 8px', borderRadius: 999,
            background: '#dc143c', color: '#fff',
          }}
        >
          ★ Most Popular
        </span>
      )}
      <div className="pf-pup__top">
        <span className="pf-pup__emblem">
          <PowerIcon name={p.icon} />
        </span>
        <div className="pf-pup__top-right">
          <span className="pf-pup__rarity">
            <span className="pf-pup__rarity-dot" /> {meta.label}
          </span>
          {have > 0 ? (
            <span className="pf-pup__state pf-pup__state--active">Owned {have}</span>
          ) : (
            <span className="pf-pup__state">Available</span>
          )}
        </div>
      </div>

      <div className="pf-pup__effectlabel">{p.effectLabel}</div>
      <h3 className="pf-pup__name">{p.name}</h3>
      <p className="pf-pup__effect">{p.effect}</p>

      <div className="pf-pup__meta">
        <div className="pf-pup__meta-row">
          <span className="k">Bends</span>
          <span className="v">{p.rule}</span>
        </div>
        <div className="pf-pup__meta-row">
          <span className="k">Eligible</span>
          <span className="v">{eligibleLabel}</span>
        </div>
      </div>

      <div className="pf-pup__foot">
        <span className={`pf-pup__price ${numeric ? 'pf-pup__price--num' : ''}`}>{p.price}</span>
        {comingSoon ? (
          <span className="pf-pup__state">Coming soon</span>
        ) : (
          <button className="pf-pup__btn" type="button" onClick={() => onBuy(p)}>
            Buy
          </button>
        )}
      </div>
    </article>
  )
}

function SessionBoostCard({
  defs,
  eligibleLabel,
  onBuySlug,
}: {
  defs: Record<'ny' | 'asia' | 'london', any>
  eligibleLabel: string

  onBuySlug?: (slug: string) => void
}) {
  const [sel, setSel] = useState<'ny' | 'asia' | 'london'>('ny')
  const def = defs[sel]
  const meta = RARITY_META['legendary']
  const enabled = Boolean(def) && def.enabled !== false
  const price = def ? `$${Number(def.usd).toLocaleString()}` : ''
  return (
    <article className="pf-pup" style={{ ['--pup-tint' as string]: meta.tint }}>
      <div className="pf-pup__top">
        <span className="pf-pup__emblem">
          <PowerIcon name="bonus" />
        </span>
        <div className="pf-pup__top-right">
          <span className="pf-pup__rarity">
            <span className="pf-pup__rarity-dot" /> {meta.label}
          </span>
          <span className="pf-pup__state">Available</span>
        </div>
      </div>

      <div className="pf-pup__effectlabel">Session Profit Boost</div>
      <h3 className="pf-pup__name">Boost Your Session</h3>
      <p className="pf-pup__effect">
        10% on every trade for one full session. Winners get +10% on top, losers get 10% of the loss handed back.
      </p>

      <div className="pf-pup__meta">
        <div className="pf-pup__meta-row">
          <span className="k">Choose your session</span>
        </div>
        <div className="pf-pup-acct-grid">
          {SESSION_BOOST_VARIANTS.map((v) => (
            <button
              key={v.key}
              type="button"
              className={`pf-pup-acct ${sel === v.key ? 'active' : ''}`}
              onClick={() => setSel(v.key)}
              aria-pressed={sel === v.key}
            >
              <span className="pf-pup-acct__size">{v.label}</span>
              <span className="pf-pup-acct__size mono">${Number(defs[v.key]?.usd ?? 0).toLocaleString()}</span>
            </button>
          ))}
        </div>
        <div className="pf-pup__meta-row">
          <span className="k">Eligible</span>
          <span className="v">{eligibleLabel}</span>
        </div>
      </div>

      <div className="pf-pup__foot">
        <span className="pf-pup__price pf-pup__price--num">{price} per session</span>
        {enabled && onBuySlug ? (
          <button
            className="pf-pup__btn"
            type="button"
            onClick={() => onBuySlug(SESSION_BOOST_VARIANTS.find((v) => v.key === sel)!.slug)}
          >
            Buy
          </button>
        ) : (
          <span className="pf-pup__state">Coming soon</span>
        )}
      </div>
    </article>
  )
}

function ActivateModal({
  owned,
  power,
  funded,
  live,
  onClose,
  onConfirm,
}: {
  owned: V4OwnedPower
  power: V4Power

  funded: V4Account[]

  live?: boolean
  onClose: () => void
  onConfirm: (accountId: string) => void
}) {
  const [acctId, setAcctId] = useState(funded[0]?.id ?? '')

  return (
    <div className="pf-modal-root" role="dialog" aria-modal="true" aria-label={`Activate ${power.name}`}>
      <div className="pf-modal__scrim" onClick={onClose} />
      <div className="pf-modal pf-modal--narrow">
        <div className="pf-modal__head">
          <div>
            <div className="pf-v4__eyebrow">Activate power-up</div>
            <h2 className="pf-modal__title">{power.effectLabel}</h2>
            <p className="pf-modal__sub">
              Choose the funded account to apply this to. It bends one payout conduct rule on that
              account, and only that account.
            </p>
          </div>
          <button className="pf-modal__close" type="button" aria-label="Close" onClick={onClose}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="pf-modal__body">
          <div className="pf-modal__group">
            <div className="pf-modal__label">Apply to account</div>
            {funded.length === 0 && (
              <p className="pf-empty__sub">
                None of your funded accounts is active right now, so there is nothing to activate this
                on. Your copy stays in your inventory — activate it once an account is active again.
              </p>
            )}
            <div className="pf-pup-acct-grid">
              {funded.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`pf-pup-acct ${acctId === a.id ? 'active' : ''}`}
                  onClick={() => setAcctId(a.id)}
                  aria-pressed={acctId === a.id}
                >
                  <span className={`pf-acct__type pf-acct__type--${a.styleLabel.toLowerCase()}`}>
                    {a.styleLabel}
                  </span>
                  <span className="pf-pup-acct__size">{a.accountSize / 1000}K Funded</span>
                  <span className="pf-pup-acct__id mono">{maskVolId(a.volId)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="pf-modal__summary">
            <div className="pf-modal__summary-row">
              <span className="lbl">Power-up</span>
              <span className="val">{power.effectLabel}</span>
            </div>
            <div className="pf-modal__summary-row">
              <span className="lbl">From your inventory</span>
              <span className="val">1 owned copy</span>
            </div>
          </div>
        </div>

        <div className="pf-modal__foot">
          <button
            className="pf-modal__cta"
            type="button"
            disabled={!acctId}
            onClick={() => acctId && onConfirm(acctId)}
          >
            Activate on this account
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </button>
          {!live && (
            <p className="pf-modal__note">Demo preview. No charge is made and no account is modified.</p>
          )}
        </div>
      </div>
    </div>
  )
}

function acctLabel(a: V4Account): string {
  const kind = a.accountType === 'evaluation' ? 'Evaluation' : 'Funded'
  return `${a.styleLabel} · ${a.accountSize / 1000}K ${kind}`
}

function InlineBuyModal({
  def,
  eligible,
  onClose,
  onSuccess,
}: {
  def: PurchasePowerup
  eligible: V4Account[]
  onClose: () => void
  onSuccess: () => void
}) {
  const isSession = def.type.startsWith('session_boost_')
  const isBoost = def.type === 'balance_boost'

  const needsAccount = false

  const bestGap = isBoost
    ? eligible.reduce((best, a) => {
        const gap = typeof a.initialBalance === 'number' && typeof a.balance === 'number'
          ? a.initialBalance - a.balance
          : 0
        return gap > best ? gap : best
      }, 0)
    : 0
  const maxUsd = bestGap > 0 ? Math.floor(bestGap / 100) * 100 : 0
  const inDrawdown = maxUsd >= 100

  const [amountUsd, setAmountUsd] = useState(100)

  useEffect(() => {
    if (!isBoost) return
    setAmountUsd((prev) => Math.min(Math.max(100, prev), Math.max(100, maxUsd)))
  }, [isBoost, maxUsd])

  const [showCard, setShowCard] = useState(!isBoost)

  const canProceed = isBoost
    ? inDrawdown && amountUsd >= 100 && amountUsd <= maxUsd
    : true

  const dec = () => setAmountUsd((a) => Math.max(100, a - 100))
  const inc = () => setAmountUsd((a) => Math.min(maxUsd, a + 100))

  if (showCard) {
    return (
      <PowerupPurchaseModal
        powerup={def}

        accountId=""
        boostAmountUsd={isBoost ? amountUsd : null}
        onClose={onClose}
        onSuccess={onSuccess}
        onFailure={() => {   }}

        onReclamp={(allowedMaxUsd) => {
          const clamped = Math.floor(allowedMaxUsd / 100) * 100
          setAmountUsd(clamped >= 100 ? clamped : 100)
          if (isBoost) setShowCard(false)
        }}
      />
    )
  }

  const noEligible = needsAccount && eligible.length === 0
  return (
    <div className="pf-modal-root" role="dialog" aria-modal="true" aria-label={`Buy ${def.label}`}>
      <div className="pf-modal__scrim" onClick={onClose} />
      <div className="pf-modal pf-modal--narrow">
        <div className="pf-modal__head">
          <div>
            <div className="pf-v4__eyebrow">Buy power-up</div>
            <h2 className="pf-modal__title">{def.label}</h2>
            <p className="pf-modal__sub">{def.description}</p>
          </div>
          <button className="pf-modal__close" type="button" aria-label="Close" onClick={onClose}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="pf-modal__body">
          {noEligible ? (
            <p className="pf-modal__note">
              No eligible account. Power-ups apply to active evaluation or funded accounts.
            </p>
          ) : (
            <>
              {

 }
              {isBoost && (
                <div className="pf-modal__group">
                  {inDrawdown ? (
                    <>
                      <div className="pf-modal__label">Amount to add</div>
                      <p className="pf-modal__sub">
                        Buys into your inventory — activate it on the account you choose. Your deepest
                        account drawdown right now allows up to ${maxUsd.toLocaleString()}. You pay a fee on the credit.
                      </p>
                      <div className="pf-pup-acct-grid" style={{ gridTemplateColumns: 'auto 1fr auto', alignItems: 'center' }}>
                        <button
                          type="button"
                          className="pf-pup-acct"
                          onClick={dec}
                          disabled={amountUsd <= 100}
                          aria-label="Decrease amount by $100"
                        >
                          <span className="pf-pup-acct__size">-</span>
                        </button>
                        <span className="pf-pup-acct__size mono" style={{ textAlign: 'center' }}>
                          ${amountUsd.toLocaleString()} added
                        </span>
                        <button
                          type="button"
                          className="pf-pup-acct"
                          onClick={inc}
                          disabled={amountUsd >= maxUsd}
                          aria-label="Increase amount by $100"
                        >
                          <span className="pf-pup-acct__size">+</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="pf-modal__note">
                      Balance Boost is available only while an account is in drawdown. All your accounts are at
                      or above their starting balance, so there is nothing to top up right now.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="pf-modal__foot">
          <button
            className="pf-modal__cta"
            type="button"
            disabled={!canProceed || noEligible}
            onClick={() => setShowCard(true)}
          >
            Continue to payment
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  )
}

export default function PowerUps({
  accounts = [],
  ownedPowers = [],
  activePowers = {},
  onBuy,
  onActivate,
  onLivePurchase,
}: {

  accounts?: V4Account[]
  ownedPowers?: V4OwnedPower[]
  activePowers?: Record<string, string[]>
  onBuy?: (powerId: string) => void
  onActivate?: (instanceId: string, accountId: string) => void

  onLivePurchase?: () => void
}) {
  const live = useIsLive()
  const { data: pu, loading: puLoading, reload: reloadPowerups } = useLivePowerups()

  const [code, setCode] = useState('')
  const [redeeming, setRedeeming] = useState(false)
  const [redeemMsg, setRedeemMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, setPending] = useState<{ owned: V4OwnedPower; power: V4Power } | null>(null)

  const [buying, setBuying] = useState<PurchasePowerup | null>(null)

  const eligibleLabel = live ? POWER_ELIGIBLE_LIVE : V4_POWER_ELIGIBLE

  const purchaseEligible = live
    ? accounts.filter(
        (a) =>
          (a.localStatus ?? a.status) === 'active'
          && (a.accountType === 'funded' || a.accountType === 'evaluation'),
      )
    : []

  const openBuy = (slug: string) => {
    const def = pu?.catalog?.powerups?.[slug]
    if (def && typeof def === 'object') setBuying({ ...def } as PurchasePowerup)
  }

  const onBought = () => {
    invalidateV4('powerups:')
    reloadPowerups()
    onLivePurchase?.()
    setBuying(null)
  }

  const catalogPowers: V4Power[] = live
    ? LIVE_SLUG_ORDER.map((slug) => liveCatalogPower(slug, pu?.catalog?.powerups?.[slug])).filter(
        (p): p is V4Power => Boolean(p),
      )
    : V4_POWERS

  const sessionDefs = {
    ny: live ? pu?.catalog?.powerups?.session_boost_ny : undefined,
    asia: live ? pu?.catalog?.powerups?.session_boost_asia : undefined,
    london: live ? pu?.catalog?.powerups?.session_boost_london : undefined,
  } as Record<'ny' | 'asia' | 'london', any>
  const showSessionBoost = live && Boolean(sessionDefs.ny || sessionDefs.asia || sessionDefs.london)

  const powerById = (id: string): V4Power | undefined =>
    live ? catalogPowers.find((p) => p.id === id) : v4PowerById(id)

  const fundedAll = live ? accounts.filter((a) => a.accountType === 'funded') : v4FundedAccounts()

  const funded = live
    ? fundedAll.filter((a) => (a.localStatus ?? a.status) === 'active')
    : fundedAll

  const loadout = fundedAll.flatMap((a) =>
    (activePowers[a.id] ?? [])
      .map((id) => powerById(id))
      .filter((p): p is V4Power => Boolean(p))
      .map((p) => ({ account: a, power: p })),
  )

  const ownedCounts = ownedPowers.reduce<Record<string, number>>((acc, o) => {
    acc[o.powerId] = (acc[o.powerId] ?? 0) + 1
    return acc
  }, {})
  const activeCounts = Object.values(activePowers)
    .flat()
    .reduce<Record<string, number>>((acc, id) => {
      acc[id] = (acc[id] ?? 0) + 1
      return acc
    }, {})

  const startActivate = (owned: V4OwnedPower) => {
    const power = powerById(owned.powerId)
    if (power) setPending({ owned, power })
  }

  if (live && !pu && puLoading) {
    return (
      <>
        <div className="pf-v4__section-head">
          <div>
            <div className="pf-v4__eyebrow">The Vault</div>
            <h2>Power-Ups</h2>
            <p>
              Buy a power-up to your account, then activate it on the funded account of your choice.
              Each one bends a single payout conduct rule, applied per account. Never required.
            </p>
          </div>
        </div>
        <div className="pf-card">
          <div className="pf-empty">
            <div className="pf-empty__title">Loading…</div>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      {
 }
      {live && <Script src={AUTHNET_ACCEPT_JS_URL} strategy="afterInteractive" />}

      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">The Vault</div>
          <h2>Power-Ups</h2>
          <p>
            Buy a power-up to your account, then activate it on the funded account of your choice. Each
            one bends a single payout conduct rule, applied per account. Never required.
          </p>
        </div>
        <span className="pf-v4__chip pf-v4__chip--status">
          <span className="dot" /> {loadout.length} active
        </span>
      </div>

      {

 }
      <div className="pf-card pf-vault-key">
        <div className="pf-vault-key__left">
          <span className="pf-vault-key__emblem">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 7a4 4 0 11-4.9 3.9L4 17v3h3l1-1h2v-2h2l1.1-1.1A4 4 0 0115 7z" />
            </svg>
          </span>
          <div>
            <div className="pf-vault-key__title">Have a promo code?</div>
            <div className="pf-vault-key__sub">
              {redeemMsg
                ? <span style={{ color: redeemMsg.ok ? '#34d399' : '#ff4d6d' }}>{redeemMsg.text}</span>
                : 'Redeem it to add a power-up to your inventory.'}
            </div>
          </div>
        </div>
        <div className="pf-vault-key__form">
          <input
            value={code}
            onChange={(e) => { setCode(e.target.value.toUpperCase()); setRedeemMsg(null) }}
            placeholder="ENTER CODE"
            aria-label="Promo code"
            disabled={redeeming}
          />
          <button
            type="button"
            disabled={!code.trim() || redeeming}
            onClick={async () => {
              if (!live) { onBuy?.('heat'); setCode(''); return }
              setRedeeming(true); setRedeemMsg(null)
              try {
                const res = await fetch('/api/powerups/redeem', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ code: code.trim() }),
                })
                const data = await res.json().catch(() => ({}))
                if (!res.ok) { setRedeemMsg({ ok: false, text: data?.error || 'Could not redeem that code.' }); return }
                setRedeemMsg({ ok: true, text: data?.message || 'Redeemed! Check your inventory.' })
                setCode('')
                invalidateV4('powerups:')
                reloadPowerups()
                onLivePurchase?.()
              } catch {
                setRedeemMsg({ ok: false, text: 'Could not redeem that code. Please try again.' })
              } finally {
                setRedeeming(false)
              }
            }}
          >
            {redeeming ? 'Redeeming…' : 'Redeem'}
          </button>
        </div>
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Active loadout</div>
          <div className="pf-card__label">{loadout.length} active</div>
        </div>
        {loadout.length === 0 ? (
          <div className="pf-empty">
            <div className="pf-empty__title">No power-ups active yet</div>
            <p className="pf-empty__sub">
              Activate an owned power-up from your inventory and choose a funded account to apply it to.
              It shows up here and on the account itself.
            </p>
          </div>
        ) : (
          <div className="pf-loadout">
            {loadout.map(({ account, power }) => (
              <div className="pf-loadout__row" key={`${account.id}-${power.id}`}>
                <span className="pf-loadout__emblem">
                  <PowerIcon name={power.icon} />
                </span>
                <div className="pf-loadout__meta">
                  <div className="pf-loadout__name">{power.effectLabel}</div>
                  <div className="pf-loadout__rule">Bends: {power.rule}</div>
                </div>
                <div className="pf-loadout__acct">
                  <span className={`pf-acct__type pf-acct__type--${account.styleLabel.toLowerCase()}`}>
                    {account.styleLabel}
                  </span>
                  <span className="pf-loadout__acct-size mono">{account.accountSize / 1000}K Funded</span>
                </div>
                <span className="pf-pup__state pf-pup__state--active">Active</span>
              </div>
            ))}
          </div>
        )}
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Your inventory</div>
          <div className="pf-card__label">{ownedPowers.length} owned</div>
        </div>
        {ownedPowers.length === 0 ? (
          <div className="pf-empty">
            <div className="pf-empty__title">Inventory is empty</div>
            <p className="pf-empty__sub">
              Buy a power-up from the catalog below or redeem a promo code. Owned power-ups sit here until
              you activate them on a funded account.
            </p>
          </div>
        ) : (
          <div className="pf-loadout">
            {ownedPowers.map((owned) => {
              const power = powerById(owned.powerId)
              if (!power) return null
              return (
                <div className="pf-loadout__row" key={owned.instanceId}>
                  <span className="pf-loadout__emblem">
                    <PowerIcon name={power.icon} />
                  </span>
                  <div className="pf-loadout__meta">
                    <div className="pf-loadout__name">
                      {power.effectLabel}
                      {
 }
                      {typeof owned.amountUsd === 'number' ? ` (+$${owned.amountUsd.toLocaleString()})` : ''}
                    </div>
                    <div className="pf-loadout__rule">Bends: {power.rule}</div>
                  </div>
                  <span className="pf-pup__state">Unassigned</span>
                  <button
                    className="pf-loadout__activate"
                    type="button"
                    onClick={() => startActivate(owned)}
                  >
                    Activate
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
                    </svg>
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">All power-ups</div>
          <div className="pf-card__label">Buy to your inventory</div>
        </div>
        <div className="pf-v4__grid pf-pup__grid">
          {catalogPowers.map((p) => (
            <PowerCard
              key={p.id}
              p={p}
              ownedCount={ownedCounts[p.id] ?? 0}
              activeCount={activeCounts[p.id] ?? 0}
              eligibleLabel={eligibleLabel}

              onBuy={(pw) => (live ? openBuy(pw.id) : onBuy?.(pw.id))}
            />
          ))}
          {showSessionBoost && (
            <SessionBoostCard
              defs={sessionDefs}
              eligibleLabel={eligibleLabel}

              onBuySlug={openBuy}
            />
          )}
        </div>
      </div>

      <p className="pf-pup__note">
        Power-ups are bought to your account, then activated per account. Each waiver bends one payout
        conduct rule on the account it is activated on, and only that account.
      </p>

      {pending && (
        <ActivateModal
          owned={pending.owned}
          power={pending.power}
          funded={funded}
          live={live}
          onClose={() => setPending(null)}
          onConfirm={(accountId) => {
            onActivate?.(pending.owned.instanceId, accountId)
            setPending(null)
          }}
        />
      )}

      {

 }
      {live && buying && (
        <InlineBuyModal
          def={buying}
          eligible={purchaseEligible}
          onClose={() => setBuying(null)}
          onSuccess={onBought}
        />
      )}
    </>
  )
}
