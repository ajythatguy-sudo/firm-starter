'use client'

import {
  EVAL_RULES_COLUMNS,
  EVAL_RULES_STATIC_ROWS,
  EVAL_RULES_FOOTNOTE,
  EVAL_RULES_NOTE,
} from '@/app/home-data'

export default function RulesV2() {
  const cols = EVAL_RULES_COLUMNS

  return (
    <section id="rules-table" className="py-20 sm:py-24 px-5 sm:px-6">
      <div className="max-w-[1000px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Requirements
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Trading Rules
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">
            Simple, transparent rules. No hidden catches.
          </p>
        </div>

        <div className="flat-card p-5 sm:p-8 lg:p-10 animate-fade-up">
          <h3 className="text-[20px] sm:text-[24px] font-extrabold mb-6 sm:mb-8" style={{ color: '#0a0a0c' }}>
            Evaluation Phase
          </h3>
          <div className="overflow-x-auto -mx-1 px-1">
            <table className="w-full text-left text-sm sm:text-base min-w-[480px]">
              <thead>
                <tr className="border-b-2 border-black/10">
                  <th className="pb-3 sm:pb-4 pr-3 sm:pr-8 font-extrabold text-black/80">Rule</th>
                  {cols.map((c) => (
                    <th key={c.size} className="pb-3 sm:pb-4 pr-3 sm:pr-8 font-extrabold text-black/80">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-black/[0.08]">
                  <td className="py-3 sm:py-5 pr-3 sm:pr-8 font-semibold text-black/70">Profit Target</td>
                  {cols.map((c) => (
                    <td key={c.size} className="py-3 sm:py-5 pr-3 sm:pr-8 font-bold text-black">
                      ${c.profitTarget.toLocaleString('en-US')}
                    </td>
                  ))}
                </tr>
                <tr className="border-b border-black/[0.08]">
                  <td className="py-3 sm:py-5 pr-3 sm:pr-8 font-semibold text-black/70">Trailing Drawdown</td>
                  {cols.map((c) => (
                    <td key={c.size} className="py-3 sm:py-5 pr-3 sm:pr-8 font-bold text-black">
                      ${c.trailingDrawdown.toLocaleString('en-US')}
                    </td>
                  ))}
                </tr>
                {EVAL_RULES_STATIC_ROWS.map((row) => (
                  <tr key={row.rule} className="border-b border-black/[0.08]">
                    <td className="py-3 sm:py-5 pr-3 sm:pr-8 font-semibold text-black/70">{row.rule}</td>
                    {cols.map((c) => (
                      <td key={c.size} className="py-3 sm:py-5 pr-3 sm:pr-8 font-bold text-black">
                        {row.value}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-xs sm:text-sm italic text-black/60">{EVAL_RULES_FOOTNOTE}</p>
        </div>

        <p className="text-center text-[14px] text-black/55 mt-8">{EVAL_RULES_NOTE}</p>
      </div>
    </section>
  )
}
