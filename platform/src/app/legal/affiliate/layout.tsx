import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Affiliate Terms',
  description: `Affiliate Program Terms for ${BRAND.name}. Earn 10% recurring commission by referring traders.`,
  alternates: { canonical: '/legal/affiliate' },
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
            { name: 'Affiliate Terms', url: '/legal/affiliate' },
          ]),
        )}
      />
      {children}
    </>
  )
}
