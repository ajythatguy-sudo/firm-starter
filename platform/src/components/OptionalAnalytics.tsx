'use client'

import Script from 'next/script'
import { useEffect, useState } from 'react'
import { Analytics } from '@vercel/analytics/next'
import { BRAND } from '@/config/brand'
import CookieConsent from './CookieConsent'
import MetaPixelPageView from './MetaPixel'
import MetaClickIdCapture from './MetaClickIdCapture'

const meta = /^\d+$/.test(BRAND.metaPixel) ? BRAND.metaPixel : ''
const ads = /^AW-\d+$/.test(BRAND.googleAds) ? BRAND.googleAds : ''
const x = /^[A-Za-z0-9]+$/.test(BRAND.xPixel) ? BRAND.xPixel : ''

export default function OptionalAnalytics() {
  const [choice, setChoice] = useState({ ad: false, analytics: false })
  useEffect(() => {
    function refresh() {
      const consent = (window as any).__pilotConsent
      const allow = !(navigator as any).globalPrivacyControl
      setChoice({ ad: allow && consent?.ad === 'granted', analytics: allow && consent?.analytics === 'granted' })
    }
    refresh()
    window.addEventListener('consent-changed', refresh)
    return () => window.removeEventListener('consent-changed', refresh)
  }, [])

  if (!meta && !ads && !x && !BRAND.analytics) return null
  return (
    <>
      <CookieConsent />
      {choice.analytics && BRAND.analytics && <Analytics />}
      {choice.ad && meta && <>
        <Script id="meta-pixel" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};n.queue=[];n.loaded=true;n.version='2.0';t=b.createElement(e);t.async=true;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${meta}');fbq('track','PageView');`}
        </Script>
        <MetaPixelPageView />
        <MetaClickIdCapture />
      </>}
      {choice.ad && x && <Script id="x-pixel" strategy="afterInteractive">
        {`!function(e,t,n,s,u,a){e.twq||(s=e.twq=function(){s.exe?s.exe.apply(s,arguments):s.queue.push(arguments)},s.queue=[],u=t.createElement(n),u.async=true,u.src='https://static.ads-twitter.com/uwt.js',a=t.getElementsByTagName(n)[0],a.parentNode.insertBefore(u,a))}(window,document,'script');twq('config','${x}');`}
      </Script>}
      {choice.ad && ads && <>
        <Script src={`https://www.googletagmanager.com/gtag/js?id=${ads}`} strategy="afterInteractive" />
        <Script id="google-ads" strategy="afterInteractive">
          {`window.dataLayer=window.dataLayer||[];window.gtag=window.gtag||function(){window.dataLayer.push(arguments)};gtag('js',new Date());gtag('config','${ads}');`}
        </Script>
      </>}
    </>
  )
}
