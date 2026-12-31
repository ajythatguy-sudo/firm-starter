'use client'

import { BRAND } from '@/config/brand'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { useReveal } from '../home-v3/useReveal'
import {
  GIVEAWAY_END_ISO,
  GIVEAWAY_END_LABEL,
} from '@/config/giveaway'

const RULES_HREF = '/legal/giveaway-rules'
const DISCORD_INVITE = BRAND.community

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function useGiveawayCountdown() {
  const target = useMemo(() => new Date(GIVEAWAY_END_ISO).getTime(), [])
  const [mounted, setMounted] = useState(false)
  const [now, setNow] = useState<number>(target)

  useEffect(() => {
    setMounted(true)
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  const diff = Math.max(0, target - now)
  return {
    mounted,
    ended: mounted && diff === 0,
    days: Math.floor(diff / 86400000),
    hours: Math.floor((diff % 86400000) / 3600000),
    mins: Math.floor((diff % 3600000) / 60000),
    secs: Math.floor((diff % 60000) / 1000),
  }
}

const STEPS: { label: string }[] = [
  {
    label:
      `Get a ${BRAND.name} account started January 1 or later - use code SAMPLE for 40% off an Electric account.`,
  },
  { label: `Join the ${BRAND.name} Discord.` },
  {
    label:
      `Post content promoting ${BRAND.name}, tag us on Instagram, TikTok, or X, then submit your entry.`,
  },
]

export default function GiveawayV4() {
  const { ref, shown } = useReveal<HTMLDivElement>()
  const cd = useGiveawayCountdown()

  return (
    <section
      className="hv4-section"
      id="july-giveaway"
      aria-label="July giveaway"
    >
      <div
        ref={ref}
        className={`gwv4-wrap rv-armed ${shown ? 'rv-shown' : ''}`}
      >
        <div className="gwv4-card">
          { }
          <div className="gwv4-glow" aria-hidden />
          <div className="gwv4-sheen" aria-hidden />

          <div className="gwv4-main">
            <span className="hv4-eyebrow-pill">July Giveaway</span>

            <h2 className="gwv4-title">
              Win a{' '}
              <span className="hv3-gradient-text">prize</span>{' '}
              this July.
            </h2>

            <p className="gwv4-sub">
              Free to enter. A judged skill contest, not a raffle. The single
              best entry wins.
            </p>

            {

 }
            <div className="gwv4-cd" aria-live="off">
              {cd.ended ? (
                <p className="gwv4-cd-ended">This giveaway has ended.</p>
              ) : (
                <div className="gwv4-cd-clock" role="timer" aria-label={`Ends ${GIVEAWAY_END_LABEL}`}>
                  <div className="gwv4-cd-unit">
                    <span className="gwv4-cd-num">{cd.mounted ? pad2(cd.days) : '--'}</span>
                    <span className="gwv4-cd-cap">Days</span>
                  </div>
                  <span className="gwv4-cd-sep">:</span>
                  <div className="gwv4-cd-unit">
                    <span className="gwv4-cd-num">{cd.mounted ? pad2(cd.hours) : '--'}</span>
                    <span className="gwv4-cd-cap">Hrs</span>
                  </div>
                  <span className="gwv4-cd-sep">:</span>
                  <div className="gwv4-cd-unit">
                    <span className="gwv4-cd-num">{cd.mounted ? pad2(cd.mins) : '--'}</span>
                    <span className="gwv4-cd-cap">Min</span>
                  </div>
                  <span className="gwv4-cd-sep">:</span>
                  <div className="gwv4-cd-unit">
                    <span className="gwv4-cd-num">{cd.mounted ? pad2(cd.secs) : '--'}</span>
                    <span className="gwv4-cd-cap">Sec</span>
                  </div>
                </div>
              )}
              <p className="gwv4-cd-label">Ends {GIVEAWAY_END_LABEL}</p>
            </div>

            { }
            <div className="gwv4-elig">
              <p className="gwv4-elig-head">How to enter</p>
              <ol className="gwv4-elig-list">
                {STEPS.map((s, i) => (
                  <li key={s.label} className="gwv4-elig-item">
                    <span className="gwv4-elig-n" aria-hidden>
                      {i + 1}
                    </span>
                    <span className="gwv4-elig-copy">
                      <span className="gwv4-elig-note">{s.label}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>

            { }
            <div className="gwv4-cta-row">
              <Link href="/accounts" className="gwv4-cta-primary">
                Get funded
              </Link>
              <a
                href={DISCORD_INVITE}
                target="_blank"
                rel="noopener noreferrer"
                className="gwv4-cta-ghost"
              >
                Join the Discord
              </a>
            </div>
            <p className="gwv4-code-line">
              Use code <strong>SAMPLE</strong> for 40% off 1 Electric account.
            </p>
            <p className="gwv4-rules-line">
              <Link href={RULES_HREF} className="gwv4-rules-link">
                Official rules
              </Link>
            </p>
          </div>
        </div>
      </div>

      {
 }
      <style>{`
        .gwv4-wrap {
          position: relative;
          z-index: 1;
          max-width: 680px;
          margin: 0 auto;
          min-width: 0;
        }
        .gwv4-card {
          position: relative;
          overflow: hidden;
          border-radius: 26px;
          padding: 36px 24px;
          background:
            linear-gradient(165deg, rgba(255, 255, 255, 0.06) 0%, rgba(255, 255, 255, 0.015) 100%),
            rgba(11, 9, 12, 0.6);
          border: 1px solid rgba(220, 20, 60, 0.24);
          backdrop-filter: blur(16px) saturate(150%);
          -webkit-backdrop-filter: blur(16px) saturate(150%);
          box-shadow:
            inset 0 1px 0 rgba(255, 255, 255, 0.08),
            0 24px 60px rgba(0, 0, 0, 0.46);
        }
        @media (min-width: 768px) {
          .gwv4-card { padding: 48px 44px; }
        }
        /* Ambient crimson prize glow, top-right. */
        .gwv4-glow {
          position: absolute;
          top: -30%;
          right: -10%;
          width: 60%;
          height: 120%;
          background: radial-gradient(closest-side, rgba(220, 20, 60, 0.28), transparent 72%);
          filter: blur(24px);
          pointer-events: none;
        }
        .gwv4-sheen {
          position: absolute;
          inset: 0;
          background: linear-gradient(115deg, transparent 40%, rgba(255, 255, 255, 0.05) 50%, transparent 60%);
          transform: translateX(-30%);
          animation: gwv4-sheen 7s ease-in-out infinite;
          pointer-events: none;
        }
        @keyframes gwv4-sheen {
          0%, 100% { transform: translateX(-30%); opacity: 0; }
          50% { transform: translateX(30%); opacity: 1; }
        }

        .gwv4-main {
          position: relative;
          z-index: 1;
          min-width: 0;
        }
        .gwv4-title {
          margin: 18px 0 0;
          font-size: clamp(30px, 5vw, 44px);
          font-weight: 800;
          letter-spacing: -0.035em;
          line-height: 1.03;
        }
        .gwv4-sub {
          margin: 16px 0 0;
          max-width: 46ch;
          font-size: clamp(15px, 2vw, 17px);
          line-height: 1.55;
          color: var(--hv3-muted);
        }

        /* How to enter */
        .gwv4-elig { margin-top: 26px; }
        .gwv4-elig-head {
          margin: 0 0 12px;
          font-family: var(--hv3-mono);
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.18em;
          text-transform: uppercase;
          color: var(--hv3-muted);
        }
        .gwv4-elig-list {
          margin: 0;
          padding: 0;
          list-style: none;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .gwv4-elig-item {
          display: flex;
          align-items: flex-start;
          gap: 12px;
          min-width: 0;
        }
        .gwv4-elig-n {
          flex: 0 0 auto;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 26px;
          height: 26px;
          border-radius: 8px;
          font-family: var(--hv3-mono);
          font-size: 12px;
          font-weight: 700;
          color: #fff;
          background: linear-gradient(180deg, var(--hv3-crimson) 0%, var(--hv3-crimson-deep) 100%);
          box-shadow: 0 6px 16px rgba(220, 20, 60, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.2);
        }
        .gwv4-elig-copy { display: flex; flex-direction: column; min-width: 0; }
        .gwv4-elig-note {
          font-size: 14.5px;
          line-height: 1.5;
          color: rgba(255, 255, 255, 0.9);
        }

        /* CTAs */
        .gwv4-cta-row {
          margin-top: 28px;
          display: flex;
          flex-wrap: wrap;
          gap: 12px;
        }
        .gwv4-cta-primary {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 13px 26px;
          border-radius: 9999px;
          font-size: 14px;
          font-weight: 700;
          letter-spacing: -0.01em;
          text-decoration: none;
          color: var(--hv3-ink);
          background: linear-gradient(180deg, var(--hv3-crimson) 0%, var(--hv3-crimson-deep) 100%);
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 14px 38px rgba(220, 20, 60, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.18);
          transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.28s ease;
        }
        .gwv4-cta-primary:hover {
          transform: translateY(-1px);
          box-shadow: 0 18px 46px rgba(220, 20, 60, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.22);
        }
        .gwv4-cta-ghost {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 13px 24px;
          border-radius: 9999px;
          font-size: 14px;
          font-weight: 600;
          letter-spacing: -0.01em;
          text-decoration: none;
          color: rgba(255, 255, 255, 0.9);
          background: rgba(255, 255, 255, 0.04);
          border: 1px solid rgba(255, 255, 255, 0.16);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.28s ease, background 0.28s ease;
        }
        .gwv4-cta-ghost:hover {
          transform: translateY(-1px);
          border-color: rgba(220, 20, 60, 0.5);
          background: rgba(220, 20, 60, 0.08);
        }
        .gwv4-code-line {
          margin: 12px 0 0;
          font-size: 13px;
          line-height: 1.5;
          color: rgba(52, 211, 153, 0.9);
        }
        .gwv4-code-line strong {
          font-family: var(--hv3-mono);
          font-weight: 800;
          letter-spacing: 0.06em;
          color: #fff;
        }
        .gwv4-rules-line {
          margin: 10px 0 0;
        }
        .gwv4-rules-link {
          font-family: var(--hv3-mono);
          font-size: 12px;
          letter-spacing: 0.04em;
          color: var(--hv3-muted);
          text-decoration: underline;
          text-underline-offset: 2px;
        }
        .gwv4-rules-link:hover { color: rgba(255, 255, 255, 0.9); }

        /* Live countdown */
        .gwv4-cd {
          margin-top: 22px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .gwv4-cd-clock {
          display: flex;
          align-items: flex-start;
          gap: 8px;
        }
        .gwv4-cd-unit {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 5px;
        }
        .gwv4-cd-num {
          font-family: var(--hv3-mono);
          font-variant-numeric: tabular-nums;
          font-size: clamp(22px, 3.4vw, 28px);
          font-weight: 800;
          line-height: 1;
          color: #fff;
          padding: 10px 12px;
          min-width: 52px;
          text-align: center;
          border-radius: 12px;
          background: linear-gradient(165deg, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.015));
          border: 1px solid rgba(220, 20, 60, 0.24);
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
        }
        .gwv4-cd-cap {
          font-family: var(--hv3-mono);
          font-size: 9.5px;
          font-weight: 700;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          color: var(--hv3-muted);
        }
        .gwv4-cd-sep {
          font-size: 22px;
          font-weight: 800;
          line-height: 1.6;
          color: var(--hv3-crimson, #dc143c);
        }
        .gwv4-cd-ended {
          margin: 0;
          font-size: 16px;
          font-weight: 800;
          color: var(--hv3-crimson, #dc143c);
        }
        .gwv4-cd-label {
          margin: 0;
          font-family: var(--hv3-mono);
          font-size: 11px;
          letter-spacing: 0.04em;
          color: var(--hv3-muted);
        }

        @media (prefers-reduced-motion: reduce) {
          .gwv4-sheen {
            animation: none;
          }
        }
      `}</style>
    </section>
  )
}
