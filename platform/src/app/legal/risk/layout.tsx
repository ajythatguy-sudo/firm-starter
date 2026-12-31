import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Risk Warning',
  description: `Risk Warning for ${BRAND.name}. Important information about the risks of futures trading.`,

  alternates: { canonical: '/legal/risk-disclosure' },
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLdScript(
          breadcrumbJsonLd([
            { name: 'Home', url: '/' },
            { name: 'Legal', url: '/legal/terms' },
            { name: 'Risk Warning', url: '/legal/risk' },
          ]),
        )}
      />
      {children}
    </>
  )
}
