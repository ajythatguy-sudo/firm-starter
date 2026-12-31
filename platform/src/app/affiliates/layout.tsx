import { Metadata } from 'next'
import { breadcrumbJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Affiliate Program — 10% Recurring Commission',
  description: 'Earn 10% recurring commission on every referral. Your referrals get 10% off. Weekly payouts, no cap, transparent dashboard.',
  keywords: 'affiliate program, prop firm affiliate, trading affiliate, earn commission, referral program, recurring commission',
  alternates: { canonical: '/affiliates' },
  openGraph: {
    title: 'Affiliate Program — 10% Recurring Commission',
    description: 'Earn 10% recurring commission on every referral. Your referrals get 10% off. Weekly payouts, no cap.',
  },
}

export default function AffiliatesLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLdScript(
          breadcrumbJsonLd([
            { name: 'Home', url: '/' },
            { name: 'Affiliate Program', url: '/affiliates' },
          ]),
        )}
      />
      {children}
    </>
  )
}
