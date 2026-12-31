'use client'

import { PROCESS_STEPS } from '@/app/home-data'

export default function ProcessV2() {
  return (
    <section className="py-20 sm:py-24 px-5 sm:px-6 bg-[#f4f4f7]">
      <div className="max-w-[1100px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            The Process
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            From purchase to your first trade in{' '}
            <span className="gradient-text">~60 seconds</span>
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">
            No paperwork. No verification calls. No waiting.
          </p>
        </div>

        <div className="grid gap-5 sm:gap-6 md:grid-cols-3">
          {PROCESS_STEPS.map((step) => (
            <div key={step.num} className="flat-card p-7 sm:p-8 animate-fade-up">
              <div className="flex items-center justify-center w-12 h-12 rounded-xl text-white font-black text-lg mb-5 bg-gradient-to-br from-[#DC143C] to-[#B91C1C] shadow-[0_8px_24px_rgba(220,20,60,0.3)]">
                {step.num}
              </div>
              <div className="text-[12px] font-bold uppercase tracking-wide text-[#DC143C] mb-2">
                {step.time}
              </div>
              <h3 className="text-[20px] font-extrabold tracking-tight mb-2" style={{ color: '#0a0a0c' }}>
                {step.title}
              </h3>
              <p className="text-[15px] text-black/60 leading-relaxed">{step.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
