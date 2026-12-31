'use client'

import { createContext, useContext } from 'react'

export type V4Mode = 'demo' | 'live'

const V4ModeContext = createContext<V4Mode>('demo')

export function V4ModeProvider({ mode, children }: { mode: V4Mode; children: React.ReactNode }) {
  return <V4ModeContext.Provider value={mode}>{children}</V4ModeContext.Provider>
}

export function useV4Mode(): V4Mode {
  return useContext(V4ModeContext)
}

export function useIsLive(): boolean {
  return useContext(V4ModeContext) === 'live'
}
