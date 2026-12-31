import type { Metadata } from 'next'
import HeroV4 from '@/components/hero-v4/HeroV4'

export const metadata: Metadata = {
  title: 'Hero v4 Preview',
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function HeroV4PreviewPage() {
  return <HeroV4 />
}
