'use client'

import { BRAND } from '@/config/brand'

import '../home-v3/home-v3.css'
import './home-v4-page.css'

import { type ReactNode } from 'react'
import Link from 'next/link'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

import ScrollProgressV3 from '../home-v3/ScrollProgressV3'
import HomeNavV3 from '../home-v3/HomeNavV3'
import InstrumentsV3 from '../home-v3/InstrumentsV3'
import ProcessV3 from '../home-v3/ProcessV3'
import FinalCtaV3 from '../home-v3/FinalCtaV3'
import FooterV3 from '../home-v3/FooterV3'
import { useReveal } from '../home-v3/useReveal'

import HeroV4 from '../hero-v4/HeroV4'
import { GlobeTraders } from '../ui/globe-traders'
import CertificatesScroller from './CertificatesScroller'
import RealReviews from './RealReviews'
import { STATIC_CERTIFICATES } from '@/data/certificates'
import LifetimePayoutsBanner from './LifetimePayoutsBanner'
import PowerUpsV4 from './PowerUpsV4'
import PlatformsV4 from './PlatformsV4'

import PricingV4 from './PricingV4'

import GiveawayV4 from './GiveawayV4'

const GIVEAWAY_HOMEPAGE_LIVE = false

function RevealSection({ children }: { children: ReactNode }) {
  const { ref, shown } = useReveal<HTMLDivElement>()
  return (
    <div className="hv4-cv">
      <div ref={ref} className={`hv4-reveal rv-armed ${shown ? 'rv-shown' : ''}`}>
        {children}
      </div>
    </div>
  )
}

export default function HomeV4({ lifetimePayoutsUsd }: { lifetimePayoutsUsd?: number }) {
  return (
    <div className="hv4-skin hv4-page">
      {
 }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      { }
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
        { }
        <ScrollProgressV3 />

        { }
        <HomeNavV3 />

        <main>
          {

 }
          <HeroV4
            eyebrow={SALES_DISABLED ? 'SIMULATED FUTURES  /  DEMO' : 'SIMULATED FUTURES'}
            word1="Trade with"
            word2="a plan."
            subcopy="Compare drawdown rules, explore account sizes and track your progress in one dashboard."
            primaryCta={SALES_DISABLED
              ? { label: 'Explore the demo', href: '/v4-dashboard' }
              : { label: 'Start evaluation', href: '/checkout-v4' }}
            secondaryCta={{ label: 'Compare plans', href: '#pricing' }}
          />

          {

 }
          {!!lifetimePayoutsUsd && lifetimePayoutsUsd > 0 && (
            <RevealSection>
              <LifetimePayoutsBanner value={lifetimePayoutsUsd} />
            </RevealSection>
          )}

          {
 }

          {

 }
          {GIVEAWAY_HOMEPAGE_LIVE && (
            <RevealSection>
              <GiveawayV4 />
            </RevealSection>
          )}

          {

 }
          {STATIC_CERTIFICATES.length > 0 && <RevealSection>
            <section
              className="hv4-section"
              id="funded-certificates"
              aria-label="Funded trader certificates"
            >
              <div className="hv4-section-head">
                <h2 className="hv4-section-title">
                  Real traders. Real{' '}
                  <span className="hv3-gradient-text">certificates.</span>
                </h2>
                <p className="hv4-section-sub">
                  Verified, issued certificates from funded {BRAND.name} traders.
                  Every funded payout is issued a real {BRAND.name} certificate.
                  Names are masked for privacy.
                </p>
              </div>
              <CertificatesScroller />
            </section>
          </RevealSection>}

          {

 }
          <RevealSection>
            <PricingV4 />
          </RevealSection>

          {

 }
          <RevealSection>
            <section className="hv4-section" id="power-ups" aria-label="Power-ups">
              <div className="hv4-section-head">
                <h2 className="hv4-section-title">
                  Customize your{' '}
                  <span className="hv3-gradient-text">edge.</span>
                </h2>
                <p className="hv4-section-sub">
                  Optional add-ons that bend a single rule to how you actually
                  trade. Collect them, activate per account, anytime.
                </p>
                <Link href="/powerup-rules" className="hv4-pups-rules-btn">
                  View Power-up Rules
                </Link>
              </div>
              <PowerUpsV4 />
            </section>
          </RevealSection>

          { }
          <RevealSection>
            <InstrumentsV3 />
          </RevealSection>

          {
 }
          <RevealSection>
            <PlatformsV4 />
          </RevealSection>

          { }
          <RevealSection>
            <ProcessV3 />
          </RevealSection>

          { }
          <RevealSection>
            <section
              className="hv4-section"
              id="traders-worldwide"
              aria-label="Market hours"
            >
              <div className="hv4-section-head">
                <span className="hv4-eyebrow-pill">Market hours</span>
                <h2 className="hv4-section-title">
                  Market sessions around the{' '}
                  <span className="hv3-gradient-text">world.</span>
                </h2>
                <p className="hv4-section-sub">
                  Explore market centers across time zones. Drag the globe to spin it.
                </p>
              </div>
              <GlobeTraders />
            </section>
          </RevealSection>

          {
 }
          {BRAND.publishReviews && <RevealSection>
            <section className="hv4-section" id="reviews" aria-label="Trader reviews">
              <div className="hv4-section-head">
                <span className="hv4-eyebrow-pill">Reviews</span>
                <h2 className="hv4-section-title">
                  What funded traders{' '}
                  <span className="hv3-gradient-text">say.</span>
                </h2>
                <p className="hv4-section-sub">
                  Selected messages from the community.
                </p>
              </div>
              {
 }
              <RealReviews />
            </section>
          </RevealSection>}

          {

 }
          <RevealSection>
            <section className="hv4-section" id="faq" aria-label="Frequently asked questions">
              <div className="hv4-faq-cta">
                <span className="hv4-eyebrow-pill">FAQ</span>
                <h2 className="hv4-section-title">
                  Have a{' '}
                  <span className="hv3-gradient-text">question?</span>
                </h2>
                <p className="hv4-section-sub">
                  Rules, payouts, platforms, and eligibility, answered in full.
                </p>
                <Link href="/faq" className="hv4-faq-cta-btn">
                  Read the full FAQ
                </Link>
              </div>
            </section>
          </RevealSection>

          { }
          <RevealSection>
            <FinalCtaV3 />
          </RevealSection>
        </main>

        { }
        <FooterV3 />
      </div>
    </div>
  )
}
