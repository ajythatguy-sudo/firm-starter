'use client'

import { BRAND } from '@/config/brand'
import PayoutProofsSection from '@/components/PayoutProofsSection'

export default function TestimonialsV2() {
  return (
    <section id="reviews" className="py-20 sm:py-24 px-5 sm:px-6">
      <div className="max-w-[1240px] mx-auto">
        <div className="text-center mb-2">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Real Traders
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            What funded traders are saying
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">
            Verified payout screenshots, posted by real {BRAND.name} traders in our Discord.
          </p>
        </div>

        { }
        <PayoutProofsSection />
      </div>
    </section>
  )
}
