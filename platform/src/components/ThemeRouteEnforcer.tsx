'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { isDarkAllowedPath } from '@/lib/useTheme'

export default function ThemeRouteEnforcer() {
  const pathname = usePathname()

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    if (!isDarkAllowedPath(pathname)) {
      root.classList.remove('dark')
      root.style.colorScheme = 'light'
      return
    }

    try {
      const stored = window.localStorage.getItem('pilot-theme') || 'system'
      const wantDark = stored === 'dark'
        || (stored === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
      if (wantDark) {
        root.classList.add('dark')
        root.style.colorScheme = 'dark'
      } else {
        root.classList.remove('dark')
        root.style.colorScheme = 'light'
      }
    } catch {   }
  }, [pathname])

  return null
}
