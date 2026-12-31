'use client'

import { useEffect, useState, useCallback } from 'react'

const STORAGE_KEY = 'pilot-dashboard-account-id'

export function useDashboardAccount(): [string | null, (id: string | null) => void] {
  const [storedId, setStoredIdState] = useState<string | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const v = window.localStorage.getItem(STORAGE_KEY)
      if (v) setStoredIdState(v)
    } catch {

    }
  }, [])

  const setStoredId = useCallback((id: string | null) => {
    setStoredIdState(id)
    if (typeof window === 'undefined') return
    try {
      if (id) window.localStorage.setItem(STORAGE_KEY, id)
      else window.localStorage.removeItem(STORAGE_KEY)
    } catch {

    }
  }, [])

  return [storedId, setStoredId]
}
