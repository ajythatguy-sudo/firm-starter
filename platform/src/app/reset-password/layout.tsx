import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Reset Password',
  robots: { index: false, follow: true },
  alternates: { canonical: '/reset-password' },
}

export const dynamic = 'force-dynamic'

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
