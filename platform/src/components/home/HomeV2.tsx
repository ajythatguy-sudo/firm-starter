'use client'

import { useState, useEffect } from 'react'
import HomeNavV2 from './HomeNavV2'
import HeroV2 from './HeroV2'
import PartnerLogosV2 from './PartnerLogosV2'
import WealthChartsV2 from './WealthChartsV2'
import PricingV2 from './PricingV2'
import TestimonialsV2 from './TestimonialsV2'
import InterviewsV2 from './InterviewsV2'
import WhyDifferentV2 from './WhyDifferentV2'
import ProcessV2 from './ProcessV2'
import RulesV2 from './RulesV2'
import PlatformsV2 from './PlatformsV2'
import InstrumentsV2 from './InstrumentsV2'
import LegitimacyV2 from './LegitimacyV2'
import InstantPayoutsV2 from './InstantPayoutsV2'
import FaqV2 from './FaqV2'
import CommunityV2 from './CommunityV2'
import FinalCtaV2 from './FinalCtaV2'
import HomeFooterV2 from './HomeFooterV2'
import type { BillingStyle } from '@/app/home-data'

export default function HomeV2() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [isLoggedIn, setIsLoggedIn] = useState(false)
  const [provider, setProvider] = useState<'volumetrica' | 'tradesea'>('volumetrica')
  const [billingStyle, setBillingStyle] = useState<BillingStyle>('standard')
  const [refCode, setRefCode] = useState('')

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const ref = params.get('ref')
    if (ref) {
      setRefCode(ref)
      try {
        sessionStorage.setItem('ref_code', ref)
      } catch {}
    }

    const utmSource = params.get('utm_source')
    if (utmSource) {
      try {
        sessionStorage.setItem('utm_source', utmSource)
        sessionStorage.setItem('utm_medium', params.get('utm_medium') || '')
        sessionStorage.setItem('utm_campaign', params.get('utm_campaign') || '')
        sessionStorage.setItem('utm_content', params.get('utm_content') || '')
        sessionStorage.setItem('utm_term', params.get('utm_term') || '')
      } catch {}
    }

    const checkAuth = async () => {
      try {
        const res = await fetch('/api/auth/me')
        if (res.ok) setIsLoggedIn(true)
      } catch {
        setIsLoggedIn(false)
      }
    }
    checkAuth()
  }, [])

  return (
    <>
      { }
      <HomeNavV2
        isLoggedIn={isLoggedIn}
        mobileMenuOpen={mobileMenuOpen}
        setMobileMenuOpen={setMobileMenuOpen}
      />

      <main className="bg-white">
        <HeroV2 />
        <PartnerLogosV2 />
        <WealthChartsV2 />
        <PricingV2
          provider={provider}
          setProvider={setProvider}
          billingStyle={billingStyle}
          setBillingStyle={setBillingStyle}
          refCode={refCode}
        />

        { }
        <TestimonialsV2 />     { }
        <InterviewsV2 />       { }
        <WhyDifferentV2 />     { }
        <ProcessV2 />          { }
        <RulesV2 />            { }
        <PlatformsV2 />        { }
        <InstrumentsV2 />      { }
        <LegitimacyV2 />       { }
        <InstantPayoutsV2 />   { }
        <FaqV2 />              { }
        <CommunityV2 />        { }
        <FinalCtaV2 />         { }
      </main>

      <HomeFooterV2 />
    </>
  )
}
