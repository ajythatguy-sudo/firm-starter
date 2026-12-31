'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

type Powerup = {
  name: string
  benefit: string
  desc: string
  price: string
  comingSoon?: boolean
  icon: 'heat' | 'bot' | 'scale' | 'frequency' | 'news' | 'concentrate' | 'boost' | 'bonus'
}

const POWERUPS: Powerup[] = [
  {
    name: 'Trade Through the Heat',
    benefit: 'Max Adverse Excursion Waiver',
    desc: 'A single trade can swing deep into drawdown before recovering without flagging your payout for excessive single-trade risk.',
    price: '$300',
    icon: 'heat',
  },
  {
    name: 'Trade the News',
    benefit: 'Scheduled-Event Waiver',
    desc: 'Enter and hold around scheduled releases like CPI, FOMC and NFP without tripping the scheduled-event rule.',
    price: '$400',
    icon: 'news',
  },
  {
    name: 'Scale Your Conviction',
    benefit: 'Doubling-Down Waiver',
    desc: 'Add to and average into positions freely — your scaling style won’t raise a doubling-down flag.',
    price: '$300',
    icon: 'scale',
  },
  {
    name: 'Trade as Often as You Want',
    benefit: 'Over-Trading Waiver',
    desc: 'High-volume, high-frequency days stay clean — no over-trading flag on your account.',
    price: '$300',
    icon: 'frequency',
  },
  {
    name: 'Let One Trade Carry the Day',
    benefit: 'Profit-Concentration Waiver',
    desc: 'A concentrated, profitable run won’t flag your payout for putting too much profit in one trade.',
    price: '$400',
    icon: 'concentrate',
  },
  {
    name: 'Run Your Automation',
    benefit: 'Automation Waiver',
    desc: 'Use automated or algorithmic execution without tripping the bot-like-execution rule.',
    price: '$1,000',
    icon: 'bot',
  },
  {
    name: 'Buy Back Your Drawdown',
    benefit: 'Balance Boost',
    desc: 'While your account is in drawdown, add real funds to your balance to climb back toward your starting line.',
    price: 'from $10 / $100 added',
    comingSoon: true,
    icon: 'boost',
  },
  {
    name: 'Earn 10% Extra',
    benefit: 'Profit Bonus',
    desc: 'While active, 10% of the profit on every winning trade is added to your balance automatically, live.',
    price: 'Pricing at launch',
    comingSoon: true,
    icon: 'bonus',
  },
]

function Icon({ name, className = 'w-5 h-5' }: { name: Powerup['icon']; className?: string }) {
  const common = { className, fill: 'none', stroke: 'currentColor', strokeWidth: 2, viewBox: '0 0 24 24' } as const
  switch (name) {
    case 'heat':
      return <svg {...common}><path strokeLinecap="round" strokeLinejoin="round" d="M12 3c1.5 3-1.5 4.5-1.5 7A3.5 3.5 0 0012 13.5 3.5 3.5 0 0015.5 10c0-1 .5-1.5.5-1.5 1.5 1.5 2 3.5 2 5a6 6 0 11-12 0c0-3.5 3-6.5 4-10.5z" /></svg>
    case 'news':
      return <svg {...common}><path strokeLinecap="round" strokeLinejoin="round" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h11l5 5v9a2 2 0 01-2 2zM8 8h6M8 12h8M8 16h5" /></svg>
    case 'scale':
      return <svg {...common}><path strokeLinecap="round" strokeLinejoin="round" d="M3 17l6-6 4 4 8-8M21 7v5M21 7h-5" /></svg>
    case 'frequency':
      return <svg {...common}><path strokeLinecap="round" strokeLinejoin="round" d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" /></svg>
    case 'concentrate':
      return <svg {...common}><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="8" /></svg>
    case 'bot':
      return <svg {...common}><rect x="4" y="8" width="16" height="11" rx="2" /><path strokeLinecap="round" strokeLinejoin="round" d="M12 8V4M9 13h.01M15 13h.01" /></svg>
    case 'boost':
      return <svg {...common}><path strokeLinecap="round" strokeLinejoin="round" d="M12 19V5M5 12l7-7 7 7" /></svg>
    case 'bonus':
      return <svg {...common}><path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.7 0-3 1-3 2.2 0 2.8 6 1.4 6 4.4C15 16 13.7 17 12 17m0-9V6m0 11v2m0-11c1.3 0 2.4.6 2.8 1.5M12 17c-1.3 0-2.4-.6-2.8-1.5" /></svg>
  }
}

