import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { RULES_FAQ } from './faqs'
import { breadcrumbJsonLd, faqJsonLd, jsonLdScript } from '@/lib/seo'

export const metadata: Metadata = {
  title: 'Prop Firm Trading Rules — Drawdown, Targets & Payouts',
  description: `Full trading rules for ${BRAND.name} evaluations: profit targets, trailing drawdown, payout cadence ($500–$2,000/cycle), prohibited practices. No daily loss limit.`,
  keywords: 'trading rules, profit target, trailing drawdown, futures evaluation rules, prop firm rules, payout rules, no daily loss limit',
  alternates: { canonical: '/rules' },
  openGraph: {
    title: 'Prop Firm Trading Rules — Drawdown, Targets & Payouts',
    description: `Full trading rules for ${BRAND.name} evaluations: profit targets, trailing drawdown, payout cadence ($500–$2,000/cycle), prohibited practices.`,
  },
}

export default function RulesLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLdScript(faqJsonLd(RULES_FAQ))}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLdScript(
          breadcrumbJsonLd([
            { name: 'Home', url: '/' },
            { name: 'Trading Rules', url: '/rules' },
          ]),
        )}
      />
      {children}
    </>
  )
}
