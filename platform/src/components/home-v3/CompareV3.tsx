'use client'

import { BRAND } from '@/config/brand'

import Link from 'next/link'
import {
  WHY_DIFFERENT_MATRIX,
  WHY_DIFFERENT_PRICE_ROW,
  WHY_DIFFERENT_SUBHEADING,
  LOWEST_FULL_PRICE_USD,
  type MatrixCell,
} from '@/app/home-data'
import { ACTIVE_PROMO, promoDiscountedPrice } from '@/lib/promo'
import { useReveal } from './useReveal'

const FIRMS = [
  { key: 'topstep', label: 'Topstep' },
  { key: 'apex', label: 'Apex' },
  { key: 'fundednext', label: 'FundedNext' },
] as const

type FirmKey = (typeof FIRMS)[number]['key']

function Mark({ ok, tone }: { ok: boolean; tone: 'pilot' | 'muted' }) {
  return (
    <span
      className={`cv3-mark cv3-mark--${ok ? 'yes' : 'no'} cv3-mark--${tone}`}
      role="img"
      aria-label={ok ? 'Yes' : 'No'}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden focusable="false">
        {ok ? (
          <path
            d="M3.5 8.6 6.4 11.5 12.5 5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <path
            d="M5 5 11 11 M11 5 5 11"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        )}
      </svg>
    </span>
  )
}

function Cell({ value, isPilot }: { value: MatrixCell; isPilot: boolean }) {
  if (typeof value === 'boolean') {
    return <Mark ok={value} tone={isPilot ? 'pilot' : 'muted'} />
  }
  return (
    <span
      className={`hv3-mono text-[13px] sm:text-[13.5px] ${
        isPilot ? 'font-semibold text-white' : 'text-white/65'
      }`}
    >
      {value}
    </span>
  )
}

