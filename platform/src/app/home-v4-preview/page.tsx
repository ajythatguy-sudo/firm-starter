import type { Metadata } from 'next'
import HomeV4 from '@/components/home-v4/HomeV4'

export const metadata: Metadata = {
  title: 'Homepage Preview (v4)',
  robots: { index: false, follow: false },
  alternates: { canonical: undefined },
}

export default function HomeV4PreviewPage() {
  return <HomeV4 />
}
