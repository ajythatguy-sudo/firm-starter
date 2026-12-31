import type { Metadata } from 'next'
import AuthV4 from '@/components/auth-v4/AuthV4'

export const metadata: Metadata = {
  title: 'Log In (v4 preview)',
  robots: { index: false, follow: false },
}

export default function LoginV4Page() {
  return <AuthV4 mode="login" />
}
