import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Accessibility Statement',
  description: `Accessibility Statement for ${BRAND.name}. Our commitment to WCAG 2.2 AA, how to request assistance, and how to report accessibility barriers.`,
  alternates: { canonical: '/legal/accessibility' },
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
            { name: 'Accessibility Statement', url: '/legal/accessibility' },
          ]),
        )}
      />
      {children}
    </>
  )
}
