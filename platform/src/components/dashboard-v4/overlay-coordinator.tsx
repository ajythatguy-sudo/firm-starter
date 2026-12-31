'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export const OVERLAY_PRIORITY = {

  TERMS_UPDATE: 400,

  ACCOUNT_AGREEMENT: 300,

  ACTIVATION: 200,

  PAYOUT_TOS: 100,
} as const

export type OverlayName = keyof typeof OVERLAY_PRIORITY

type CoordinatorValue = {
  active: OverlayName | null
  request: (name: OverlayName) => void
  release: (name: OverlayName) => void
}

const OverlayCoordinatorContext = createContext<CoordinatorValue | null>(null)

export function OverlayCoordinatorProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<ReadonlySet<OverlayName>>(() => new Set())

  const request = useCallback((name: OverlayName) => {
    setPending(prev => {
      if (prev.has(name)) return prev
      const next = new Set(prev)
      next.add(name)
      return next
    })
  }, [])

  const release = useCallback((name: OverlayName) => {
    setPending(prev => {
      if (!prev.has(name)) return prev
      const next = new Set(prev)
      next.delete(name)
      return next
    })
  }, [])

  const active = useMemo<OverlayName | null>(() => {
    let winner: OverlayName | null = null
    let best = -1

    const names = Object.keys(OVERLAY_PRIORITY) as OverlayName[]
    for (const name of names) {
      if (!pending.has(name)) continue
      const p = OVERLAY_PRIORITY[name]
      if (p > best) { best = p; winner = name }
    }
    return winner
  }, [pending])

  const value = useMemo(() => ({ active, request, release }), [active, request, release])

  return (
    <OverlayCoordinatorContext.Provider value={value}>
      {children}
    </OverlayCoordinatorContext.Provider>
  )
}

export function useOverlaySlot(name: OverlayName, wantsToShow: boolean): boolean {
  const ctx = useContext(OverlayCoordinatorContext)

  useEffect(() => {
    if (!ctx) return
    if (wantsToShow) ctx.request(name)
    else ctx.release(name)

    return () => ctx.release(name)
  }, [ctx, name, wantsToShow])

  if (!ctx) return wantsToShow

  return wantsToShow && ctx.active === name
}
