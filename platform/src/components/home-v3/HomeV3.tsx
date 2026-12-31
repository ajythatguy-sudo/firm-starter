'use client'

import './home-v3.css'
import ScrollProgressV3 from './ScrollProgressV3'
import HomeNavV3 from './HomeNavV3'
import HeroV3 from './HeroV3'
import ProofV3 from './ProofV3'
import PricingV3 from './PricingV3'
import RulesV3 from './RulesV3'
import InstrumentsV3 from './InstrumentsV3'
import PlatformsV3 from './PlatformsV3'
import ProcessV3 from './ProcessV3'
import InterviewsV3 from './InterviewsV3'
import LegitimacyV3 from './LegitimacyV3'
import FaqV3 from './FaqV3'
import FinalCtaV3 from './FinalCtaV3'
import FooterV3 from './FooterV3'

export default function HomeV3() {
  return (
    <div className="hv3-root">
      {
 }
      <div className="hv3-bgfield" aria-hidden>
        <div className="hv3-glow" />
        <div className="hv3-grid" />
        <div className="hv3-vignette" />
      </div>

      {
 }
      <div className="hv3-grain" aria-hidden />

      <div className="hv3-content">
        {

 }
        <ScrollProgressV3 />

        <HomeNavV3 />

        {

 }
        <main>
          <HeroV3 />
          <div className="hv3-cv">
            <ProofV3 />
          </div>
          <div className="hv3-cv">
            <PricingV3 />
          </div>
          <div className="hv3-cv">
            <RulesV3 />
          </div>
          <div className="hv3-cv">
            <InstrumentsV3 />
          </div>
          <div className="hv3-cv">
            <PlatformsV3 />
          </div>
          <div className="hv3-cv">
            <ProcessV3 />
          </div>
          <div className="hv3-cv">
            <InterviewsV3 />
          </div>
          <div className="hv3-cv">
            <LegitimacyV3 />
          </div>
          <div className="hv3-cv">
            <FaqV3 />
          </div>
          <div className="hv3-cv">
            <FinalCtaV3 />
          </div>
        </main>

        <FooterV3 />
      </div>
    </div>
  )
}
