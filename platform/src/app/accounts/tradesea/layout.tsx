import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'

const siteUrl =
  process.env.NEXT_PUBLIC_APP_URL
  || BRAND.siteUrl

export const metadata: Metadata = {
  title: 'TradeSea Futures Accounts — Coming Soon',
  description:
    `Preview ${BRAND.name} TradeSea account sizes and planned Rithmic-backed features. Purchasing remains closed; join the TradeSea waitlist for launch updates and final terms.`,
  alternates: { canonical: '/accounts/tradesea' },
  openGraph: {
    title: 'TradeSea Futures Accounts — Coming Soon',
    description:
      'Preview planned TradeSea account sizes and join the waitlist. No purchasing is available during the staged integration.',
    url: `${siteUrl}/accounts/tradesea`,
    type: 'website',
    images: ['/og-image.png'],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'TradeSea Futures Accounts — Coming Soon',
    description:
      'Preview planned TradeSea pricing and join the launch waitlist. Purchasing is not open yet.',
    images: ['/og-image.png'],
  },
}

export default function TradeseaAccountsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children
}
