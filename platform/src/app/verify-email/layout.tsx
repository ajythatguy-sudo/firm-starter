import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Verify Email',
  robots: { index: false, follow: true },
  alternates: { canonical: '/verify-email' },
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
