'use client'

import { usePathname } from 'next/navigation'
import { useEffect } from 'react'

export default function MetaPixelPageView() {
  const pathname = usePathname()

  useEffect(() => {

    if ((window as any).__fbq_initial_fired) {
      if ((window as any).fbq) {
        (window as any).fbq('track', 'PageView')
      }
    } else {
      (window as any).__fbq_initial_fired = true
    }
  }, [pathname])

  return null
}
