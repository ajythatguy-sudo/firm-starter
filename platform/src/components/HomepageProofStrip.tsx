'use client'

export default function HomepageProofStrip() {
  return (
    <section aria-label="Powered by" className="px-4 sm:px-6 pb-6 sm:pb-10">
      <div className="max-w-[1100px] mx-auto">
        <PartnerMarquee />
      </div>
    </section>
  )
}

interface Partner {
  name: string
  src: string

  invert?: boolean
  comingSoon?: boolean
}

const PARTNERS: Partner[] = [
  { name: 'Volumetrica', src: '/partners/volumetrica.png' },
  { name: 'dxFeed', src: '/partners/dxfeed.png' },
  { name: 'CME Group', src: '/partners/cme.svg' },
  { name: 'DeepCharts', src: '/partners/deepcharts.png', invert: true },
  { name: 'Tradesea.ai', src: '/partners/tradesea.webp', comingSoon: true },
  { name: 'WealthCharts', src: '/partners/wealthcharts.png' },
  { name: 'iDenfy', src: '/partners/idenfy.svg' },
  { name: 'Mercury', src: '/partners/mercury.svg' },
]

function PartnerMarquee() {
  return (
    <div className="mt-5 sm:mt-6 rounded-lg border border-black/10 bg-white/70 px-4 py-4 sm:px-5 sm:py-5">
      <div className="text-center text-black/40 mb-3 text-[11px] sm:text-[12px] uppercase tracking-[0.16em] font-semibold">
        Powered by
      </div>
      <div
        className="relative overflow-hidden"
        style={{
          WebkitMaskImage:
            'linear-gradient(to right, transparent, black 8%, black 92%, transparent)',
          maskImage:
            'linear-gradient(to right, transparent, black 8%, black 92%, transparent)',
        }}
      >
        <div className="flex w-max items-center gap-x-10 sm:gap-x-14 animate-marquee">
          {[...PARTNERS, ...PARTNERS].map((p, i) => (
            <span
              key={`${p.name}-${i}`}
              aria-hidden={i >= PARTNERS.length}
              className="inline-flex min-h-10 shrink-0 flex-col items-center justify-center gap-1"
            >
              { }
              <img
                src={p.src}
                alt={i < PARTNERS.length
                  ? `${p.name}${p.comingSoon ? ' — Coming Soon' : ''}`
                  : ''}
                draggable={false}
                loading="lazy"
                decoding="async"
                className={`h-6 sm:h-7 w-auto object-contain shrink-0 select-none opacity-60 grayscale transition duration-300 hover:opacity-100 hover:grayscale-0${
                  p.invert ? ' invert' : ''
                }`}
              />
              {p.comingSoon && (
                <span className="text-[8px] font-extrabold uppercase tracking-[0.14em] leading-none text-amber-700">
                  Coming Soon
                </span>
              )}
            </span>
          ))}
        </div>
      </div>
      <style jsx>{`
        @keyframes marquee {
          0% {
            transform: translateX(0);
          }
          100% {
            transform: translateX(-50%);
          }
        }
        :global(.animate-marquee) {
          animation: marquee 35s linear infinite;
        }
        :global(.animate-marquee:hover) {
          animation-play-state: paused;
        }
        @media (prefers-reduced-motion: reduce) {
          :global(.animate-marquee) {
            animation: none;
          }
        }
      `}</style>
    </div>
  )
}
