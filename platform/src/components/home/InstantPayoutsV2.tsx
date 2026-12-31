'use client'

import { BRAND } from '@/config/brand'
import Link from 'next/link'

export default function InstantPayoutsV2() {
  return (
    <section className="py-20 sm:py-24 px-5 sm:px-6">
      <div className="max-w-[860px] mx-auto">
        <div className="flat-card p-10 sm:p-14 text-center animate-fade-up">
          <div
            className="inline-flex items-center justify-center w-16 h-16 rounded-2xl text-white text-3xl mb-6 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] shadow-[0_8px_24px_rgba(220,20,60,0.3)]"
            aria-hidden
          >
            ⚡
          </div>
          <h2 className="text-[32px] sm:text-[44px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Instant Payouts
          </h2>
          <p className="text-[17px] text-black/60 max-w-[640px] mx-auto mb-8 leading-relaxed">
            Other prop firms make you wait days for your money. {BRAND.name} pays out the moment your
            request clears compliance — minutes, not days. ACH, domestic wire, or Wise,
            in your bank without the wait.
          </p>
          <Link href="/accounts" className="btn-pill text-[16px] px-8 py-3.5 no-underline">
            Start Trading
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </Link>
        </div>
      </div>
    </section>
  )
}
