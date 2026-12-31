'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState, useEffect } from 'react'
import ThemeToggle from '@/components/ThemeToggle'

interface BottomNavProps {
  hasKycWarning?: boolean
  payoutReady?: boolean
  accountCount?: number
}

export default function BottomNav({ hasKycWarning, payoutReady, accountCount }: BottomNavProps) {
  const pathname = usePathname()
  const [showMore, setShowMore] = useState(false)

  useEffect(() => {
    if (showMore) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = ''
    }
    return () => { document.body.style.overflow = '' }
  }, [showMore])

  const tabs = [
    {
      name: 'Home',
      href: '/dashboard',
      icon: HomeIcon,
      active: pathname === '/dashboard'
    },
    {
      name: 'Accounts',
      href: '/dashboard/accounts',
      icon: AccountsIcon,
      active: pathname === '/dashboard/accounts',
      badge: accountCount && accountCount > 0 ? accountCount : undefined
    },
    {
      name: 'Payouts',
      href: '/dashboard/payouts',
      icon: PayoutsIcon,
      active: pathname === '/dashboard/payouts',
      badge: payoutReady ? '!' : undefined,
      badgeColor: 'bg-green-500'
    },
    {
      name: 'Stats',
      href: '/dashboard/statistics',
      icon: StatsIcon,
      active: pathname === '/dashboard/statistics'
    },
  ]

  const moreItems = [
    { name: 'Activate Funded', href: '/dashboard/activate', iconPath: 'M13 10V3L4 14h7v7l9-11h-7z' },

    { name: 'Powerups', href: '/dashboard/powerups', iconPath: 'M15.59 14.37a6 6 0 01-5.84 7.38v-4.8m5.84-2.58a14.98 14.98 0 006.16-12.12A14.98 14.98 0 009.631 8.41m5.96 5.96a14.926 14.926 0 01-5.841 2.58m-.119-8.54a6 6 0 00-7.381 5.84h4.8m2.581-5.84a14.927 14.927 0 00-2.58 5.84m2.699 2.7c-.103.021-.207.041-.311.06a15.09 15.09 0 01-2.448-2.448 14.9 14.9 0 01.06-.312m-2.24 2.39a4.493 4.493 0 00-1.757 4.306 4.493 4.493 0 004.306-1.758M16.5 9a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0z' },
    { name: 'Certificates', href: '/dashboard/certificates', iconPath: 'M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0 014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42 3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806 1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42 3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0 01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438 3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z' },
    { name: 'Billing', href: '/dashboard/billing', iconPath: 'M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z' },
    { name: 'Settings', href: '/dashboard/settings', iconPath: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z' },
    { name: 'KYC Verification', href: '/dashboard/kyc', iconPath: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z', warning: hasKycWarning },
    { name: 'Affiliate', href: '/dashboard/affiliate', iconPath: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z' },

    { name: 'Affiliate Payment Info', href: '/dashboard/payment-info', iconPath: 'M3 10h18M3 14h18M5 6h14a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2z' },
  ]

  return (
    <>
      { }
      <nav className="fixed bottom-0 left-0 right-0 z-50 bg-white dark:bg-slate-950 border-t border-gray-200 dark:border-slate-800 lg:hidden safe-area-bottom">
        <div className="flex items-center justify-around h-16 px-2">
          {tabs.map((tab) => (
            <Link
              key={tab.name}
              href={tab.href}
              className={`flex flex-col items-center justify-center flex-1 h-full relative ${
                tab.active ? 'text-red-500' : 'text-gray-500 dark:text-slate-400'
              }`}
            >
              <div className="relative">
                <tab.icon className="w-6 h-6" filled={tab.active} />
                {tab.badge && (
                  <span className={`absolute -top-1 -right-2 min-w-[18px] h-[18px] flex items-center justify-center text-xs font-bold text-white rounded-full ${tab.badgeColor || 'bg-red-500'}`}>
                    {tab.badge}
                  </span>
                )}
              </div>
              <span className="text-xs mt-1 font-medium">{tab.name}</span>
            </Link>
          ))}

          { }
          <button
            onClick={() => setShowMore(true)}
            className={`flex flex-col items-center justify-center flex-1 h-full relative ${
              showMore ? 'text-red-500' : 'text-gray-500 dark:text-slate-400'
            }`}
          >
            <div className="relative">
              <MoreIcon className="w-6 h-6" />
              {hasKycWarning && (
                <span className="absolute -top-1 -right-1 w-3 h-3 bg-amber-500 rounded-full" />
              )}
            </div>
            <span className="text-xs mt-1 font-medium">More</span>
          </button>
        </div>
      </nav>

      { }
      {showMore && (
        <>
          { }
          <div
            className="fixed inset-0 bg-black/50 z-50 lg:hidden"
            onClick={() => setShowMore(false)}
          />

          { }
          <div className="fixed bottom-0 left-0 right-0 z-50 bg-white dark:bg-slate-950 rounded-t-2xl lg:hidden safe-area-bottom animate-slide-up">
            { }
            <div className="flex justify-center pt-3 pb-2">
              <div className="w-10 h-1 bg-gray-300 dark:bg-slate-700 rounded-full" />
            </div>

            { }
            <div className="px-4 pb-4">
              {moreItems.map((item) => (
                <Link
                  key={item.name}
                  href={item.href}
                  onClick={() => setShowMore(false)}
                  className="flex items-center gap-4 py-4 border-b border-gray-100 dark:border-slate-800 last:border-0 hover:bg-slate-50 dark:hover:bg-slate-900 active:bg-slate-100 dark:active:bg-slate-800 rounded-lg transition-colors"
                >
                  <svg className="w-6 h-6 text-slate-600 dark:text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={item.iconPath} />
                  </svg>
                  <span className="flex-1 font-medium text-gray-900 dark:text-slate-100">{item.name}</span>
                  {item.warning && (
                    <span className="px-2 py-1 text-xs font-medium text-amber-700 bg-amber-100 dark:text-amber-300 dark:bg-amber-900/40 rounded-full">
                      Action needed
                    </span>
                  )}
                  <ChevronRightIcon className="w-5 h-5 text-gray-400 dark:text-slate-500" />
                </Link>
              ))}

              { }
              <div className="flex items-center justify-between py-3 border-b border-gray-100 dark:border-slate-800">
                <span className="font-medium text-gray-900 dark:text-slate-100">Theme</span>
                <ThemeToggle />
              </div>

              { }
              <button
                onClick={() => {

                  window.location.href = '/api/auth/logout'
                }}
                className="flex items-center gap-4 py-4 w-full text-red-500"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                </svg>
                <span className="flex-1 font-medium text-left">Log Out</span>
              </button>
            </div>
          </div>
        </>
      )}

      { }
      <div className="h-16 lg:hidden" />
    </>
  )
}

function HomeIcon({ className, filled }: { className?: string; filled?: boolean }) {
  return (
    <svg className={className} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={filled ? 0 : 2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
    </svg>
  )
}

function AccountsIcon({ className, filled }: { className?: string; filled?: boolean }) {
  return (
    <svg className={className} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={filled ? 0 : 2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
    </svg>
  )
}

function PayoutsIcon({ className, filled }: { className?: string; filled?: boolean }) {
  return (
    <svg className={className} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={filled ? 0 : 2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  )
}

function StatsIcon({ className, filled }: { className?: string; filled?: boolean }) {
  return (
    <svg className={className} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={filled ? 0 : 2} d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z" />
    </svg>
  )
}

function MoreIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  )
}

function ChevronRightIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
    </svg>
  )
}
