'use client'

import { PLATFORMS, PLATFORMS_SUBHEADING } from '@/app/home-data'

export default function PlatformsV2() {
  return (
    <section id="platforms" className="py-20 sm:py-24 px-5 sm:px-6 bg-[#f4f4f7]">
      <div className="max-w-[1240px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Trade On
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Platforms We Support
          </h2>
          <p className="text-[17px] text-black/55 max-w-[760px] mx-auto leading-relaxed">
            {PLATFORMS_SUBHEADING}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
          {PLATFORMS.map((p) => (
            <div key={p.name} className="flat-card p-6 sm:p-7 text-center animate-fade-up">
              <div className="h-16 sm:h-20 flex items-center justify-center mb-5">
                { }
                <img
                  src={p.logo}
                  alt={`${p.name} logo`}
                  className="max-h-full max-w-[180px] object-contain"
                  loading="lazy"
                />
              </div>
              <h3 className="text-[18px] sm:text-[20px] font-extrabold mb-2" style={{ color: '#0a0a0c' }}>
                {p.name}
              </h3>
              <div className={`inline-block px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wide mb-3 ${p.tagColor}`}>
                {p.tag}
              </div>
              <p className="text-[14px] text-black/65 leading-relaxed">{p.description}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
