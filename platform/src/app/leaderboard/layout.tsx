import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: `Live Trader Leaderboard — Top Profits from ${BRAND.name} Funded Accounts`,
  description:
    `See real total profit from every funded ${BRAND.name} trader, ranked highest first. Public leaderboard updated continuously from CME-licensed Volumetrica data. The only futures prop firm with a transparent, opt-in leaderboard.`,
  alternates: { canonical: `${BRAND.siteUrl}/leaderboard` },
  openGraph: {
    title: `Live Trader Leaderboard — Top Profits from ${BRAND.name} Funded Accounts`,
    description:
      `Public leaderboard of every funded ${BRAND.name} trader\'s total profit, summed across all their accounts. The only futures prop firm with a transparent, opt-in leaderboard.`,
    url: `${BRAND.siteUrl}/leaderboard`,
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: `Live Trader Leaderboard — ${BRAND.name}`,
    description: `Public leaderboard of every funded ${BRAND.name} trader\'s total profit. Updated continuously.`,
  },
}

export default function LeaderboardLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
