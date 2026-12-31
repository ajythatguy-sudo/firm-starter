import type { Metadata } from 'next'
export const metadata: Metadata = {
  title: 'About',
  description: 'Explore simulated account types, drawdown and payout eligibility.',
  alternates: { canonical: '/about' },
}
export default function ContentLayout({ children }: { children: React.ReactNode }) {
  return children
}
