import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Refund Policy',
  description: `Refund Policy for ${BRAND.name}. All sales are final — evaluations, instant funded accounts, activation fees, resets and powerups are non-refundable.`,
  alternates: { canonical: '/legal/refund-policy' },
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
            { name: 'Refund Policy', url: '/legal/refund-policy' },
          ]),
        )}
      />
      {children}
    </>
  )
}
