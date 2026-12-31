'use client'

import { useState } from 'react'
import { FAQS } from '@/app/home-data'

export default function FaqV2() {
  const [openFaq, setOpenFaq] = useState<number | null>(0)

  return (
    <section id="faq" className="py-20 sm:py-24 px-5 sm:px-6 bg-[#f4f4f7]">
      <div className="max-w-[900px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Questions
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            The ones traders ask before buying
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">
            Don&apos;t see yours? Our Discord support team replies in under 5 minutes.
          </p>
        </div>

        <div className="space-y-3">
          {FAQS.map((faq, idx) => {
            const open = openFaq === idx
            return (
              <div key={idx} className="flat-card overflow-hidden">
                <button
                  onClick={() => setOpenFaq(open ? null : idx)}
                  aria-expanded={open}
                  className="w-full text-left px-5 sm:px-7 py-5 flex items-center justify-between gap-3 font-bold text-[15px] sm:text-[17px] transition-colors hover:bg-black/[0.02]"
                  style={{ color: '#0a0a0c' }}
                >
                  <span>{faq.q}</span>
                  <svg
                    className={`w-5 h-5 shrink-0 text-[#DC143C] transition-transform duration-300 ${open ? 'rotate-180' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                {open && (
                  <div className="px-5 sm:px-7 pb-5 -mt-1 text-[14px] sm:text-[15px] text-black/65 leading-relaxed">
                    {faq.a}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
