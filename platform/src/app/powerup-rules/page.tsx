import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'
import PowerupRules from '@/components/powerup-rules/PowerupRules'

export const metadata: Metadata = {
  title: 'Power-up Rules',
  description:
    `How ${BRAND.name} power-ups work: optional per-account add-ons that bend a single rule to fit how you trade, with the full loadout, prices, and rules.`,
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function PowerupRulesPage() {
  return <PowerupRules />
}
