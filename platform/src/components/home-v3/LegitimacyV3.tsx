'use client'

import { useReveal } from './useReveal'
import { LEGITIMACY_CALLOUTS } from '@/app/home-data'

function CalloutIcon({ title, className }: { title: string; className?: string }) {
  const common = {
    className,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    viewBox: '0 0 24 24',
    'aria-hidden': true,
  }
  if (title.toLowerCase().includes('real money')) {

    return (
      <svg {...common}>
        <path d="M3 9l9-5 9 5" />
        <path d="M4 9v9m4-9v9m4-9v9m4-9v9m4-9v9" />
        <path d="M3 21h18" />
      </svg>
    )
  }
  if (title.toLowerCase().includes('simulated')) {

    return (
      <svg {...common}>
        <path d="M3 3v18h18" />
        <path d="M7 14v3M7 11h0M11 9v6M15 6v9M19 11v3" />
        <rect x="6" y="11" width="2" height="6" />
        <rect x="10" y="9" width="2" height="8" />
        <rect x="14" y="6" width="2" height="11" />
        <rect x="18" y="11" width="2" height="5" />
      </svg>
    )
  }
  if (title.toLowerCase().includes('instant')) {

    return (
      <svg {...common}>
        <path d="M13 2L4.5 13.5H11l-1 8.5L19.5 10H13l0-8z" />
      </svg>
    )
  }

  return (
    <svg {...common}>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20a6 6 0 0 1 12 0" />
      <path d="M16 5.5a3 3 0 0 1 0 5M17 14a6 6 0 0 1 4 6" />
    </svg>
  )
}

type Callout = (typeof LEGITIMACY_CALLOUTS)[number]

function LeadTile({ c, i }: { c: Callout; i: number }) {
  return (
    <div
      className="rv-item hv3-card lv3-tile lv3-lead min-w-0"
      style={{ ['--rv-i' as string]: i }}
    >
      <span className="lv3-icon lv3-icon-lead shrink-0">
        <CalloutIcon title={c.title} className="w-8 h-8" />
      </span>
      <div className="min-w-0">
        <h3 className="lv3-lead-title min-w-0 break-words font-extrabold tracking-tight text-[22px] sm:text-[26px] lg:text-[28px] leading-[1.1]">
          {c.title}
        </h3>
        <p className="mt-2.5 min-w-0 break-words leading-relaxed text-white/60 text-[15px] sm:text-[15.5px] max-w-[560px]">
          {c.body}
        </p>
      </div>
    </div>
  )
}

function Tile({ c, i }: { c: Callout; i: number }) {
  return (
    <div
      className="rv-item hv3-card lv3-tile min-w-0"
      style={{ ['--rv-i' as string]: i }}
    >
      <span className="lv3-icon">
        <CalloutIcon title={c.title} className="w-6 h-6" />
      </span>
      <h3 className="mt-4 min-w-0 break-words font-extrabold tracking-tight text-[17px] sm:text-[19px] leading-snug">
        {c.title}
      </h3>
      <p className="mt-2.5 min-w-0 break-words leading-relaxed text-white/60 text-[14px] sm:text-[14.5px]">
        {c.body}
      </p>
    </div>
  )
}

export default function LegitimacyV3() {
  const { ref, shown } = useReveal<HTMLDivElement>({ threshold: 0.18 })
  const [lead, ...rest] = LEGITIMACY_CALLOUTS

  return (
    <section className="relative px-4 sm:px-6 py-20 sm:py-28">
      <style jsx>{`
        /* Robust, overflow-proof layout: a vertical stack — the dominant lead
           tile on top, three equal supporting tiles below. No grid row-spanning
           (which left an empty cell and clipped on wide viewports). minmax(0,1fr)
           lets every sub-track shrink, so the row can never overflow. */
        .lv3-grid {
          display: flex;
          flex-direction: column;
          gap: 1rem;
        }
        .lv3-sub {
          display: grid;
          grid-template-columns: 1fr;
          gap: 1rem;
        }
        @media (min-width: 640px) {
          .lv3-sub {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }
        @media (min-width: 768px) {
          .lv3-grid {
            gap: 1.25rem;
          }
          .lv3-sub {
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 1.25rem;
          }
        }

        .lv3-tile {
          padding: 1.4rem 1.5rem;
          overflow: hidden;
        }
        @media (min-width: 640px) {
          .lv3-tile {
            padding: 1.65rem 1.75rem;
          }
        }
        /* Lead tile: comfortable, balanced padding; content must FIT (no crammed
           oversized text). Title scales down a touch and wraps; body capped. */
        .lv3-lead {
          padding: 1.75rem 1.85rem;
          position: relative;
          isolation: isolate;
          display: flex;
          flex-direction: column;
          gap: 1rem;
        }
        @media (min-width: 640px) {
          .lv3-lead {
            padding: 2.1rem 2.2rem;
          }
        }
        @media (min-width: 768px) {
          /* fill the wide footprint: icon beside the text, vertically centered */
          .lv3-lead {
            flex-direction: row;
            align-items: center;
            gap: 1.5rem;
          }
        }
        /* Subtle crimson ambient wash so the dominant tile reads as a hero,
           not an empty box. Sits behind content, clipped by the card overflow. */
        .lv3-lead::before {
          content: '';
          position: absolute;
          z-index: -1;
          top: -30%;
          right: -20%;
          width: 70%;
          height: 80%;
          background: radial-gradient(
            closest-side,
            rgba(220, 20, 60, 0.16),
            rgba(220, 20, 60, 0) 72%
          );
          pointer-events: none;
        }
        .lv3-lead-title {
          text-wrap: balance;
          overflow-wrap: anywhere;
        }

        .lv3-icon {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 44px;
          height: 44px;
          border-radius: 12px;
          color: var(--hv3-crimson, #dc143c);
          background: rgba(220, 20, 60, 0.1);
          border: 1px solid rgba(220, 20, 60, 0.22);
        }
        .lv3-icon-lead {
          width: 52px;
          height: 52px;
          border-radius: 14px;
        }
      `}</style>

      <div className="max-w-[1180px] mx-auto min-w-0">
        <div
          ref={ref}
          className={`rv-armed ${shown ? 'rv-shown' : ''}`}
        >
          { }
          <div className="max-w-[620px] mx-auto text-center">
            <div className="rv-item flex justify-center" style={{ ['--rv-i' as string]: 0 }}>
              <span className="hv3-eyebrow">How we actually pay</span>
            </div>
            <h2
              className="rv-item hv3-display mt-4 text-[32px] sm:text-[44px] leading-[1.04]"
              style={{ ['--rv-i' as string]: 1 }}
            >
              Real money. <span className="hv3-gradient-text">No games.</span>
            </h2>
          </div>

          { }
          <div className="lv3-grid mt-10">
            <LeadTile c={lead} i={2} />
            <div className="lv3-sub">
              {rest.map((c, idx) => (
                <Tile key={c.title} c={c} i={3 + idx} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
