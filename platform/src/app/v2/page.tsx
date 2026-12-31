import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'
import HomeV2 from '@/components/home/HomeV2'

export const metadata: Metadata = {
  title: `${BRAND.name} (preview)`,
  robots: { index: false, follow: false },
}

export const dynamic = 'force-static'

export default function V2Page() {
  return <HomeV2 />
}
