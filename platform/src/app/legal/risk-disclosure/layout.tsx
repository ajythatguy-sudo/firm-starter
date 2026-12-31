import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Risk Disclosure',
  description: `Risk Disclosure for ${BRAND.name}. Understand the risks involved in futures trading and simulated trading evaluations.`,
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
            { name: 'Risk Disclosure', url: '/legal/risk-disclosure' },
          ]),
        )}
      />
      {children}
    </>
  )
}
