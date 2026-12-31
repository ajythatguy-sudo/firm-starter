'use client'

import { useEffect, useRef, useState } from 'react'

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

export interface UseRevealOptions {

  threshold?: number

  rootMargin?: string

  once?: boolean
}

export function useReveal<T extends HTMLElement = HTMLDivElement>(
  opts: UseRevealOptions = {},
) {
  const { threshold = 0.12, rootMargin = '0px 0px 12% 0px', once = true } = opts
  const ref = useRef<T | null>(null)

  const [shown, setShown] = useState(false)

  const doneRef = useRef(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (doneRef.current) {
      setShown(true)
      return
    }

    if (
      prefersReducedMotion() ||
      typeof IntersectionObserver === 'undefined'
    ) {
      setShown(true)
      doneRef.current = true
      return
    }

    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setShown(true)
            if (once) {

              doneRef.current = true
              io.unobserve(entry.target)
            }
          } else if (!once && !doneRef.current) {
            setShown(false)
          }
        }
      },
      { threshold, rootMargin },
    )

    io.observe(el)
    return () => io.disconnect()
  }, [threshold, rootMargin, once])

  return { ref, shown }
}
