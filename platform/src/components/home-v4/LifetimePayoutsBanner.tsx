'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useRef, useState } from 'react'

export default function LifetimePayoutsBanner({ value }: { value: number }) {
  const [display, setDisplay] = useState(0)
  const headRef = useRef<HTMLDivElement>(null)
  const started = useRef(false)

  useEffect(() => {
    const target = Number(value) || 0
    const el = headRef.current
    if (!el || target <= 0) { setDisplay(target); return }

    const run = () => {
      if (started.current) return
      started.current = true
      const durationMs = 1600
      const t0 = performance.now()
      const tick = (t: number) => {
        const p = Math.min(1, (t - t0) / durationMs)
        const eased = 1 - Math.pow(1 - p, 3)
        setDisplay(Math.round(target * eased))
        if (p < 1) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setDisplay(target)
      return
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) { run(); io.disconnect() }
    }, { threshold: 0.4 })
    io.observe(el)
    return () => io.disconnect()
  }, [value])

  const formatted = `$${display.toLocaleString('en-US')}`

  return (
    <section className="hv4-section hv4-payouts" aria-label="Lifetime payouts">
      <div className="hv4-section-head" ref={headRef}>
        <span className="hv4-eyebrow-pill">Lifetime payouts</span>
        <h2 className="hv4-section-title hv4-payouts-figure">
          <span className="hv3-gradient-text">{formatted}</span>
        </h2>
        <p className="hv4-section-sub">Paid to funded {BRAND.name} traders — and counting.</p>
      </div>
    </section>
  )
}
