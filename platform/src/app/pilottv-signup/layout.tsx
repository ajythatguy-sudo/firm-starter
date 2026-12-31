import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'PilotTV Creator Signup',
  description: `Apply to join PilotTV, ${BRAND.name}'s trader content program.`,
  robots: { index: false, follow: true },
  alternates: { canonical: undefined },
}

export default function PilotTVSignupLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
