import { Metadata } from 'next'
import { AccountsProvider } from '@/lib/AccountsProvider'
import ChargebackFrozenModal from '@/components/dashboard/ChargebackFrozenModal'

export const metadata: Metadata = {
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <AccountsProvider>
      <ChargebackFrozenModal />
      {children}
    </AccountsProvider>
  )
}
