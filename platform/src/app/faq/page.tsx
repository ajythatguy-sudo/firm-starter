import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'

import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FaqV3 from '@/components/home-v3/FaqV3'
import FooterV3 from '@/components/home-v3/FooterV3'

import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'

import './faq-page.css'

export const metadata: Metadata = {
  title: `Frequently Asked Questions | ${BRAND.name}`,
  description:
    `Answers to common questions about ${BRAND.name} funding, payouts, rules, platforms, and account Powerups.`,
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function FaqPage() {
  return (
    <div className="hv4-skin hv4-page hv4-faq-page">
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
        <HomeNavV3 />

        <main>
          {
 }
          <header className="hv4-section-head hv4-faq-head">
            <span className="hv4-eyebrow-pill">Frequently asked questions</span>
            <h1 className="hv4-section-title">
              Everything you need to{' '}
              <span className="hv3-gradient-text">know.</span>
            </h1>
            <p className="hv4-section-sub">
              Funding, payouts, rules, platforms, and account Powerups. If your
              question is not here, our team is one message away.
            </p>
          </header>

          {

 }
          <div className="hv4-faq-body">
            <FaqV3 />
          </div>

          {
 }
          <section className="hv4-faq-cta" aria-label="Still have a question">
            <div className="hv4-faq-cta-inner">
              <h2 className="hv4-faq-cta-title">Still have a question?</h2>
              <p className="hv4-faq-cta-sub">
                Reach the {BRAND.name} team in the community. We answer fast.
              </p>
              <a
                href={BRAND.community}
                target="_blank"
                rel="noopener noreferrer"
                className="hv3-btn hv3-btn-primary"
              >
                Ask in the community
              </a>
            </div>
          </section>
        </main>

        { }
        <FooterV3 />
      </div>
    </div>
  )
}
