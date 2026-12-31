'use client'

import Link from 'next/link'
import { EVAL_RULES_COLUMNS, EVAL_RULES_FOOTNOTE } from '@/app/home-data'
import { useReveal } from '../home-v3/useReveal'

const usd = (n: number) => `$${n.toLocaleString('en-US')}`

interface StyleRule {
  key: 'gas' | 'electric' | 'diesel'
  name: string
  kind: string
  rows: { label: string; value: string; good?: boolean }[]
}

const STYLE_RULES: StyleRule[] = [
  {
    key: 'gas',
    name: 'Gas',
    kind: 'Evaluation',
    rows: [
      { label: 'Drawdown', value: 'Trailing (intraday)' },
      { label: 'Daily loss limit', value: 'None', good: true },
      { label: 'Consistency rule', value: 'None', good: true },
      { label: 'Min trading days', value: 'None', good: true },
      { label: 'Overnight & weekend holds', value: 'Not allowed', good: false },
    ],
  },
  {
    key: 'electric',
    name: 'Electric',
    kind: 'Evaluation',
    rows: [
      { label: 'Drawdown', value: 'End-of-day' },
      { label: 'Daily loss limit', value: 'None', good: true },
      { label: 'Consistency rule', value: '30% (funded)' },
      { label: 'Min trading days', value: 'None', good: true },
      { label: 'Overnight & weekend holds', value: 'Not allowed', good: false },
    ],
  },
  {
    key: 'diesel',
    name: 'Diesel',
    kind: 'Instant funded',
    rows: [
      { label: 'Drawdown', value: 'Trailing (intraday)' },
      { label: 'Daily loss limit', value: 'None', good: true },
      { label: 'Consistency rule', value: '30% (funded)' },
      { label: 'Evaluation', value: 'Skipped', good: true },
      { label: 'Overnight & weekend holds', value: 'Not allowed', good: false },
    ],
  },
]

const PAYOUT_CARDS = [
  {
    stat: '8',
    unit: 'trading days',
    title: 'Minimum activity',
    body: 'Trade on at least 8 days before your first payout. Trade as many more as you like, no maximum.',
  },
  {
    stat: '6',
    unit: 'days >= $130',
    title: 'Winning days',
    body: 'Six of those days must close up at least $130 in profit each. That is the consistency we ask for at payout.',
  },
  {
    stat: '$2,000',
    unit: '90 / 10 split',
    title: 'Per payout cycle',
    body: 'Request $500 to $2,000 gross per cycle. 90% lands in your bank, 10% is ours. Approved funds dispatch in minutes.',
  },
] as const

