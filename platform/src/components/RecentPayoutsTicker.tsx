'use client'

import { useEffect, useRef, useState } from 'react'

interface TickerPayout {
  id: string
  displayName: string
  amount: number
  approvedAt: string
  isSelf: boolean
}

function relativeTime(iso: string): string {
  const t = new Date(iso).getTime()
  if (!t || Number.isNaN(t)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000))
  if (diffSec < 60) return 'just now'
  const min = Math.floor(diffSec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const day = Math.floor(hr / 24)
  if (day < 7) return `${day}d ago`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export default function RecentPayoutsTicker() {
  const [payouts, setPayouts] = useState<TickerPayout[]>([])
  const [loaded, setLoaded] = useState(false)
  const [, setTick] = useState(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    let pollId: ReturnType<typeof setInterval> | null = null
    let tickId: ReturnType<typeof setInterval> | null = null

    const fetchData = async () => {
      try {

        const res = await fetch('/api/recent-payouts-ticker')
        if (!res.ok || cancelled) return
        const data = await res.json()
        if (!cancelled && mountedRef.current) {
          setPayouts(Array.isArray(data?.payouts) ? data.payouts : [])
          setLoaded(true)
        }
      } catch {
        if (!cancelled && mountedRef.current) setLoaded(true)
      }
    }

    const start = () => {
      if (pollId || tickId) return
      pollId = setInterval(fetchData, 60_000)
      tickId = setInterval(() => mountedRef.current && setTick(n => n + 1), 30_000)
    }
    const stop = () => {
      if (pollId) { clearInterval(pollId); pollId = null }
      if (tickId) { clearInterval(tickId); tickId = null }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { fetchData(); start() }
      else stop()
    }

    fetchData()
    if (typeof document === 'undefined' || document.visibilityState === 'visible') start()
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelled = true
      mountedRef.current = false
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  if (!loaded || payouts.length === 0) return null

  const looped = [...payouts, ...payouts]

  return (
    <section
      aria-label="Recently approved payouts"
      className="relative w-full overflow-hidden border-y border-black/10 bg-white/80 backdrop-blur"
    >
      <div className="payouts-ticker-track flex items-center gap-8 py-3 sm:py-3.5 whitespace-nowrap will-change-transform">
        {looped.map((p, i) => (
          <div
            key={`${p.id}-${i}`}
            className={[
              'inline-flex items-center gap-2 sm:gap-2.5 px-3 sm:px-4 py-1.5 rounded-full text-[13px] sm:text-sm font-medium shrink-0',
              p.isSelf
                ? 'bg-[#DC143C]/10 text-[#0F172A] ring-1 ring-[#DC143C]/30'
                : 'bg-transparent text-[#0F172A]/85',
            ].join(' ')}
          >
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="absolute inset-0 rounded-full bg-emerald-500 animate-ping opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            <span className="font-semibold">
              {p.displayName}
              {p.isSelf && <span className="ml-1 text-[#DC143C]">(you)</span>}
            </span>
            <span className="text-black/30">·</span>
            <span className="font-bold text-emerald-700">
              ${p.amount.toLocaleString()}
            </span>
            <span className="text-black/30">·</span>
            <span className="text-black/55 tabular-nums">{relativeTime(p.approvedAt)}</span>
          </div>
        ))}
      </div>

      {
 }
      <p className="text-center text-[10px] sm:text-[11px] text-black/45 px-4 pb-2 leading-snug">
        Results not typical. Most evaluation accounts do not pass.
      </p>

      {

 }
      <div className="pointer-events-none absolute inset-y-0 left-0 w-8 sm:w-16 bg-gradient-to-r from-white to-transparent" />
      <div className="pointer-events-none absolute inset-y-0 right-0 w-8 sm:w-16 bg-gradient-to-l from-white to-transparent" />

      <style jsx>{`
        @keyframes payouts-ticker-scroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        .payouts-ticker-track {
          /* Speed scales with item count — punchier loop (~25-45s per
             cycle) so the ticker reads as live activity, not background
             decoration. */
          animation: payouts-ticker-scroll ${Math.max(18, payouts.length * 1.2)}s linear infinite;
        }
        @media (hover: hover) {
          section:hover .payouts-ticker-track {
            animation-play-state: paused;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .payouts-ticker-track {
            animation: none;
            overflow-x: auto;
          }
        }
      `}</style>
    </section>
  )
}
