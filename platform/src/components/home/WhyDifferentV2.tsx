'use client'

import { BRAND } from '@/config/brand'
import { ACTIVE_PROMO, promoDiscountedPrice } from '@/lib/promo'
import {
  WHY_DIFFERENT_MATRIX,
  WHY_DIFFERENT_PRICE_ROW,
  WHY_DIFFERENT_SUBHEADING,
  LOWEST_FULL_PRICE_USD,
  type MatrixCell,
} from '@/app/home-data'

const FIRMS = [BRAND.name, 'Topstep', 'Apex', 'FundedNext'] as const

function Cell({ value, highlight }: { value: MatrixCell; highlight?: boolean }) {
  if (typeof value === 'boolean') {
    return value ? (
      <span
        className="inline-flex items-center justify-center w-6 h-6 rounded-full text-[13px] font-black"
        style={{
          background: highlight ? '#16a34a' : 'rgba(22,163,74,0.10)',
          color: highlight ? '#fff' : '#16a34a',
        }}
        aria-label="Yes"
      >
        ✓
      </span>
    ) : (
      <span
        className="inline-flex items-center justify-center w-6 h-6 rounded-full text-[13px] font-black bg-black/5 text-black/40"
        aria-label="No"
      >
        ✗
      </span>
    )
  }
  return (
    <span className={highlight ? 'font-bold text-black' : 'text-black/65'}>{value}</span>
  )
}

export default function WhyDifferentV2() {
  const promoLive = ACTIVE_PROMO.live
  const startPrice = promoLive
    ? promoDiscountedPrice(LOWEST_FULL_PRICE_USD)
    : LOWEST_FULL_PRICE_USD

  return (
    <section id="compare" className="py-20 sm:py-24 px-5 sm:px-6">
      <div className="max-w-[1100px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Why {BRAND.name}
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Built differently than the rest
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">{WHY_DIFFERENT_SUBHEADING}</p>
        </div>

        <div className="flat-card overflow-hidden animate-fade-up">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[14px] sm:text-[15px] min-w-[640px]">
              <thead>
                <tr className="border-b border-black/10">
                  <th className="py-4 px-4 sm:px-6 font-bold text-black/70"> </th>
                  {FIRMS.map((firm) => {
                    const us = firm === BRAND.name
                    return (
                      <th
                        key={firm}
                        className={`py-4 px-4 sm:px-6 text-center font-extrabold ${
                          us ? 'text-[#DC143C]' : 'text-black/70'
                        }`}
                        style={us ? { background: 'rgba(220,20,60,0.05)' } : undefined}
                      >
                        {firm}
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {WHY_DIFFERENT_MATRIX.map((row) => (
                  <tr key={row.label} className="border-b border-black/[0.06]">
                    <td className="py-4 px-4 sm:px-6 font-semibold text-black/70">{row.label}</td>
                    <td className="py-4 px-4 sm:px-6 text-center" style={{ background: 'rgba(220,20,60,0.05)' }}>
                      <Cell value={row.pilot} highlight />
                    </td>
                    <td className="py-4 px-4 sm:px-6 text-center">
                      <Cell value={row.topstep} />
                    </td>
                    <td className="py-4 px-4 sm:px-6 text-center">
                      <Cell value={row.apex} />
                    </td>
                    <td className="py-4 px-4 sm:px-6 text-center">
                      <Cell value={row.fundednext} />
                    </td>
                  </tr>
                ))}
                { }
                <tr>
                  <td className="py-4 px-4 sm:px-6 font-semibold text-black/70">{WHY_DIFFERENT_PRICE_ROW.label}</td>
                  <td className="py-4 px-4 sm:px-6 text-center" style={{ background: 'rgba(220,20,60,0.05)' }}>
                    <strong className="font-extrabold text-[#DC143C]">${startPrice.toFixed(2)}</strong>
                  </td>
                  <td className="py-4 px-4 sm:px-6 text-center text-black/65">{WHY_DIFFERENT_PRICE_ROW.topstep}</td>
                  <td className="py-4 px-4 sm:px-6 text-center text-black/65">{WHY_DIFFERENT_PRICE_ROW.apex}</td>
                  <td className="py-4 px-4 sm:px-6 text-center text-black/65">{WHY_DIFFERENT_PRICE_ROW.fundednext}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex justify-center mt-10">
          <a
            href="#pricing"
            className="btn-pill text-[16px] px-8 py-3.5 no-underline"
          >
            Start From ${startPrice.toFixed(2)}
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </a>
        </div>
      </div>
    </section>
  )
}
