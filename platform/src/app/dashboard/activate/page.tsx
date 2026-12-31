'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import DashboardShell from '@/components/DashboardShell'
import ActivationModal from '@/components/ActivationModal'
import AccountIdLabel from '@/components/AccountIdLabel'
import { isActivationBilling } from '@/lib/accountRules'

interface Account {
  id: string
  volumetricaAccountId: string
  volHeader?: string
  accountType: string
  accountSize: number
  status: string
  billingStyle?: string
  createdAt: string
}

export default function ActivatePage() {
  const router = useRouter()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [loading, setLoading] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)
  const [activateAccount, setActivateAccount] = useState<Account | null>(null)

  const fetchData = async () => {
    setLoading(true)
    try {
      const meRes = await fetch('/api/auth/me')
      if (!meRes.ok) {
        router.push('/login')
        return
      }
      const me = await meRes.json()
      setIsAdmin(!!me.user?.isAdmin)

      const res = await fetch('/api/accounts')
      if (res.ok) {
        const data = await res.json()
        setAccounts(Array.isArray(data.accounts) ? data.accounts : [])
      }
    } catch {

    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchData()
  }, [])

  const eligible = accounts.filter(a =>
    a.accountType === 'evaluation' &&
    isActivationBilling(a.billingStyle) &&
    ['passed', 'awaiting_activation', 'pending_activation'].includes(a.status)
  )

  const sizeLabel = (n: number) => n >= 150000 ? '$150K' : n >= 100000 ? '$100K' : n >= 50000 ? '$50K' : '$25K'

  return (
    <DashboardShell isAdmin={isAdmin}>
      <div className="mb-6">
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-slate-100">Activate Funded Accounts</h1>
        <p className="text-slate-600 dark:text-slate-300 mt-1 text-sm sm:text-base">
          Pay the one-time activation fee on each passed evaluation to unlock its funded account.
        </p>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <div className="spinner w-8 h-8" />
        </div>
      ) : eligible.length === 0 ? (
        <div className="glass-strong rounded-2xl p-8 sm:p-12 text-center">
          <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-emerald-50 dark:bg-emerald-950/30 flex items-center justify-center">
            <svg className="w-7 h-7 text-emerald-600 dark:text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-1">Nothing to activate right now</h2>
          <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto">
            Activation-style evaluations show up here once you pass them. Your accounts and progress live on{' '}
            <Link href="/dashboard/accounts" className="text-red-600 dark:text-red-400 hover:underline font-medium">My Accounts</Link>.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {eligible.map(acc => (
            <div
              key={acc.id}
              className="glass-strong rounded-2xl p-5 sm:p-6 border-2 border-emerald-200 dark:border-emerald-900/40"
            >
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 text-xs font-semibold uppercase tracking-wider">
                      Passed
                    </span>
                  </div>
                  <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100">
                    {sizeLabel(acc.accountSize)} Evaluation — Ready for Funded
                  </h3>
                  <div className="mt-2">
                    <AccountIdLabel
                      header={acc.volHeader}
                      accountId={acc.volumetricaAccountId}
                    />
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-300 mt-2">
                    Pay the one-time <span className="font-semibold">$129 activation fee</span> to upgrade this evaluation to a funded {sizeLabel(acc.accountSize)} account.
                  </p>
                </div>
                <button
                  onClick={() => setActivateAccount(acc)}
                  className="w-full sm:w-auto px-6 py-3 bg-red-500 hover:bg-red-600 text-white text-base font-semibold rounded-xl shadow-md transition-all whitespace-nowrap"
                >
                  Activate — $129
                </button>
              </div>
            </div>
          ))}

          <div className="glass-strong rounded-2xl p-5 sm:p-6 mt-6 bg-slate-50 dark:bg-slate-800/40/50 border border-slate-200 dark:border-slate-700">
            <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2 text-sm">What happens after I pay?</h4>
            <ul className="text-sm text-slate-600 dark:text-slate-300 space-y-1.5 list-disc pl-5">
              <li>Your evaluation closes immediately, and a fresh funded account of the same size is provisioned in Volumetrica.</li>
              <li>You'll get a confirmation email with your funded-account details once provisioning completes (typically under 60 seconds).</li>
              <li>The funded account starts at full balance with the standard trailing-drawdown rule. No daily loss limit.</li>
            </ul>
          </div>
        </div>
      )}

      {activateAccount && (
        <ActivationModal
          account={{ id: activateAccount.id, accountSize: activateAccount.accountSize }}
          onClose={() => setActivateAccount(null)}
          onSuccess={() => {
            setActivateAccount(null)
            fetchData()
          }}
        />
      )}
    </DashboardShell>
  )
}
