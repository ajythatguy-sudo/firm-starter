'use client'

import { BRAND } from '@/config/brand'

const FEATURES = [
  'Advanced charting',
  'Multi-asset scanning',
  'Technical + fundamental',
  'Stocks · Options · Futures',
  'Research & education',
]

export default function WealthChartsV2() {
  return (
    <section
      id="wealthcharts"
      className="relative overflow-hidden py-20 sm:py-24 px-5 sm:px-6 border-y border-[#f59e0b]/20"
      style={{
        background:
          'linear-gradient(135deg, rgba(245, 158, 11, 0.07), rgba(245, 158, 11, 0.02))',
      }}
    >
      <div className="relative z-10 max-w-[1100px] mx-auto text-center">
        { }
        <div
          className="inline-flex items-center gap-2 mb-6 px-[18px] py-1.5 rounded-full text-[12px] font-extrabold uppercase tracking-[0.14em] text-white"
          style={{ background: 'var(--accent-amber)', boxShadow: '0 6px 18px rgba(245, 158, 11, 0.35)' }}
        >
          <span className="w-[7px] h-[7px] rounded-full bg-white animate-pulse" />
          Coming Soon
        </div>

        { }
        { }
        <img
          src="/platforms/wealthcharts.png"
          alt="WealthCharts"
          className="h-14 sm:h-20 lg:h-24 w-auto max-w-full mx-auto mb-4"
        />

        <p className="text-[20px] sm:text-[24px] font-bold tracking-tight text-black mb-3">
          Advanced charting &amp; market analysis
        </p>
        <p className="text-[17px] text-black/55 max-w-[640px] mx-auto mb-9 leading-relaxed">
          A professional charting, scanning, and market-research platform — technical and
          fundamental analysis across stocks, options, and futures.
        </p>

        { }
        <div className="flex flex-wrap justify-center gap-2.5 mb-11">
          {FEATURES.map((f) => (
            <span
              key={f}
              className="inline-flex items-center gap-2 px-[18px] py-2.5 rounded-full text-[14px] font-semibold text-black bg-white border border-[#f59e0b]/30 shadow-sm"
            >
              <span className="text-[13px]" style={{ color: 'var(--accent-amber)' }}>⚡</span>
              {f}
            </span>
          ))}
        </div>

        { }
        <div className="flat-card flat-card-amber max-w-[540px] mx-auto p-8 text-center">
          <h3 className="text-[22px] font-extrabold tracking-tight mb-2">Coming soon to {BRAND.name}</h3>
          <p className="text-[15px] text-black/55 mb-6">
            Pro charting and analysis on WealthCharts — supported on {BRAND.name} soon.
          </p>
          <a
            href="https://www.wealthcharts.com"
            target="_blank"
            rel="noopener noreferrer"
            className="btn-pill btn-pill-amber w-full text-[16px] py-4 no-underline"
          >
            Visit WealthCharts →
          </a>
          <p className="mt-4 text-[13px] text-black/55">Opens wealthcharts.com in a new tab.</p>
        </div>
      </div>
    </section>
  )
}