export default function RulesV4() {
  const { ref, shown } = useReveal<HTMLDivElement>()
  const PAYOUT_BASE = 7

  return (
    <section id="rules" className="relative px-4 sm:px-6 py-20 sm:py-28">
      <div ref={ref} className={`rv-armed ${shown ? 'rv-shown' : ''} max-w-[1180px] mx-auto min-w-0`}>
        { }
        <div className="max-w-[700px] mx-auto text-center">
          <span className="rv-item hv3-eyebrow justify-center" style={{ ['--rv-i' as string]: 0 }}>
            The rules, per style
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
            No daily loss limit on any style. No minimum trading days. Overnight
            and weekend holds are NOT allowed (flat by session close). The drawdown mode and consistency rule are
            what set Gas, Electric, and Diesel apart.
          </p>
        </div>

        { }
        <div className="mt-9 sm:mt-11 grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-3">
          {STYLE_RULES.map((s, i) => (
            <div
              key={s.key}
              className="rv-item hv3-card min-w-0 p-6 sm:p-7"
              style={{ ['--rv-i' as string]: 3 + i }}
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="hv3-display text-[24px] leading-none tracking-tight text-white">
                  {s.name}
                </span>
                <span className="hv3-mono text-[10px] uppercase tracking-[0.16em] text-white/40">
                  {s.kind}
                </span>
              </div>
              <dl className="mt-5 space-y-px text-[13.5px]">
                {s.rows.map((r) => (
                  <div
                    key={r.label}
                    className="flex items-baseline justify-between gap-4 border-b border-white/[0.06] py-2.5 last:border-b-0"
                  >
                    <dt className="min-w-0 text-white/50">{r.label}</dt>
                    <dd
                      className="hv3-mono shrink-0 font-semibold"
                      style={{ color: r.good ? '#34d399' : 'rgba(255,255,255,0.9)' }}
                    >
                      {r.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>

        { }
        <div className="rv-item mt-5 hv3-card overflow-hidden" style={{ ['--rv-i' as string]: 6 }}>
          <div className="rv4-scroll overflow-x-auto min-w-0">
            <table className="rv4-table w-full min-w-[560px] border-collapse text-left">
              <thead>
                <tr>
                  <th className="rv4-th rv4-th--rule" scope="col">
                    <span className="hv3-mono text-[10.5px] uppercase tracking-[0.16em] text-white/40">
                      Per size
                    </span>
                  </th>
                  {EVAL_RULES_COLUMNS.map((c) => (
                    <th key={c.size} className="rv4-th rv4-th--size" scope="col">
                      <span className="hv3-mono text-[13px] sm:text-[14px] font-bold text-white">
                        {c.label}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="rv4-row">
                  <th scope="row" className="rv4-td rv4-td--label">
                    Profit target
                  </th>
                  {EVAL_RULES_COLUMNS.map((c) => (
                    <td key={c.size} className="rv4-td rv4-td--val">
                      <span className="hv3-mono text-[13.5px] sm:text-[14.5px] font-semibold text-white">
                        {usd(c.profitTarget)}
                      </span>
                    </td>
                  ))}
                </tr>
                <tr className="rv4-row">
                  <th scope="row" className="rv4-td rv4-td--label">
                    Max drawdown
                  </th>
                  {EVAL_RULES_COLUMNS.map((c) => (
                    <td key={c.size} className="rv4-td rv4-td--val">
                      <span className="hv3-mono text-[13.5px] sm:text-[14.5px] font-semibold text-white/90">
                        {usd(c.trailingDrawdown)}
                      </span>
                    </td>
                  ))}
                </tr>
                <tr className="rv4-row">
                  <th scope="row" className="rv4-td rv4-td--label">
                    Min winning day
                  </th>
                  <td className="rv4-td rv4-td--span" colSpan={EVAL_RULES_COLUMNS.length}>
                    <span className="rv4-emph">$130</span>
                    <span className="hv3-mono ml-2 text-[11px] uppercase tracking-[0.14em] text-white/35">
                      all sizes
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <p
          className="rv-item mt-4 mx-auto max-w-[760px] text-center text-[12.5px] leading-relaxed text-white/40"
          style={{ ['--rv-i' as string]: 6 }}
        >
          {EVAL_RULES_FOOTNOTE} On Gas and Diesel this drawdown trails intraday; on
          Electric it locks end-of-day. Profit targets and max drawdown are the same
          dollar ceilings across every rule set.
        </p>

        { }
        <div className="mt-12 sm:mt-14 text-center">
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
                <span className="hv3-eyebrow !text-[10px] !tracking-[0.16em]">{card.title}</span>
                <div className="mt-4 flex items-baseline gap-2 flex-wrap">
                  <span className="hv3-mono text-[40px] sm:text-[44px] font-bold leading-none tracking-tight text-white">
                    {card.stat}
                  </span>
                  <span className="hv3-mono text-[12px] uppercase tracking-[0.14em] text-[#ff5e7a]">
                    {card.unit}
                  </span>
                </div>
                <p className="mt-4 text-[13.5px] leading-relaxed text-white/65">{card.body}</p>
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
            href="#pricing"
            className="hv3-btn hv3-btn-primary outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
          >
            Choose your style →
          </Link>
          <Link
            href="/rules"
            className="hv3-btn hv3-btn-ghost outline-none focus-visible:ring-2 focus-visible:ring-[#ff6384] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060608]"
          >
            Read the full rulebook
          </Link>
        </div>
      </div>

      <style jsx>{`
        .rv4-th {
          padding: 16px 14px;
          vertical-align: middle;
          border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        }
        .rv4-th--rule {
          text-align: left;
          width: 30%;
        }
        .rv4-th--size {
          text-align: center;
        }
        .rv4-td {
          padding: 15px 14px;
          vertical-align: middle;
          border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        }
        .rv4-row:last-child .rv4-td {
          border-bottom: 0;
        }
        .rv4-td--label {
          text-align: left;
          font-size: 13.5px;
          font-weight: 500;
          color: rgba(244, 244, 246, 0.85);
        }
        .rv4-td--val {
          text-align: center;
        }
        .rv4-td--span {
          text-align: center;
        }
        .rv4-emph {
          font-family: var(--hv3-mono);
          font-size: 14px;
          font-weight: 700;
          letter-spacing: -0.01em;
          color: #ff6b85;
          text-shadow: 0 0 16px rgba(220, 20, 60, 0.4);
        }
        .rv4-row:nth-child(even) .rv4-td--val {
          background: rgba(255, 255, 255, 0.015);
        }
      `}</style>
    </section>
  )
}
