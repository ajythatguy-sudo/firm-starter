import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Terms of Service',
  description: `Terms of Service for ${BRAND.name}. Read our terms governing the use of our funded trading evaluation platform.`,
  alternates: { canonical: '/legal/terms' },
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
            { name: 'Terms of Service', url: '/legal/terms' },
          ]),
        )}
      />
      {children}
    </>
  )
}
