'use client'

import {
  INSTRUMENT_CATEGORIES,
  INSTRUMENTS_SUBHEADING,
  INSTRUMENTS_FOOTNOTE,
} from '@/app/home-data'

export default function InstrumentsV2() {
  return (
    <section id="instruments" className="py-20 sm:py-24 px-5 sm:px-6">
      <div className="max-w-[1240px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Markets
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Instruments You Can Trade
          </h2>
          <p className="text-[17px] text-black/55 max-w-[720px] mx-auto leading-relaxed">
            {INSTRUMENTS_SUBHEADING}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
          {INSTRUMENT_CATEGORIES.map(({ category, accent, items }) => (
            <div key={category} className="flat-card p-5 sm:p-6 animate-fade-up">
              <div className="flex items-center gap-3 mb-4 pb-3 border-b border-black/10">
                <span
                  className="inline-block w-2 h-6 rounded-sm flex-shrink-0"
                  style={{ backgroundColor: accent }}
                />
                <h3 className="text-[18px] sm:text-[20px] font-black tracking-tight" style={{ color: '#0a0a0c' }}>
                  {category}
                </h3>
                <span className="ml-auto text-xs font-semibold text-black/40 tabular-nums">
                  {items.length}
                </span>
              </div>
              <ul className="space-y-2 list-none m-0 p-0">
                {items.map(({ symbol, name }) => (
                  <li key={symbol} className="flex items-center gap-3 text-[14px]">
                    <code className="inline-flex items-center justify-center min-w-[44px] px-2 py-0.5 rounded-md bg-black/[0.06] font-bold text-black/80 text-[13px]">
                      {symbol}
                    </code>
                    <span className="text-black/65">{name}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <p className="text-center text-[14px] text-black/55 mt-10 max-w-[760px] mx-auto">
          {INSTRUMENTS_FOOTNOTE}
        </p>
      </div>
    </section>
  )
}
