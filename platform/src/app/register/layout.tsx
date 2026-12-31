import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Create Account',
  robots: { index: false, follow: true },
  alternates: { canonical: '/register' },
}

export const dynamic = 'force-dynamic'

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
