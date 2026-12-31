import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Official Giveaway Rules',
  description: `Official rules for the ${BRAND.name} giveaway. Eligibility, prize details, free entry method (AMOE), winner selection, and governing law.`,
  alternates: { canonical: '/legal/giveaway-rules' },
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
            { name: 'Giveaway Rules', url: '/legal/giveaway-rules' },
          ]),
        )}
      />
      {children}
    </>
  )
}
