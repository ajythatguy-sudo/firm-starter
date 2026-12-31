import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Log In',
  robots: { index: false, follow: true },
  alternates: { canonical: '/login' },
}

export const dynamic = 'force-dynamic'

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
