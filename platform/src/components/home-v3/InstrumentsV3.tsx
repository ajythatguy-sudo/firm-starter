'use client'

import {
  INSTRUMENT_CATEGORIES,
  INSTRUMENTS_SUBHEADING,
  INSTRUMENTS_FOOTNOTE,
  type InstrumentCategory,
} from '@/app/home-data'
import { useReveal } from './useReveal'

function trackSpotlight(e: React.MouseEvent<HTMLElement>) {
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`)
  el.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`)
}

const SPAN: Record<string, string> = {
  'Equity Index': 'lg:col-span-4',
  Energy: 'lg:col-span-2',
  Metals: 'lg:col-span-3',
  'Interest Rates': 'lg:col-span-3',
}

function CategoryCard({
  cat,
  i,
  span,
}: {
  cat: InstrumentCategory
  i: number
  span: string
}) {
  const count = cat.items.length
  return (
    <article
      onMouseMove={trackSpotlight}
      className={`rv-item hv3-card min-w-0 p-5 sm:p-6 ${span}`}
      style={
        {
          ['--rv-i' as string]: i,
          ['--cat-accent' as string]: cat.accent,
        } as React.CSSProperties
      }
    >
      { }
      <div className="flex items-center justify-between gap-3 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            aria-hidden
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{
              background: cat.accent,
              boxShadow: `0 0 12px ${cat.accent}99`,
            }}
          />
          <h3 className="truncate text-[16px] sm:text-[17px] font-bold tracking-tight">
            {cat.category}
          </h3>
        </div>
        <span
          className="hv3-mono shrink-0 text-[11px] uppercase tracking-[0.14em] text-white/60"
          aria-label={`${count} contracts`}
        >
          {count} <span className="text-white/40">cts</span>
        </span>
      </div>

      { }
      <ul className="mt-4 flex flex-wrap gap-2 min-w-0">
        {cat.items.map((it) => (
          <li
            key={it.symbol}
            title={it.name}
            className="hv3-instr-chip min-w-0 inline-flex items-center gap-2 max-w-full"
          >
            <span
              className="hv3-mono shrink-0 text-[12px] font-bold leading-none"
              style={{ color: cat.accent }}
            >
              {it.symbol}
            </span>
            <span className="truncate text-[12px] leading-none text-white/65">
              {it.name}
            </span>
          </li>
        ))}
      </ul>
    </article>
  )
}

export default function InstrumentsV3() {
  const { ref, shown } = useReveal<HTMLDivElement>()

  return (
    <section id="instruments" className="px-4 sm:px-6 py-20 sm:py-28">
      <div
        ref={ref}
        className={`rv-armed ${shown ? 'rv-shown' : ''} max-w-[1180px] mx-auto min-w-0`}
      >
        { }
        <div className="max-w-[640px] mx-auto text-center">
          {
 }
          <span
            className="rv-item hv3-eyebrow justify-center"
            style={{ ['--rv-i' as string]: 0 }}
          >
            CME futures · full + micro
          </span>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] leading-[1.04] sm:text-[44px]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            Instruments You Can Trade
          </h2>
          <p
            className="rv-item mt-4 text-[15px] sm:text-[17px] leading-relaxed text-white/65"
            style={{ ['--rv-i' as string]: 2 }}
          >
            {INSTRUMENTS_SUBHEADING}
          </p>
        </div>

        { }
        <div className="mt-9 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 sm:gap-4 min-w-0">
          {INSTRUMENT_CATEGORIES.map((cat, idx) => (
            <CategoryCard
              key={cat.category}
              cat={cat}

              i={idx + 3}
              span={SPAN[cat.category] ?? 'lg:col-span-2'}
            />
          ))}
        </div>

        { }
        <p
          className="rv-item hv3-mono mt-7 mx-auto max-w-[760px] text-center text-[11.5px] leading-relaxed tracking-[0.02em] text-white/40"
          style={{ ['--rv-i' as string]: INSTRUMENT_CATEGORIES.length + 3 }}
        >
          {INSTRUMENTS_FOOTNOTE}
        </p>
      </div>

      {
 }
      <style jsx>{`
        :global(.hv3-instr-chip) {
          padding: 6px 10px;
          border-radius: 9px;
          background: rgba(255, 255, 255, 0.035);
          border: 1px solid rgba(255, 255, 255, 0.07);
          transition: border-color 0.22s ease, background 0.22s ease;
        }
        :global(.hv3-instr-chip:hover) {
          background: rgba(255, 255, 255, 0.06);
          border-color: rgba(220, 20, 60, 0.35);
        }
      `}</style>
    </section>
  )
}
