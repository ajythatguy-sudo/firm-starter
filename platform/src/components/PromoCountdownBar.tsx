'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { ACTIVE_PROMO } from '@/lib/promo'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`)

function remaining(endsAtIso: string | undefined): { d: number; h: number; m: number; s: number } | null {
  if (!endsAtIso) return null
  const end = new Date(endsAtIso).getTime()
  if (!Number.isFinite(end)) return null
  const diff = end - Date.now()
  if (diff <= 0) return null
  const s = Math.floor(diff / 1000)
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 }
}

export default function PromoCountdownBar() {
  const pathname = usePathname()
  const endsAt = (ACTIVE_PROMO as { endsAt?: string }).endsAt
  const eventLabel = (ACTIVE_PROMO as { eventLabel?: string }).eventLabel

  const [left, setLeft] = useState<ReturnType<typeof remaining>>(null)
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
    setLeft(remaining(endsAt))
    const id = setInterval(() => setLeft(remaining(endsAt)), 1000)
    return () => clearInterval(id)
  }, [endsAt])

  if (SALES_DISABLED || !ACTIVE_PROMO.live) return null
  if (pathname?.startsWith('/dashboard') || pathname?.startsWith('/admin') || pathname?.startsWith('/v4-dashboard')) return null

  if (mounted && endsAt && !left) return null

  const countdown = left
    ? (left.d > 0 ? `${left.d}d ` : '') + `${pad(left.h)}h ${pad(left.m)}m ${pad(left.s)}s`
    : null

  return (
    <div className="relative z-[60] w-full bg-gradient-to-r from-red-700 via-red-600 to-red-700 text-white text-center py-2.5 px-4 text-sm font-semibold tracking-wide shadow-lg whitespace-nowrap overflow-hidden">
      <span className="hidden sm:inline">{ACTIVE_PROMO.label} — code </span>
      <span className="sm:hidden">{ACTIVE_PROMO.shortLabel} </span>
      <span className="bg-white/20 px-2 py-0.5 rounded font-mono font-bold mx-1 tracking-wider">{ACTIVE_PROMO.code}</span>
      {countdown && (
        <>
          <span className="hidden sm:inline"> · ends in </span>
          <span className="sm:hidden"> · </span>
          <span className="font-mono font-bold tabular-nums">{countdown}</span>
          {eventLabel && <span className="hidden md:inline text-white/85 font-normal"> {eventLabel}</span>}
        </>
      )}
    </div>
  )
}