export default function PowerupsShowcase() {
  const [active, setActive] = useState<Powerup | null>(null)

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setActive(null) }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [active])

  return (
    <section id="powerups" className="py-12 sm:py-20 lg:py-24 px-4 sm:px-6 relative bg-gradient-to-b from-transparent to-red-50/30">
      <div className="max-w-[1100px] mx-auto">
        <div className="text-center mb-10 sm:mb-12">
          <div className="inline-flex items-center gap-2 text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#DC143C] animate-pulse" />
            New · Powerups
          </div>
          <h2 className="text-[28px] sm:text-[40px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Now introducing <span className="text-[#DC143C]">Powerups</span>
          </h2>
          <p className="text-[16px] sm:text-[18px] text-black/55 max-w-[620px] mx-auto">
            Optional add-ons that bend the rules to how you actually trade. Activate them per account, anytime.
          </p>
        </div>

        { }
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {POWERUPS.map((p) => (
            <button
              key={p.benefit}
              type="button"
              onClick={() => setActive(p)}
              className="flat-card p-4 sm:p-5 flex flex-col text-left items-start hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 relative"
            >
              <div className="flex items-center justify-between w-full mb-3">
                <span className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-[#DC143C]" style={{ background: 'rgba(220,20,60,0.08)' }}>
                  <Icon name={p.icon} />
                </span>
                {p.comingSoon && (
                  <span className="text-[9px] font-bold uppercase tracking-[0.1em] text-black/45 bg-black/5 px-1.5 py-0.5 rounded-full">
                    Soon
                  </span>
                )}
              </div>
              <h3 className="text-[14px] sm:text-[15px] font-extrabold tracking-tight leading-snug mb-1.5" style={{ color: '#0a0a0c' }}>
                {p.name}
              </h3>
              <div className="text-[13px] sm:text-[14px] font-extrabold mb-3" style={{ color: '#0a0a0c' }}>
                {p.price}
              </div>
              <span className="mt-auto inline-flex items-center gap-1 text-[12px] font-bold text-[#DC143C]">
                More info
                <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-col items-center gap-3 mt-10 sm:mt-12">
          <Link href="/accounts" className="btn-pill text-[16px] px-8 py-3.5 no-underline">
            Choose Account Now
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </Link>
          <p className="text-[13px] text-black/45">Manage your Powerups anytime from your trader dashboard.</p>
        </div>
      </div>

      { }
      {active && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in"
          onClick={() => setActive(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 sm:p-7 relative animate-fade-up"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setActive(null)}
              aria-label="Close"
              className="absolute top-4 right-4 w-8 h-8 inline-flex items-center justify-center rounded-full text-black/40 hover:text-black/70 hover:bg-black/5 transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>

            <span className="inline-flex items-center justify-center w-12 h-12 rounded-xl text-[#DC143C] mb-4" style={{ background: 'rgba(220,20,60,0.08)' }}>
              <Icon name={active.icon} className="w-6 h-6" />
            </span>

            <div className="text-[12px] font-bold uppercase tracking-[0.1em] text-[#DC143C] mb-1">{active.benefit}</div>
            <h3 className="text-[22px] font-extrabold tracking-tight mb-3" style={{ color: '#0a0a0c' }}>{active.name}</h3>
            <p className="text-[15px] text-black/65 leading-relaxed mb-5">{active.desc}</p>

            <div className="flex items-center justify-between pt-4 border-t border-black/[0.07]">
              <div>
                <span className="text-[18px] font-extrabold" style={{ color: '#0a0a0c' }}>{active.price}</span>
                {!active.comingSoon && <span className="text-[13px] text-black/45 font-medium"> · per account</span>}
              </div>
              {active.comingSoon ? (
                <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-black/45 bg-black/5 px-3 py-1.5 rounded-full">
                  Coming soon
                </span>
              ) : (
                <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#16a34a] bg-[#16a34a]/10 px-3 py-1.5 rounded-full">
                  Available
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
