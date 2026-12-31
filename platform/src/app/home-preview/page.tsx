import type { Metadata } from 'next'
import HomeV3 from '@/components/home-v3/HomeV3'

export const metadata: Metadata = {
  title: 'Homepage Preview',
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function HomePreviewPage() {
  return <HomeV3 />
}
