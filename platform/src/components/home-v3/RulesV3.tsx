'use client'

import Link from 'next/link'
import {
  EVAL_RULES_COLUMNS,
  EVAL_RULES_STATIC_ROWS,
  EVAL_RULES_FOOTNOTE,
  EVAL_RULES_NOTE,
} from '@/app/home-data'
import { useReveal } from './useReveal'

const usd = (n: number) => `$${n.toLocaleString('en-US')}`

const PAYOUT_CARDS = [
  {
    stat: '8',
    unit: 'trading days',
    title: 'Minimum activity',
    body: 'Trade on at least 8 days before your first payout. Trade as many more as you like — no maximum.',
  },
  {
    stat: '6',
    unit: 'days ≥ $130',
    title: 'Winning days',
    body: 'Six of those days must close up at least $130 in profit each. That is the consistency we ask for — nothing more.',
  },
  {
    stat: '$2,000',
    unit: '90 / 10 split',
    title: 'Per payout cycle',
    body: 'Request $500–$2,000 gross per cycle. 90% lands in your bank, 10% is ours. Approved funds dispatch in minutes.',
  },
] as const

export default function RulesV3() {
  const { ref, shown } = useReveal<HTMLDivElement>()

  const PAYOUT_BASE = 5

  return (
    <section id="rules" className="relative px-4 sm:px-6 py-20 sm:py-28">
      <div
        ref={ref}
        className={`rv-armed ${shown ? 'rv-shown' : ''} max-w-[1180px] mx-auto min-w-0`}
      >
        { }
        <div className="max-w-[680px] mx-auto text-center">
          {
 }
          <span
            className="rv-item hv3-eyebrow justify-center"
            style={{ ['--rv-i' as string]: 0 }}
          >
            The rules, in full
          </span>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] sm:text-[44px] leading-[1.04]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            Simple rules.{' '}
            <span className="hv3-gradient-text">No hidden gotchas.</span>
          </h2>
          <p
            className="rv-item mt-4 text-[15px] sm:text-[17px] leading-relaxed text-white/65"
            style={{ ['--rv-i' as string]: 2 }}
          >
            {EVAL_RULES_NOTE}
          </p>
        </div>

        { }
        <div
          className="rv-item mt-9 sm:mt-11 hv3-card overflow-hidden"
          style={{ ['--rv-i' as string]: 3 }}
        >
          <div className="rv3-scroll overflow-x-auto min-w-0">
            <table className="rv3-table w-full min-w-[560px] border-collapse text-left">
              <thead>
                <tr>
                  <th className="rv3-th rv3-th--rule" scope="col">
                    <span className="hv3-mono text-[10.5px] uppercase tracking-[0.16em] text-white/40">
                      Rule
                    </span>
                  </th>
                  {EVAL_RULES_COLUMNS.map((c) => (
                    <th key={c.size} className="rv3-th rv3-th--size" scope="col">
                      <span className="hv3-mono text-[13px] sm:text-[14px] font-bold text-white">
                        {c.label}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                { }
                <tr className="rv3-row">
                  <th scope="row" className="rv3-td rv3-td--label">
                    Profit Target
                  </th>
                  {EVAL_RULES_COLUMNS.map((c) => (
                    <td key={c.size} className="rv3-td rv3-td--val">
                      <span className="hv3-mono text-[13.5px] sm:text-[14.5px] font-semibold text-white">
                        {usd(c.profitTarget)}
                      </span>
                    </td>
                  ))}
                </tr>
                { }
                <tr className="rv3-row">
                  <th scope="row" className="rv3-td rv3-td--label">
                    Trailing Drawdown
                  </th>
                  {EVAL_RULES_COLUMNS.map((c) => (
                    <td key={c.size} className="rv3-td rv3-td--val">
                      <span className="hv3-mono text-[13.5px] sm:text-[14.5px] font-semibold text-white/90">
                        {usd(c.trailingDrawdown)}
                      </span>
                    </td>
                  ))}
                </tr>
                {
 }
                {EVAL_RULES_STATIC_ROWS.map((r) => (
                  <tr key={r.rule} className="rv3-row">
                    <th scope="row" className="rv3-td rv3-td--label">
                      {r.rule}
                    </th>
                    <td
                      className="rv3-td rv3-td--span"
                      colSpan={EVAL_RULES_COLUMNS.length}
                    >
                      <span className="rv3-none">{r.value}</span>
                      <span className="hv3-mono ml-2 text-[11px] uppercase tracking-[0.14em] text-white/35">
                        all sizes
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        { }
        <p
          className="rv-item mt-4 mx-auto max-w-[760px] text-center text-[12.5px] leading-relaxed text-white/40"
          style={{ ['--rv-i' as string]: 4 }}
        >
          {EVAL_RULES_FOOTNOTE}
        </p>

        { }
        <div className="mt-12 sm:mt-14 text-center">
          { }
          <span
            className="rv-item hv3-eyebrow justify-center"
            style={{ ['--rv-i' as string]: PAYOUT_BASE - 1 }}
          >
            Getting paid
          </span>
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 text-left">
            {PAYOUT_CARDS.map((card, i) => (
              <div
                key={card.title}
                className="rv-item hv3-card min-w-0 p-5 sm:p-6"
                style={{ ['--rv-i' as string]: PAYOUT_BASE + i }}
              >
                <span className="hv3-eyebrow !text-[10px] !tracking-[0.16em]">
                  {card.title}
                </span>
                <div className="mt-4 flex items-baseline gap-2 flex-wrap">
                  <span className="hv3-mono text-[40px] sm:text-[44px] font-bold leading-none tracking-tight text-white">
                    {card.stat}
                  </span>
                  <span className="hv3-mono text-[12px] uppercase tracking-[0.14em] text-[#ff5e7a]">
                    {card.unit}
                  </span>
                </div>
                <p className="mt-4 text-[13.5px] leading-relaxed text-white/65">
                  {card.body}
                </p>
              </div>
            ))}
          </div>
        </div>

        { }
        <div
          className="rv-item mt-9 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3"
          style={{ ['--rv-i' as string]: PAYOUT_BASE + PAYOUT_CARDS.length }}
        >
          <Link
            href="/accounts"
            className="hv3-btn hv3-btn-primary outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
          >
            Start Evaluation →
          </Link>
          <Link
            href="/rulebook"
            className="hv3-btn hv3-btn-ghost outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
          >
            Read the full rulebook
          </Link>
        </div>
      </div>

      { }
      <style jsx>{`
        .rv3-th {
          padding: 16px 14px;
          vertical-align: middle;
          border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        }
        .rv3-th--rule {
          text-align: left;
          width: 30%;
        }
        .rv3-th--size {
          text-align: center;
        }
        .rv3-td {
          padding: 15px 14px;
          vertical-align: middle;
          border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        }
        .rv3-row:last-child .rv3-td {
          border-bottom: 0;
        }
        .rv3-td--label {
          text-align: left;
          font-size: 13.5px;
          font-weight: 500;
          color: rgba(244, 244, 246, 0.85);
        }
        .rv3-td--val {
          text-align: center;
        }
        .rv3-td--span {
          text-align: center;
        }
        /* The "None" emphasis — drawn as a crimson-tinted pill-free token so it
           reads as the headline answer, not a checkbox. */
        .rv3-none {
          font-family: var(--hv3-mono);
          font-size: 14px;
          font-weight: 700;
          letter-spacing: -0.01em;
          color: #ff6b85;
          text-shadow: 0 0 16px rgba(220, 20, 60, 0.4);
        }
        /* Subtle zebra so size columns scan cleanly */
        .rv3-row:nth-child(even) .rv3-td--val {
          background: rgba(255, 255, 255, 0.015);
        }
      `}</style>
    </section>
  )
}
