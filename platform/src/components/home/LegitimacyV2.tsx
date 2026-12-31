'use client'

import { BRAND } from '@/config/brand'
import { LEGITIMACY_CALLOUTS } from '@/app/home-data'

export default function LegitimacyV2() {
  return (
    <section className="py-20 sm:py-24 px-5 sm:px-6 bg-[#f4f4f7]">
      <div className="max-w-[1100px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Is this legit?
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            How {BRAND.name} actually pays you
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">
            The honest answer most prop firms hide. Real money out, simulated trades in.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 sm:gap-6">
          {LEGITIMACY_CALLOUTS.map((c) => (
            <div key={c.title} className="flat-card p-7 text-center animate-fade-up">
              <div className="text-[34px] mb-4" aria-hidden>{c.icon}</div>
              <h3 className="text-[17px] font-extrabold mb-2" style={{ color: '#0a0a0c' }}>
                {c.title}
              </h3>
              <p className="text-[14px] text-black/60 leading-relaxed">{c.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
