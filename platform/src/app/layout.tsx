import type { Metadata, Viewport } from 'next'
import Script from 'next/script'
import ThemeRouteEnforcer from '@/components/ThemeRouteEnforcer'
import PromoCountdownBar from '@/components/PromoCountdownBar'
import './globals.css'

import { BRAND } from '@/config/brand'
import OptionalAnalytics from '@/components/OptionalAnalytics'

export const viewport: Viewport = {
  width: 'device-width', initialScale: 1, maximumScale: 5,
  viewportFit: 'cover', themeColor: '#111318',
}

const title = BRAND.name + ' | Simulated futures evaluations'
const description = 'Explore simulated accounts, evaluation rules, platform options and trader dashboards.'

export const metadata: Metadata = {
  metadataBase: new URL(BRAND.siteUrl),
  title: { default: title, template: '%s | ' + BRAND.name },
  applicationName: BRAND.name,
  description,
  icons: { icon: '/icon.png', apple: '/icon.png' },
  openGraph: {
    title, description, url: BRAND.siteUrl, siteName: BRAND.name, type: 'website',
    images: [{ url: '/og-image.png', width: 1200, height: 630, alt: BRAND.name }],
  },
  twitter: { card: 'summary_large_image', title, description, images: ['/og-image.png'] },
  robots: { index: BRAND.indexSite, follow: BRAND.indexSite },
  alternates: { canonical: '/' },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {

 }
        <Script id="theme-preapply" strategy="beforeInteractive">
          {`(function(){try{var p=location.pathname||'';var allowDark=p.indexOf('/dashboard')===0||p.indexOf('/admin')===0;var m=localStorage.getItem('pilot-theme')||'system';var wantDark=m==='dark'||(m==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var d=allowDark&&wantDark;if(d){document.documentElement.classList.add('dark');document.documentElement.style.colorScheme='dark';}else{document.documentElement.classList.remove('dark');document.documentElement.style.colorScheme='light';}}catch(e){}})();`}
        </Script>
      </head>
      <body>
        <PromoCountdownBar />
        {children}
        <ThemeRouteEnforcer />
        <OptionalAnalytics />
      </body>
    </html>
  )
}
