import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Funded Trader Certificate',
  robots: { index: false, follow: true },
  alternates: { canonical: '/certificate' },
}

export const dynamic = 'force-dynamic'

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
