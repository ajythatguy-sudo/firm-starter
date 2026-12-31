import type { Metadata } from 'next'
import TradeseaLiveDashboard from './TradeseaLiveDashboard'

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  title: 'Tradesea — internal',
}

export const dynamic = 'force-dynamic'

export default function TradeseaPage() {
  return <TradeseaLiveDashboard />
}
