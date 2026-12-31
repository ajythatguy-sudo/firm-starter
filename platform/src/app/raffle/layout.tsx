import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: `${BRAND.name} Raffle`,
  description: `Enter the current ${BRAND.name} raffle.`,
  robots: { index: false, follow: true },
  alternates: { canonical: undefined },
}

export default function RaffleLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
