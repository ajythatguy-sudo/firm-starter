'use client'

import { isTradeseaCheckedInComingSoon } from '@/lib/tradesea-flags'

type Logo = { src: string; alt: string; comingSoon?: boolean }

const LOGOS: Logo[] = [
  { src: '/partners/cme.svg', alt: 'CME Group' },
  { src: '/partners/volumetrica.png', alt: 'Volumetrica' },
  { src: '/partners/mercury.svg', alt: 'Mercury' },
  { src: '/partners/idenfy.svg', alt: 'iDenfy' },
  { src: '/partners/deepcharts.png', alt: 'DeepCharts' },
  { src: '/partners/wealthcharts.png', alt: 'WealthCharts' },

  { src: '/partners/tradesea.png', alt: 'Tradesea', comingSoon: true },
]

export default function TrustedByStrip() {
  const logos = isTradeseaCheckedInComingSoon()
    ? LOGOS
    : LOGOS.filter((l) => l.alt !== 'Tradesea')

  return (
    <section className="hv4-trusted" aria-label="Powered by industry partners">
      <p className="hv4-trusted-label">
        <span className="hv4-trusted-tick" aria-hidden />
        Powered by industry-grade infrastructure
      </p>

      <div className="hv4-trusted-mask">
        <div className="hv4-trusted-track">
          { }
          {[0, 1].map((dup) => (
            <div className="hv4-trusted-group" key={dup} aria-hidden={dup === 1}>
              {logos.map((l) => (
                <span className="hv4-trusted-item" key={`${dup}-${l.alt}`}>
                  { }
                  <img
                    src={l.src}
                    alt={l.comingSoon ? `${l.alt} — Coming Soon` : l.alt}
                    className="hv4-trusted-logo"
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                  {l.comingSoon && (
                    <span className="hv4-trusted-coming-soon">Coming Soon</span>
                  )}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
