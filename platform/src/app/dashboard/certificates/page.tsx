'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import DashboardShell from '@/components/DashboardShell'

interface Account {
  id: string
  volumetricaAccountId?: string
  volHeader?: string | null
  accountType?: string
  accountSize?: number
  status?: string
  createdAt?: string
}

export default function CertificatesPage() {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      fetch('/api/accounts', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
      fetch('/api/auth/me', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
    ]).then(([accountsData, meData]) => {
      if (cancelled) return
      if (!accountsData || accountsData.error) {
        setError(accountsData?.error || 'Failed to load accounts')
      } else {
        setAccounts(accountsData.accounts || [])
      }
      setIsAdmin(!!meData?.user?.isAdmin)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [])

  const eligible = useMemo(
    () => accounts.filter(a =>
      ['funded', 'passed', 'upgraded'].includes(a.status || '') || a.accountType === 'funded',
    ),
    [accounts],
  )

  return (
    <DashboardShell isAdmin={isAdmin}>
      <div className="max-w-5xl mx-auto">
        <header className="mb-8">
          <h1 className="text-2xl lg:text-3xl font-bold text-slate-900 dark:text-slate-100">Certificates</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Download your funded-trader certificates. Each is generated from your account record, so it always reflects your current details.
          </p>
        </header>

        { }
        <section className="mb-10">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Funded trader</h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Issued on evaluation pass / funded account activation
            </span>
          </div>

          {loading && (
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="skeleton h-[148px] rounded-2xl" />
              <div className="skeleton h-[148px] rounded-2xl" />
            </div>
          )}

          {!loading && error && (
            <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {!loading && !error && eligible.length === 0 && (
            <div className="p-6 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 bg-white/40 dark:bg-slate-900/40 text-center">
              <div className="text-3xl mb-2">🏆</div>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">No certificates yet</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Pass your evaluation or activate your funded account to unlock your first certificate.
              </p>
              <Link
                href="/dashboard/accounts"
                className="inline-block mt-4 text-sm font-medium text-[#DC143C] hover:underline"
              >
                View your accounts →
              </Link>
            </div>
          )}

          {!loading && !error && eligible.length > 0 && (
            <div className="grid sm:grid-cols-2 gap-4">
              {eligible.map(acc => (
                <CertCard key={acc.id} account={acc} />
              ))}
            </div>
          )}
        </section>

        {
 }
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Payout certificates</h2>
          </div>
          <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/60 dark:bg-slate-900/40">
            <p className="text-sm text-slate-700 dark:text-slate-200">
              Every paid payout earns you a verifiable certificate — printable PDF with a QR code anyone can scan to confirm it's real.
            </p>
            <Link
              href="/dashboard/payouts"
              className="inline-flex items-center gap-1.5 mt-4 text-sm font-semibold text-[#DC143C] hover:underline"
            >
              View payout certificates →
            </Link>
          </div>
        </section>
      </div>
    </DashboardShell>
  )
}

function CertCard({ account }: { account: Account }) {

  const certHref = `/certificate?id=${encodeURIComponent(account.id || account.volumetricaAccountId || '')}`
  const sizeLabel = account.accountSize
    ? `$${(account.accountSize / 1000).toFixed(0)}K`
    : ''
  const typeLabel = (account.accountType || '').replace(/^./, c => c.toUpperCase())

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm hover:shadow-md transition-shadow">
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-lg">🏆</span>
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Funded trader
              </span>
            </div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {sizeLabel} {typeLabel}
            </h3>
            {account.volHeader && (
              <p className="text-xs font-mono text-[#DC143C] mt-1 truncate">{account.volHeader}</p>
            )}
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-200 dark:ring-emerald-800/50 whitespace-nowrap">
            {account.status}
          </span>
        </div>

        {account.createdAt && (
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-3">
            Issued{' '}
            <span className="font-medium text-slate-700 dark:text-slate-200">
              {new Date(account.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}
            </span>
          </p>
        )}
      </div>

      <div className="flex border-t border-slate-100 dark:border-slate-800">
        <Link
          href={certHref}
          className="flex-1 px-4 py-3 text-sm font-medium text-center text-[#DC143C] hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
        >
          View / Download
        </Link>
      </div>
    </div>
  )
}
