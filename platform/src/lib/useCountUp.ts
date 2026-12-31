'use client'

import { useEffect, useRef, useState } from 'react'

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3)

export function useCountUp(target: number, duration = 900): number {
  const safeTarget = Number.isFinite(target) ? target : 0

  const [value, setValue] = useState(safeTarget)
  const fromRef = useRef(safeTarget)
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof requestAnimationFrame === 'undefined') return
    if (prefersReducedMotion()) {
      setValue(safeTarget)
      fromRef.current = safeTarget
      return
    }

    const from = fromRef.current
    const delta = safeTarget - from
    if (delta === 0) {
      setValue(safeTarget)
      return
    }

    const start = performance.now()
    const tick = (now: number) => {
      const elapsed = now - start
      const t = Math.min(1, elapsed / duration)
      const eased = easeOutCubic(t)
      setValue(from + delta * eased)
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick)
      } else {
        fromRef.current = safeTarget
      }
    }
    rafRef.current = requestAnimationFrame(tick)

    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
      fromRef.current = safeTarget
    }
  }, [safeTarget, duration])

  return value
}

export function useMountReveal(target: number): number {

  const [value, setValue] = useState(target)

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (prefersReducedMotion()) {
      setValue(target)
      return
    }

    setValue(0)

    const id = requestAnimationFrame(() =>
      requestAnimationFrame(() => setValue(target)),
    )
    return () => cancelAnimationFrame(id)

  }, [target])

  return value
}
