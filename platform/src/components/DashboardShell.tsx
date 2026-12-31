'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import DashboardSidebar from '@/components/DashboardSidebar'
import BottomNav from '@/components/BottomNav'
import SupportButton from '@/components/SupportButton'
import DashboardPromoBanner from '@/components/dashboard/DashboardPromoBanner'

interface DashboardShellProps {
  children: React.ReactNode
  isAdmin?: boolean
  hasKycWarning?: boolean
  payoutReady?: boolean
  accountCount?: number

  emailVerified?: boolean
  parentOwnsUser?: boolean
}

export default function DashboardShell({
  children,
  isAdmin,
  hasKycWarning,
  payoutReady,
  accountCount,
  emailVerified: emailVerifiedProp,
  parentOwnsUser,
}: DashboardShellProps) {

  const [emailVerified, setEmailVerified] = useState(emailVerifiedProp ?? true)
  const [resending, setResending] = useState(false)
  const [resendMsg, setResendMsg] = useState('')
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (parentOwnsUser) {

      if (emailVerifiedProp !== undefined) {
        setEmailVerified(emailVerifiedProp)
        if (!emailVerifiedProp) {

          fetch('/api/auth/send-verification', { method: 'POST' })
            .then(async r => { if (r.ok) setResendMsg('Verification code sent to your email.') })
            .catch(() => {})
        }
      }
      return
    }
    fetch('/api/auth/me')
      .then(async res => {
        if (res.ok) {
          const data = await res.json()
          const verified = data.user?.emailVerified ?? false
          setEmailVerified(verified)

          if (!verified) {
            fetch('/api/auth/send-verification', { method: 'POST' })
              .then(async r => {
                if (r.ok) {
                  setResendMsg('Verification code sent to your email.')
                }
              })
              .catch(() => {})
          }
        }
      })
      .catch(() => {})
  }, [parentOwnsUser, emailVerifiedProp])

  const handleResend = async () => {
    setResending(true)
    setResendMsg('')
    try {
      const res = await fetch('/api/auth/send-verification', { method: 'POST' })
      const data = await res.json()
      if (res.ok) {
        setResendMsg('Verification code sent! Check your email.')
      } else {
        setResendMsg(data.error || 'Failed to send. Try again.')
      }
    } catch {
      setResendMsg('Failed to send. Try again.')
    } finally {
      setResending(false)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50/30 dark:from-slate-950 dark:to-slate-900">
      <DashboardSidebar isAdmin={isAdmin} />

      <main className="lg:ml-64 px-4 lg:px-8 pt-20 lg:pt-8 pb-24 lg:pb-8">
       <div className="mx-auto w-full max-w-[1280px]">
        {

 }
        <DashboardPromoBanner />

        { }
        {!emailVerified && !dismissed && (
          <div className="mb-6 rounded-xl border border-red-200 bg-red-50 dark:border-red-900/40 dark:bg-red-950/30 p-4">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-full bg-red-100 dark:bg-red-900/40 flex items-center justify-center flex-shrink-0 mt-0.5">
                <svg className="w-4 h-4 text-red-600 dark:text-red-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" /></svg>
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-red-700 dark:text-red-300">Verify Your Email</p>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
                  We sent a verification code to your email. Enter it to verify your account.
                </p>
                {resendMsg && (
                  <p className={`text-sm mt-1 ${resendMsg.includes('sent') ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>{resendMsg}</p>
                )}
                <div className="flex flex-wrap gap-2 mt-3">
                  <button
                    onClick={handleResend}
                    disabled={resending}
                    className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 transition-colors disabled:opacity-50"
                  >
                    {resending ? 'Sending...' : 'Resend Verification Email'}
                  </button>
                  <Link href="/verify-email" className="px-4 py-2 text-sm font-medium rounded-lg bg-red-500 text-white hover:bg-red-600 transition-colors">
                    Enter Code
                  </Link>
                </div>
              </div>
              <button onClick={() => setDismissed(true)} className="text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300 flex-shrink-0" aria-label="Dismiss verification banner">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
          </div>
        )}

        {children}
       </div>
      </main>

      <BottomNav
        hasKycWarning={hasKycWarning}
        payoutReady={payoutReady}
        accountCount={accountCount}
      />

      <div className="hidden lg:block">
        <SupportButton />
      </div>
    </div>
  )
}
