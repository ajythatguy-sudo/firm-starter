'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import DashboardShell from '@/components/DashboardShell'
import Pagination, { usePagination } from '@/components/dashboard/Pagination'

interface Account {
  id: string
  volumetricaAccountId: string
  accountType: string
  accountSize: number
  balance: number
  equity: number
  initialBalance: number
  status: string
  createdAt: string
  billingStyle?: string
  volHeader?: string
  fundedEvalAccountId?: string | null
}

interface User {
  isAdmin?: boolean
  kycStatus?: string
  emailVerified?: boolean
}

const ACTIVE_STATUSES = new Set(['active', 'passed', 'awaiting_activation'])

function statusLabel(status: string): string {
  switch (status) {
    case 'active': return 'Active'
    case 'passed': return 'Passed'
    case 'awaiting_activation': return 'Awaiting activation'
    case 'upgraded': return 'Upgraded to funded'
    case 'failed': return 'Failed'
    case 'cancelled': return 'Cancelled'
    case 'expired': return 'Expired'
    case 'disabled': return 'Disabled'
    case 'pending': return 'Pending'
    default: return status
  }
}

function statusTone(status: string): string {
  if (status === 'active') return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
  if (status === 'passed' || status === 'awaiting_activation') return 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
  if (status === 'upgraded') return 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300'
  if (status === 'failed') return 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
  return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
}

function formatDate(iso: string | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export default function HistoryPage() {
  const router = useRouter()
  const [user, setUser] = useState<User | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const [userRes, accountsRes] = await Promise.all([
          fetch('/api/auth/me'),
          fetch('/api/accounts?includeHidden=true'),
        ])
        if (cancelled) return
        if (!userRes.ok) { router.push('/login'); return }
        const userData = await userRes.json()
        setUser(userData.user)
        if (accountsRes.ok) {
          const data = await accountsRes.json()
          const all: Account[] = (data.accounts || []).filter((a: Account) => a.status !== 'disabled')
          all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          setAccounts(all)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [router])

  const fundedByEvalId = new Map<string, Account>()
  for (const a of accounts) {
    if (a.accountType === 'funded' && a.fundedEvalAccountId) {
      fundedByEvalId.set(a.fundedEvalAccountId, a)
    }
  }

  const active = accounts.filter(a => ACTIVE_STATUSES.has(a.status))
  const closed = accounts.filter(a => !ACTIVE_STATUSES.has(a.status))

  const closedPg = usePagination<Account>(closed, 10)

  if (loading) {
    return (
      <DashboardShell isAdmin={user?.isAdmin} parentOwnsUser>
        <div className="max-w-5xl mx-auto">
          <div className="skeleton h-7 w-40 mb-2" />
          <div className="skeleton h-4 w-72 mb-6" />
          <div className="skeleton h-[80px] rounded-2xl mb-3" />
          <div className="skeleton h-[80px] rounded-2xl mb-3" />
          <div className="skeleton h-[80px] rounded-2xl mb-3" />
        </div>
      </DashboardShell>
    )
  }

  return (
    <DashboardShell
      isAdmin={user?.isAdmin}
      hasKycWarning={user?.kycStatus !== 'approved'}
      emailVerified={user?.emailVerified}
      parentOwnsUser
    >
      <div className="max-w-5xl mx-auto">
        <div className="mb-5 lg:mb-8">
          <h1 className="text-xl lg:text-2xl font-bold text-slate-900 dark:text-slate-100">Account history</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Every account you&apos;ve held — current, passed, failed, upgraded, or cancelled.
          </p>
        </div>

        {accounts.length === 0 ? (
          <div className="text-center py-12 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400 mb-4">You don&apos;t have any accounts yet.</p>
            <Link href="/dashboard/checkout" className="inline-flex items-center justify-center px-5 py-2.5 bg-red-500 text-white text-sm font-medium rounded-xl hover:bg-red-600 transition-colors">
              Start your first evaluation →
            </Link>
          </div>
        ) : (
          <>
            <section className="mb-8">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">
                Active ({active.length})
              </h2>
              {active.length === 0 ? (
                <div className="rounded-2xl border border-slate-100 dark:border-slate-800 p-5 text-sm text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-900">
                  No active accounts.{' '}
                  <Link href="/dashboard/checkout" className="text-red-600 dark:text-red-400 hover:underline">
                    Start an evaluation →
                  </Link>
                </div>
              ) : (
                <div className="space-y-3">
                  {active.map(a => (
                    <AccountRow key={a.id} account={a} linkedFunded={null} muted={false} />
                  ))}
                </div>
              )}
            </section>

            {closed.length > 0 && (
              <section className="mb-8">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">
                  Closed / past ({closed.length})
                </h2>
                <div className="space-y-3">
                  {closedPg.pageItems.map(a => (
                    <AccountRow
                      key={a.id}
                      account={a}
                      linkedFunded={a.status === 'upgraded' ? fundedByEvalId.get(a.id) ?? null : null}
                      muted
                    />
                  ))}
                </div>
                <Pagination
                  page={closedPg.page}
                  totalPages={closedPg.totalPages}
                  total={closedPg.total}
                  start={closedPg.start}
                  end={closedPg.end}
                  onPageChange={closedPg.setPage}
                  itemLabel="accounts"
                />
              </section>
            )}
          </>
        )}
      </div>
    </DashboardShell>
  )
}

function AccountRow({ account, linkedFunded, muted }: { account: Account; linkedFunded: Account | null; muted: boolean }) {
  const isFunded = account.accountType === 'funded'
  return (
    <div className={`rounded-2xl border p-4 lg:p-5 shadow-sm ${
      muted
        ? 'border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40'
        : 'border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900'
    }`}>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`font-mono text-sm font-semibold ${muted ? 'text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}>
              {account.volHeader || account.volumetricaAccountId.slice(0, 8)}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              ${account.accountSize.toLocaleString()} {isFunded ? 'Funded' : 'Eval'}
            </span>
            <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${statusTone(account.status)}`}>
              {statusLabel(account.status)}
            </span>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Created {formatDate(account.createdAt)}
            {linkedFunded && (
              <>
                {' · rolled into '}
                <span className="font-mono">{linkedFunded.volHeader || linkedFunded.volumetricaAccountId.slice(0, 8)}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
