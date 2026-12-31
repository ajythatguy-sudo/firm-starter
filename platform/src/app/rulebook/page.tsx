import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'
import RulebookV4 from './RulebookV4'

export const metadata: Metadata = {
  title: `The ${BRAND.name} Rulebook`,
  description:
    `Every ${BRAND.name} trading rule in plain language: profit targets, trailing drawdown, contract limits, the three core rules, and payout requirements.`,
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function RulebookPage() {
  return <RulebookV4 />
}
