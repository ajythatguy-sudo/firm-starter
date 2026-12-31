import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Trader Agreement',
  description: `Trader Agreement for ${BRAND.name}. Terms governing funded trading accounts, payouts, and trader responsibilities.`,
  alternates: { canonical: '/legal/trader-agreement' },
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
            { name: 'Trader Agreement', url: '/legal/trader-agreement' },
          ]),
        )}
      />
      {children}
    </>
  )
}
