'use client'

import Link from 'next/link'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

type Rarity = 'common' | 'rare' | 'legendary' | 'mythic'

interface PowerCard {

  name: string

  effectLabel: string

  effect: string

  price: string
  rarity: Rarity

  fixedPrice?: boolean
  icon: IconName
}

type IconName = 'heat' | 'news' | 'scale' | 'frequency' | 'concentrate' | 'bot' | 'boost' | 'bonus'

const RARITY_META: Record<Rarity, { label: string; tint: string }> = {
  common: { label: 'Common', tint: 'rgba(244,244,246,0.7)' },
  rare: { label: 'Rare', tint: '#34d399' },
  legendary: { label: 'Legendary', tint: '#ff8a5c' },
  mythic: { label: 'Mythic', tint: '#ff4d6d' },
}

const POWERS: PowerCard[] = [
  {
    name: 'Trade Through the Heat',
    effectLabel: 'Max Adverse Excursion Waiver',
    effect:
      'A single trade can swing deep into drawdown before recovering without flagging your payout for excessive single-trade risk.',
    price: '$300',
    rarity: 'common',
    icon: 'heat',
  },
  {
    name: 'Scale Your Conviction',
    effectLabel: 'Doubling-Down Waiver',
    effect:
      'Add to and average into positions freely. Your scaling style will not raise a doubling-down flag.',
    price: '$300',
    rarity: 'common',
    icon: 'scale',
  },
  {
    name: 'Trade as Often as You Want',
    effectLabel: 'Over-Trading Waiver',
    effect:
      'High-volume, high-frequency days stay clean, with no over-trading flag on your account.',
    price: '$300',
    rarity: 'common',
    icon: 'frequency',
  },
  {
    name: 'Trade the News',
    effectLabel: 'Scheduled-Event Waiver',
    effect:
      'Enter and hold around scheduled releases like CPI, FOMC and NFP without tripping the scheduled-event rule.',
    price: '$400',
    rarity: 'rare',
    icon: 'news',
  },
  {
    name: 'Let One Trade Carry the Day',
    effectLabel: 'Profit-Concentration Waiver',
    effect:
      'A concentrated, profitable run will not flag your payout for putting too much profit in one trade.',
    price: '$400',
    rarity: 'rare',
    icon: 'concentrate',
  },
  {
    name: 'Run Your Automation',
    effectLabel: 'Automation Waiver',
    effect:
      'Use automated or algorithmic execution without tripping the bot-like-execution rule.',
    price: '$1,000',
    rarity: 'legendary',
    icon: 'bot',
  },
  {
    name: 'Buy Back Your Drawdown',
    effectLabel: 'Balance Boost',
    effect:
      'While your account is in drawdown, add real funds to your balance to climb back toward your starting line.',
    price: '$10 per $100 added',
    rarity: 'mythic',
    fixedPrice: false,
    icon: 'boost',
  },
  {
    name: 'Earn 10% Extra',
    effectLabel: 'Profit Bonus',
    effect:
      'While active, 10% of the profit on every winning trade is added to your balance automatically, live.',
    price: '+10% on every winning trade',
    rarity: 'mythic',
    fixedPrice: false,
    icon: 'bonus',
  },
]

function Icon({ name }: { name: IconName }) {
  const common = {
    width: 26,
    height: 26,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.9,
    viewBox: '0 0 24 24',
  } as const
  switch (name) {
    case 'heat':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 3c1.5 3-1.5 4.5-1.5 7A3.5 3.5 0 0012 13.5 3.5 3.5 0 0015.5 10c0-1 .5-1.5.5-1.5 1.5 1.5 2 3.5 2 5a6 6 0 11-12 0c0-3.5 3-6.5 4-10.5z" />
        </svg>
      )
    case 'news':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h11l5 5v9a2 2 0 01-2 2zM8 8h6M8 12h8M8 16h5" />
        </svg>
      )
    case 'scale':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 17l6-6 4 4 8-8M21 7v5M21 7h-5" />
        </svg>
      )
    case 'frequency':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
        </svg>
      )
    case 'concentrate':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <circle cx="12" cy="12" r="8" />
        </svg>
      )
    case 'bot':
      return (
        <svg {...common}>
          <rect x="4" y="8" width="16" height="11" rx="2" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 8V4M9 13h.01M15 13h.01" />
        </svg>
      )
    case 'boost':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 19V5M5 12l7-7 7 7" />
        </svg>
      )
    case 'bonus':
      return (
        <svg {...common}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.7 0-3 1-3 2.2 0 2.8 6 1.4 6 4.4C15 16 13.7 17 12 17m0-9V6m0 11v2m0-11c1.3 0 2.4.6 2.8 1.5M12 17c-1.3 0-2.4-.6-2.8-1.5" />
        </svg>
      )
  }
}

export default function PowerUpsV4() {
  return (
    <div className="hv4-pups-wrap">
      <div className="hv4-pups-grid">
        {POWERS.map((p) => {
          const meta = RARITY_META[p.rarity]

          const numericPrice = p.fixedPrice !== false
          return (
            <article
              key={p.effectLabel}
              className={`hv4-pup hv4-pup-${p.rarity}`}
              style={{ ['--pup-tint' as string]: meta.tint }}
            >
              { }
              <span className="hv4-pup-sheen" aria-hidden />

              <div className="hv4-pup-top">
                <span className="hv4-pup-emblem" aria-hidden>
                  <span className="hv4-pup-emblem-glow" />
                  <Icon name={p.icon} />
                </span>
                <span className="hv4-pup-rarity">
                  <span className="hv4-pup-rarity-dot" />
                  {meta.label}
                </span>
              </div>

              <div className="hv4-pup-effectlabel">{p.effectLabel}</div>
              <h3 className="hv4-pup-name">{p.name}</h3>
              <p className="hv4-pup-effect">{p.effect}</p>

              <div className="hv4-pup-foot">
                <span className={`hv4-pup-price${numericPrice ? ' hv4-pup-price-num' : ''}`}>
                  {p.price}
                </span>
                <span className="hv4-pup-chip hv4-pup-chip-equip">Equip</span>
              </div>
            </article>
          )
        })}
      </div>

      <div className="hv4-pups-cta">
        <Link href={SALES_DISABLED ? '/accounts' : '/checkout-v4'} className="hv4-pups-cta-btn">
          {SALES_DISABLED ? 'Purchases Closed' : 'Get funded to unlock'}
          <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.4} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
          </svg>
        </Link>
        <p className="hv4-pups-cta-note">
          Optional add-ons, activated per account from your trader dashboard. Never required.
        </p>
      </div>
    </div>
  )
}
