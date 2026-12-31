'use client'

import { useEffect, useState, useCallback } from 'react'

export type ThemeMode = 'light' | 'dark' | 'system'

const STORAGE_KEY = 'pilot-theme'

export function isDarkAllowedPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false
  return pathname.startsWith('/dashboard') || pathname.startsWith('/admin')
}

function resolveResolved(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyResolved(resolved: 'light' | 'dark') {
  if (typeof document === 'undefined') return
  const root = document.documentElement

  const path = typeof window !== 'undefined' ? window.location.pathname : ''
  const effective: 'light' | 'dark' = isDarkAllowedPath(path) ? resolved : 'light'
  if (effective === 'dark') root.classList.add('dark')
  else root.classList.remove('dark')
  root.style.colorScheme = effective
}

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>('system')
  const [resolved, setResolved] = useState<'light' | 'dark'>('light')

  useEffect(() => {
    const stored = (typeof window !== 'undefined'
      ? (window.localStorage.getItem(STORAGE_KEY) as ThemeMode | null)
      : null) || 'system'
    setMode(stored)
    const r = resolveResolved(stored)
    setResolved(r)
    applyResolved(r)
  }, [])

  useEffect(() => {
    const r = resolveResolved(mode)
    setResolved(r)
    applyResolved(r)
    if (mode !== 'system' || typeof window === 'undefined') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      const next = mq.matches ? 'dark' : 'light'
      setResolved(next)
      applyResolved(next)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [mode])

  const setTheme = useCallback((next: ThemeMode) => {
    setMode(next)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, next)
    }
  }, [])

  return { mode, resolved, setTheme }
}
