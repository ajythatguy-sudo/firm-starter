import type { Metadata } from 'next'
import DashboardV4 from '@/components/dashboard-v4/DashboardV4'

export const metadata: Metadata = {
  title: 'Dashboard v4 Preview',
  robots: { index: false, follow: false },
}

export default function V4DashboardPage() {
  return <DashboardV4 />
}