export default function CompareV3() {
  const { ref, shown } = useReveal<HTMLDivElement>()

  const lowest = ACTIVE_PROMO.live
    ? promoDiscountedPrice(LOWEST_FULL_PRICE_USD)
    : LOWEST_FULL_PRICE_USD
  const pilotPrice = `$${lowest.toFixed(0)} one-time`

  const rows = [
    ...WHY_DIFFERENT_MATRIX,
    {
      label: WHY_DIFFERENT_PRICE_ROW.label,
      pilot: pilotPrice as MatrixCell,
      topstep: WHY_DIFFERENT_PRICE_ROW.topstep as MatrixCell,
      apex: WHY_DIFFERENT_PRICE_ROW.apex as MatrixCell,
      fundednext: WHY_DIFFERENT_PRICE_ROW.fundednext as MatrixCell,
    },
  ]

  const ROW_BASE = 3

  return (
    <section id="compare" className="relative px-4 sm:px-6 py-20 sm:py-28">
      <div
        ref={ref}
        className={`rv-armed ${shown ? 'rv-shown' : ''} max-w-[1180px] mx-auto min-w-0`}
      >
        { }
        <div className="max-w-[680px] mx-auto text-center">
          <div className="rv-item flex justify-center" style={{ ['--rv-i' as string]: 0 }}>
            <span className="hv3-eyebrow">Built differently</span>
          </div>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] sm:text-[44px] leading-[1.04]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            How {BRAND.name} stacks up{' '}
            <span className="hv3-gradient-text">against the rest.</span>
          </h2>
          <p
            className="rv-item mt-4 text-[15px] sm:text-[17px] leading-relaxed text-white/65"
            style={{ ['--rv-i' as string]: 2 }}
          >
            {WHY_DIFFERENT_SUBHEADING}
          </p>
        </div>

        { }
        <div
          className="rv-item mt-9 sm:mt-11 hv3-card overflow-hidden"
          style={{ ['--rv-i' as string]: ROW_BASE - 1 }}
        >
          <div className="cv3-scroll overflow-x-auto min-w-0">
            <table className="cv3-table w-full min-w-[640px] border-collapse text-left">
              <thead>
                <tr>
                  <th className="cv3-th cv3-th--feature" scope="col">
                    <span className="hv3-mono text-[10.5px] uppercase tracking-[0.16em] text-white/40">
                      Feature
                    </span>
                  </th>
                  { }
                  <th className="cv3-th cv3-th--pilot" scope="col">
                    <span className="cv3-pilot-tag">{BRAND.name}</span>
                  </th>
                  {FIRMS.map((f) => (
                    <th key={f.key} className="cv3-th cv3-th--firm" scope="col">
                      <span className="hv3-mono text-[12px] sm:text-[13px] font-semibold text-white/55">
                        {f.label}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr
                    key={row.label}
                    className="rv-item cv3-row"
                    style={{ ['--rv-i' as string]: ROW_BASE + i }}
                  >
                    <th scope="row" className="cv3-td cv3-td--label">
                      <span className="text-[13.5px] sm:text-[14.5px] font-medium text-white/85">
                        {row.label}
                      </span>
                    </th>
                    { }
                    <td className="cv3-td cv3-td--pilot">
                      <Cell value={row.pilot} isPilot />
                    </td>
                    {FIRMS.map((f) => (
                      <td key={f.key} className="cv3-td cv3-td--firm">
                        <Cell value={row[f.key as FirmKey]} isPilot={false} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {

 }
        <p
          className="rv-item mt-6 text-center text-[12px] leading-relaxed text-white/40 min-w-0"
          style={{ ['--rv-i' as string]: ROW_BASE + rows.length }}
        >
          Compared June 2026 from each firm&apos;s published rules —{' '}
          <Link
            href="/vs"
            className="underline decoration-white/25 underline-offset-2 hover:text-white/70 outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608] rounded-[3px]"
          >
            see full sourced comparisons
          </Link>
          .
        </p>

        { }
        <div
          className="rv-item mt-7 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3"
          style={{ ['--rv-i' as string]: ROW_BASE + rows.length + 1 }}
        >
          <Link
            href="/accounts"
            className="hv3-btn hv3-btn-primary outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
          >
            Start Evaluation →
          </Link>
          <Link
            href="/vs"
            className="hv3-btn hv3-btn-ghost outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
          >
            See full comparisons
          </Link>
        </div>
      </div>

      {

 }
      <style jsx>{`
        /* Header cells */
        .cv3-th {
          padding: 16px 14px;
          vertical-align: middle;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        }
        .cv3-th--feature {
          width: 30%;
        }
        .cv3-th--firm,
        .cv3-th--pilot {
          text-align: center;
          width: 17.5%;
        }
        /* The ${BRAND.name} header — crimson wash + glow, rounded top, left+right rule.
           This is the column-highlight signal that elevates our column. */
        .cv3-th--pilot {
          position: relative;
          background:
            linear-gradient(
              180deg,
              rgba(220, 20, 60, 0.22),
              rgba(220, 20, 60, 0.08)
            );
          border-bottom-color: rgba(220, 20, 60, 0.45);
          box-shadow:
            inset 1px 0 0 rgba(220, 20, 60, 0.4),
            inset -1px 0 0 rgba(220, 20, 60, 0.4);
        }
        .cv3-pilot-tag {
          display: inline-flex;
          align-items: center;
          font-family: var(--hv3-mono);
          font-size: 13px;
          font-weight: 700;
          letter-spacing: -0.01em;
          color: #ff5e7a;
          text-shadow: 0 0 18px rgba(220, 20, 60, 0.55);
        }

        /* Body cells */
        .cv3-td {
          padding: 14px;
          vertical-align: middle;
          border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        }
        .cv3-row:last-child .cv3-td {
          border-bottom: 0;
        }
        .cv3-td--label {
          text-align: left;
          font-weight: 500;
        }
        .cv3-td--firm,
        .cv3-td--pilot {
          text-align: center;
        }
        /* The highlighted ${BRAND.name} column body — faint crimson wash + side rules
           so it reads as one continuous elevated lane top-to-bottom. */
        .cv3-td--pilot {
          background: rgba(220, 20, 60, 0.06);
          box-shadow:
            inset 1px 0 0 rgba(220, 20, 60, 0.4),
            inset -1px 0 0 rgba(220, 20, 60, 0.4);
        }
        .cv3-row:last-child .cv3-td--pilot {
          box-shadow:
            inset 1px 0 0 rgba(220, 20, 60, 0.4),
            inset -1px 0 0 rgba(220, 20, 60, 0.4),
            inset 0 -1px 0 rgba(220, 20, 60, 0.4);
          border-bottom-left-radius: 14px;
          border-bottom-right-radius: 14px;
        }
        /* Zebra on non-pilot rows for scan-ability (very subtle) */
        .cv3-row:nth-child(even) .cv3-td--label,
        .cv3-row:nth-child(even) .cv3-td--firm {
          background: rgba(255, 255, 255, 0.015);
        }

        /* ✓ / ✗ glyph chips */
        .cv3-mark {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 26px;
          height: 26px;
          border-radius: 8px;
          border: 1px solid transparent;
        }
        .cv3-mark--yes.cv3-mark--pilot {
          color: #ff6b85;
          background: rgba(220, 20, 60, 0.16);
          border-color: rgba(220, 20, 60, 0.5);
          box-shadow: 0 0 14px rgba(220, 20, 60, 0.3);
        }
        .cv3-mark--yes.cv3-mark--muted {
          color: rgba(244, 244, 246, 0.7);
          background: rgba(255, 255, 255, 0.05);
          border-color: rgba(255, 255, 255, 0.1);
        }
        .cv3-mark--no.cv3-mark--pilot,
        .cv3-mark--no.cv3-mark--muted {
          color: rgba(244, 244, 246, 0.28);
          background: rgba(255, 255, 255, 0.03);
          border-color: rgba(255, 255, 255, 0.07);
        }
      `}</style>
    </section>
  )
}
