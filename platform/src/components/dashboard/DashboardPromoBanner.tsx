'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { ACTIVE_PROMO } from '@/lib/promo'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

const DISMISS_KEY = `pilot-promo-dismissed:${ACTIVE_PROMO.code}`

export default function DashboardPromoBanner() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (SALES_DISABLED || !ACTIVE_PROMO.live) return
    try {
      if (localStorage.getItem(DISMISS_KEY) !== '1') setVisible(true)
    } catch {

      setVisible(true)
    }
  }, [])

  if (SALES_DISABLED || !ACTIVE_PROMO.live || !visible) return null

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, '1')
    } catch {

    }
    setVisible(false)
  }

  return (
    <div className="mb-6 relative overflow-hidden rounded-xl bg-gradient-to-r from-red-700 via-red-600 to-red-700 text-white shadow-lg">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 pr-11">
        <span className="font-semibold tracking-wide">{ACTIVE_PROMO.label}</span>
        <span className="inline-flex items-center gap-2 text-sm text-white/90">
          <span className="hidden sm:inline">— use code</span>
          <span className="sm:hidden">code</span>
          <span className="bg-white/20 px-2 py-0.5 rounded font-mono font-bold tracking-wider">
            {ACTIVE_PROMO.code}
          </span>
          <span>at checkout</span>
        </span>
        <Link
          href={`/accounts?ref=${ACTIVE_PROMO.code}`}
          className="ml-auto inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-3 py-1.5 text-sm font-semibold transition-colors"
        >
          Browse accounts
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </Link>
      </div>
      <button
        onClick={dismiss}
        aria-label="Dismiss promo banner"
        className="absolute top-2.5 right-2.5 text-white/70 hover:text-white transition-colors"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  )
}
