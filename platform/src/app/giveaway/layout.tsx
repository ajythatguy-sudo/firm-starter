import { BRAND } from '@/config/brand'
import { Metadata } from 'next'

export const metadata: Metadata = {
  title: BRAND.name,
  robots: { index: false, follow: true },
  alternates: { canonical: '/giveaway' },
}

export default function GiveawayLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
