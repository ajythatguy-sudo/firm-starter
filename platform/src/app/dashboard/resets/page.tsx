'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import DashboardShell from '@/components/DashboardShell'
import { isLegacyAccount } from '@/lib/accountRules'

interface Account {
  id: string
  volumetricaAccountId: string
  accountType: string
  accountSize: number
  status: string
  createdAt: string
  failedAt?: string | null
  billingStyle?: string
  volHeader?: string
  resetEligibleUntil?: string | null

  splitBasisAt?: string | null
}

interface User {
  email: string
  name: string
  surname: string
  isAdmin?: boolean
}

const BASE_PRICE_BY_SIZE: Record<number, number> = {
  50000: 87,
  100000: 147,
  150000: 192,
}
const RESET_DISCOUNT_RATE = 0.40
const FUNDED_RESET_PRICE_USD = 399

function isResetEligible(a: Account): boolean {
  if (a.status !== 'failed') return false
  if (!a.resetEligibleUntil) return false
  if (new Date(a.resetEligibleUntil).getTime() <= Date.now()) return false

  if (isLegacyAccount(a.splitBasisAt ?? a.createdAt)) return false
  if (a.accountType === 'evaluation') {
    return a.billingStyle === 'standard'
      || a.billingStyle === 'activation'
      || !a.billingStyle
  }
  if (a.accountType === 'funded') {

    return true
  }
  return false
}

export default function ResetsPage() {
  const router = useRouter()
  const [user, setUser] = useState<User | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [loading, setLoading] = useState(true)
  const [now, setNow] = useState<number>(() => Date.now())

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const userRes = await fetch('/api/auth/me')
        if (!userRes.ok) {
          router.push('/login')
          return
        }
        const userData = await userRes.json()
        if (cancelled) return
        setUser(userData.user)

        const accRes = await fetch('/api/accounts?includeHidden=true')
        if (accRes.ok) {
          const accData = await accRes.json()
          if (!cancelled) setAccounts(accData.accounts || [])
        }
      } catch {
        if (!cancelled) router.push('/login')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [router])

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30">
        <div className="spinner w-8 h-8" />
      </div>
    )
  }

  const eligible = accounts.filter(isResetEligible)

  return (
    <DashboardShell isAdmin={user.isAdmin}>
      <div className="flex flex-col gap-2 mb-8">
        <h1 className="text-2xl sm:text-3xl font-bold">Account Resets</h1>
        <p className="text-slate-600 dark:text-slate-300">
          Failed an evaluation or funded account? Reset within 72 hours of the breach — <strong>40% off</strong> on evaluations, <strong>$399 flat</strong> on funded. Your account flips back to active with a fresh balance — no need to buy a new one.
        </p>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          The post-failure reset window applies to accounts funded on or after June 7, 2026 at 6:00 PM Pacific. Accounts funded before that time (legacy) no longer have the reset option and must purchase a new evaluation.
        </p>
      </div>

      {eligible.length === 0 ? (
        <div className="glass-strong p-10 rounded-2xl text-center">
          <div className="w-14 h-14 mx-auto mb-4 bg-slate-100 dark:bg-slate-800 rounded-full flex items-center justify-center">
            <svg className="w-7 h-7 text-slate-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold mb-2">No reset offers available</h2>
          <p className="text-slate-600 dark:text-slate-300 max-w-md mx-auto mb-6">
            You don&apos;t have any failed accounts with an active reset offer right now. Reset offers appear here for 72 hours after a breach.
          </p>
          <Link href="/dashboard/accounts" className="btn btn-primary">
            Back to Accounts
          </Link>
        </div>
      ) : (
        <div className="grid gap-4">
          {eligible.map(acc => {
            const isFunded = acc.accountType === 'funded'
            const basePrice = isFunded ? null : (BASE_PRICE_BY_SIZE[acc.accountSize] ?? null)
            const discounted = isFunded
              ? FUNDED_RESET_PRICE_USD
              : (basePrice !== null
                ? Math.round(basePrice * (1 - RESET_DISCOUNT_RATE) * 100) / 100
                : null)
            const remainingMs = acc.resetEligibleUntil
              ? new Date(acc.resetEligibleUntil).getTime() - now
              : 0
            const hours = Math.max(0, Math.floor(remainingMs / 3_600_000))
            const minutes = Math.max(0, Math.floor((remainingMs % 3_600_000) / 60_000))
            const seconds = Math.max(0, Math.floor((remainingMs % 60_000) / 1000))
            const urgent = remainingMs < 6 * 3_600_000

            return (
              <div
                key={acc.id}
                className="glass-strong p-6 rounded-2xl border-red-200 dark:border-red-900/40 bg-red-50/40 dark:bg-red-950/20"
              >
                <div className="flex flex-col lg:flex-row lg:items-center gap-6">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">
                        Breached
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                        {acc.accountType} · ${acc.accountSize.toLocaleString()}
                      </span>
                    </div>
                    <h3 className="font-semibold text-lg">
                      {acc.volHeader ? (
                        <span className="text-[#DC143C] mr-2">{acc.volHeader}</span>
                      ) : null}
                      <span className="font-mono text-sm text-slate-500 dark:text-slate-400">
                        {acc.volumetricaAccountId}
                      </span>
                    </h3>
                    <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                      {

 }
                      Failed on {new Date(acc.failedAt ?? acc.createdAt).toLocaleDateString()} ·
                      Reset wipes balance, drawdown, and trading days back to zero.
                    </p>
                  </div>

                  <div className="flex flex-col items-start lg:items-end gap-2">
                    {discounted !== null ? (
                      <div className="text-right">
                        <div className="flex items-baseline gap-2 justify-end">
                          <span className="text-2xl font-bold">${discounted.toFixed(2)}</span>
                          {basePrice !== null && (
                            <span className="text-sm text-slate-400 dark:text-slate-500 line-through">
                              ${basePrice}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                          {isFunded ? 'Funded reset — one-time charge' : '40% off — one-time charge'}
                        </div>
                      </div>
                    ) : null}
                    <div className={`text-sm font-mono ${urgent ? 'text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-300'}`}>
                      Offer ends in {hours}h {minutes}m {seconds}s
                    </div>
                    <Link
                      href={`/dashboard/accounts/${encodeURIComponent(acc.id)}/reset`}
                      className="btn btn-primary w-full lg:w-auto"
                    >
                      {isFunded ? 'Reset for $399' : 'Reset for 40% off'}
                    </Link>
                  </div>
                </div>
              </div>
            )
          })}

          <p className="text-xs text-slate-500 dark:text-slate-400 text-center mt-2">
            Card data never touches our servers — payments are tokenized client-side via Authorize.net Accept.js.
          </p>
        </div>
      )}
    </DashboardShell>
  )
}
