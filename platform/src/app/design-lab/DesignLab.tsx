'use client'

import { BRAND } from '@/config/brand'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import { PixelHero } from '@/components/ui/pixel-perfect-hero'
import { TestimonialsColumn, type Testimonial } from '@/components/ui/testimonials-columns-1'
import { HolographicCard, type HolographicCardProps } from '@/components/ui/holographic-card'

const GlobeTraders = dynamic(
  () => import('@/components/ui/globe-traders').then((m) => m.GlobeTraders),
  { ssr: false },
)

type Theme = 'dark' | 'light'

const PLACEHOLDER_TESTIMONIALS: Testimonial[] = [
  {
    text: 'Placeholder review. The evaluation rules were clear from day one and nothing changed on me mid-challenge.',
    image: '/icon.png',
    name: 'Placeholder Trader',
    role: 'Funded account',
  },
  {
    text: 'Placeholder review. Requested a payout and it landed faster than I expected. The dashboard made it simple.',
    image: '/icon.png',
    name: 'Placeholder Trader',
    role: 'Funded account',
  },
  {
    text: 'Placeholder review. Support actually answered my questions about the drawdown rules before I bought in.',
    image: '/icon.png',
    name: 'Placeholder Trader',
    role: 'Evaluation passed',
  },
  {
    text: 'Placeholder review. No moving goalposts. I knew exactly what I had to do and what I would keep.',
    image: '/icon.png',
    name: 'Placeholder Trader',
    role: 'Funded account',
  },
  {
    text: 'Placeholder review. The platform options meant I could trade on the software I already knew.',
    image: '/icon.png',
    name: 'Placeholder Trader',
    role: 'Funded account',
  },
  {
    text: 'Placeholder review. Onboarding was quick and the rules page answered everything before I started.',
    image: '/icon.png',
    name: 'Placeholder Trader',
    role: 'Evaluation passed',
  },
]

const HOLO_REVIEWS: HolographicCardProps[] = [
  {
    quote:
      'Passed the evaluation, got funded, and the rules read exactly the same on day one as they did at the payout. No surprises.',
    name: 'Sample Trader',
    role: 'Funded trader',
    avatar: '/icon.png',
    rating: 5,
  },
  {
    quote:
      'Requested my first payout and it processed faster than I expected. The dashboard walked me through every step.',
    name: 'Sample Trader',
    role: 'Funded trader',
    avatar: '/icon.png',
    rating: 5,
  },
  {
    quote:
      `What sold me on ${BRAND.name} was clarity. The drawdown and consistency rules were spelled out before I ever paid.`,
    name: 'Sample Trader',
    role: 'Evaluation passed',
    avatar: '/icon.png',
    rating: 5,
  },
]

const SWATCHES: { name: string; varName: string; hex: string; chip: string }[] = [
  { name: 'Crimson (primary)', varName: '--hv3-crimson', hex: '#dc143c', chip: '#dc143c' },
  { name: 'Crimson deep', varName: '--hv3-crimson-deep', hex: '#c41e1e', chip: '#c41e1e' },
  {
    name: 'Glow red',
    varName: '--hv3-glow-red',
    hex: '0 0 24px rgba(220,20,60,.55)',
    chip: 'radial-gradient(circle at 50% 50%, rgba(220,20,60,.9), rgba(220,20,60,.15) 70%, transparent)',
  },
]

export default function DesignLab() {
  const [theme, setTheme] = useState<Theme>('dark')

  const col1 = PLACEHOLDER_TESTIMONIALS.slice(0, 2)
  const col2 = PLACEHOLDER_TESTIMONIALS.slice(2, 4)
  const col3 = PLACEHOLDER_TESTIMONIALS.slice(4, 6)

  return (
    <div className="dlab-root" data-theme={theme}>
      <button
        type="button"
        className="dlab-toggle"
        onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        aria-label="Toggle dark and white theme"
      >
        {theme === 'dark' ? 'White theme' : 'Dark theme'}
      </button>

      { }
      <PixelHero />

      { }
      <section className="dlab-section" aria-labelledby="dlab-testi-title">
        <div className="dlab-section-head">
          <span className="hv3-eyebrow">What traders say</span>
          <h2 id="dlab-testi-title" className="dlab-section-title">
            Real money. Real payouts.
          </h2>
          <p className="dlab-section-sub">
            Auto-scrolling testimonial columns styled in the {BRAND.name} glass system.
          </p>
          <span className="dlab-placeholder-note">Placeholder copy. Real reviews wire from payout proofs and Trustpilot.</span>
        </div>

        <div className="hv3-testi-grid">
          <TestimonialsColumn testimonials={col1} duration={15} />
          <TestimonialsColumn testimonials={col2} duration={19} />
          <TestimonialsColumn testimonials={col3} duration={17} />
        </div>
      </section>

      { }
      <section className="dlab-section" aria-labelledby="dlab-holo-title">
        <div className="dlab-section-head">
          <span className="hv3-eyebrow">Interactive proof</span>
          <h2 id="dlab-holo-title" className="dlab-section-title">
            Holographic review card
          </h2>
          <p className="dlab-section-sub">
            Mouse-tracking 3D tilt with a crimson holographic sheen that follows the cursor. Move your pointer across a card.
          </p>
          <span className="dlab-placeholder-note">Sample copy. Real reviews wire from payout proofs and Trustpilot.</span>
        </div>

        <div className="dlab-holo-row">
          {HOLO_REVIEWS.map((r, i) => (
            <HolographicCard key={i} {...r} />
          ))}
        </div>
      </section>

      { }
      <section className="dlab-section" aria-labelledby="dlab-globe-title">
        <h2 id="dlab-globe-title" className="dlab-visually-hidden">
          Traders worldwide
        </h2>
        <GlobeTraders />
      </section>

      { }
      <section className="dlab-section" aria-labelledby="dlab-swatch-title">
        <div className="dlab-section-head">
          <span className="hv3-eyebrow">Color tokens</span>
          <h2 id="dlab-swatch-title" className="dlab-section-title">
            Red primary. Red only.
          </h2>
          <p className="dlab-section-sub">
            The locked accent set. Crimson leads across edges, glows, and halos. No secondary accent color.
          </p>
        </div>

        <div className="dlab-swatches">
          {SWATCHES.map((s) => (
            <div className="dlab-swatch" key={s.varName}>
              <div className="dlab-swatch-chip" style={{ background: s.chip }} />
              <span className="dlab-swatch-name">{s.name}</span>
              <span className="dlab-swatch-var">{s.varName}</span>
              <span className="dlab-swatch-hex">{s.hex}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
