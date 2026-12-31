'use client'

import '../home-v3/home-v3.css'
import '../home-v4/home-v4-page.css'
import './powerup-rules.css'

import { useState } from 'react'
import Link from 'next/link'

import ScrollProgressV3 from '../home-v3/ScrollProgressV3'
import HomeNavV3 from '../home-v3/HomeNavV3'
import FooterV3 from '../home-v3/FooterV3'
import PowerUpsV4 from '../home-v4/PowerUpsV4'
import { POWERUPS_FAQ } from '@/lib/powerups-faq'

const GROUND_RULES: { title: string; body: string }[] = [
  {
    title: 'Always optional, never required',
    body: 'Power-ups are optional paid add-ons. Your account works fully without any of them. You only buy a power-up if you want to bend one specific rule to how you actually trade.',
  },
  {
    title: 'Activated per account',
    body: 'Each power-up is applied to one account that you choose, and it only affects that account. It is not account-wide. If you trade more than one account, you decide which ones get which power-ups.',
  },
  {
    title: 'Eligible accounts',
    body: 'Active evaluation and funded accounts can use power-ups. Diesel (instant-funded) accounts are not eligible.',
  },
  {
    title: 'A waiver covers one rule only',
    body: 'A conduct waiver waives one specific payout-conduct rule on that account, so a payout is not flagged for that single behavior. It does not waive your drawdown, profit target, or trading-day requirements, and every other rule still applies.',
  },
  {
    title: 'Egregious conduct is never waivable',
    body: 'No power-up excuses fraud or market manipulation. Each waiver only relaxes the one conduct rule it names. Egregious conduct is never waivable, no matter which power-ups you own.',
  },
  {
    title: 'One-time, and non-refundable once activated',
    body: 'Conduct waivers are a one-time purchase per account with permanent ownership. Power-ups are non-refundable once activated on an account. Your card is tokenized securely at our payment processor, and we never store card details.',
  },
]

function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`pur-faq-item${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="pur-faq-q"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{q}</span>
        <svg
          className="pur-faq-chev"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.2}
          viewBox="0 0 24 24"
          aria-hidden
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <div className="pur-faq-a" hidden={!open}>
        <p>{a}</p>
      </div>
    </div>
  )
}

export default function PowerupRules() {
  return (
    <div className="hv4-skin hv4-page">
      {
 }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        <ScrollProgressV3 />
        <HomeNavV3 />

        <main>
          { }
          <section className="hv4-section pur-hero" aria-label="Power-up rules">
            <div className="hv4-section-head">
              <span className="hv4-eyebrow-pill">Power-up rules</span>
              <h1 className="hv4-section-title">
                How power-ups{' '}
                <span className="hv3-gradient-text">work.</span>
              </h1>
              <p className="hv4-section-sub">
                Power-ups are optional paid add-ons for your account. Each one
                bends a single rule to fit how you actually trade. This page
                covers the rules that govern the power-ups themselves, not your
                trading or payout rules.
              </p>
            </div>
          </section>

          { }
          <section className="hv4-section pur-rules" aria-label="Ground rules">
            <div className="hv4-section-head">
              <span className="hv4-eyebrow-pill">The ground rules</span>
              <h2 className="hv4-section-title">
                What every power-up has in{' '}
                <span className="hv3-gradient-text">common.</span>
              </h2>
            </div>
            <div className="pur-rules-grid">
              {GROUND_RULES.map((r, i) => (
                <article key={r.title} className="hv3-card pur-rule">
                  <span className="pur-rule-num">{String(i + 1).padStart(2, '0')}</span>
                  <h3 className="pur-rule-title">{r.title}</h3>
                  <p className="pur-rule-body">{r.body}</p>
                </article>
              ))}
            </div>
          </section>

          {
 }
          <section className="hv4-section" id="power-ups" aria-label="Every power-up">
            <div className="hv4-section-head">
              <span className="hv4-eyebrow-pill">Every power-up</span>
              <h2 className="hv4-section-title">
                The full{' '}
                <span className="hv3-gradient-text">loadout.</span>
              </h2>
              <p className="hv4-section-sub">
                Each card shows the power-up, exactly which rule it bends or
                waives, and its one-time price. Activate any of them per account
                from your trader dashboard once you are funded.
              </p>
            </div>
            <PowerUpsV4 />
          </section>

          { }
          <section className="hv4-section pur-faq" id="faq" aria-label="Power-up questions">
            <div className="hv4-section-head">
              <span className="hv4-eyebrow-pill">Common questions</span>
              <h2 className="hv4-section-title">
                Power-up{' '}
                <span className="hv3-gradient-text">questions.</span>
              </h2>
            </div>
            <div className="pur-faq-list">
              {POWERUPS_FAQ.map((f) => (
                <FaqItem key={f.q} q={f.q} a={f.a} />
              ))}
            </div>
            <div className="pur-faq-foot">
              <Link href="/faq" className="hv4-faq-cta-btn">
                Read the full FAQ
              </Link>
              <Link href="/accounts" className="hv4-pups-cta-btn">
                Get funded
                <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.4} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
                </svg>
              </Link>
            </div>
          </section>
        </main>

        <FooterV3 />
      </div>
    </div>
  )
}
