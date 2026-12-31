'use client'

import { BRAND } from '@/config/brand'

import Link from 'next/link'

interface PixelHeroLogo {
  src: string
  alt: string
  comingSoon?: boolean
}

interface PixelHeroProps {
  eyebrow?: string
  word1?: string
  word2?: string
  subcopy?: string
  primaryCta?: { label: string; href: string }
  secondaryCta?: { label: string; href: string }

  logos?: PixelHeroLogo[]
}

const DEFAULT_LOGOS: PixelHeroLogo[] = [
  { src: '/partners/cme.svg', alt: 'CME Group' },
  { src: '/partners/volumetrica.png', alt: 'Volumetrica' },
  { src: '/partners/dxfeed.png', alt: 'dxFeed' },
  { src: '/partners/mercury.svg', alt: 'Mercury' },
  { src: '/partners/idenfy.svg', alt: 'iDenfy' },
  { src: '/partners/tradesea.webp', alt: 'TradeSea', comingSoon: true },
  { src: '/platforms/quantower.webp', alt: 'Quantower' },
  { src: '/platforms/atas.png', alt: 'ATAS' },
]

export function PixelHero({
  eyebrow = 'Futures funding, done right',
  word1 = 'Get Funded',
  word2 = 'Get Paid.',
  subcopy = 'Pass one evaluation. Trade real capital. Keep up to 90 percent of your profits, paid out fast. No games, no moving goalposts.',
  primaryCta = { label: 'Start Evaluation', href: '/accounts' },
  secondaryCta = { label: 'See Payouts', href: '#payouts' },
  logos = DEFAULT_LOGOS,
}: PixelHeroProps) {

  const marqueeLogos = [...logos, ...logos]

  return (
    <section className="hv3-pixhero" aria-label={`${BRAND.name} hero`}>
      { }
      <div className="hv3-pixhero-glow" aria-hidden="true" />
      <div className="hv3-pixhero-vignette" aria-hidden="true" />

      <div className="hv3-pixhero-inner">
        <span className="hv3-eyebrow hv3-pixhero-eyebrow">{eyebrow}</span>

        <h1 className="hv3-pixhero-title">
          <span className="hv3-shimmer-text">{word1}</span>
          <span className="hv3-shimmer-text">{word2}</span>
        </h1>

        <p className="hv3-pixhero-sub">{subcopy}</p>

        <div className="hv3-pixhero-cta">
          <Link href={primaryCta.href} className="hv3-btn hv3-btn-primary">
            {primaryCta.label}
          </Link>
          <Link href={secondaryCta.href} className="hv3-btn hv3-btn-ghost">
            {secondaryCta.label}
          </Link>
        </div>

        { }
        <div className="hv3-pixhero-trust">
          <span className="hv3-pixhero-trust-label">Powered by industry infrastructure</span>
          <div className="hv3-marquee" aria-hidden="false">
            <div className="hv3-marquee-track">
              {marqueeLogos.map((logo, i) => (
                <span
                  key={`${logo.src}-${i}`}
                  className="hv3-marquee-logo-wrap"
                  aria-hidden={i >= logos.length}
                >
                  { }
                  <img
                    src={logo.src}
                    alt={
                      i < logos.length
                        ? `${logo.alt}${logo.comingSoon ? ' — Coming Soon' : ''}`
                        : ''
                    }
                    className="hv3-marquee-logo"
                    loading="lazy"
                    draggable={false}
                  />
                  {logo.comingSoon && (
                    <span className="hv3-marquee-coming-soon">Coming Soon</span>
                  )}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

export default PixelHero
