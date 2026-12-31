'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'

const FBC_MAX_AGE_SECONDS = 90 * 24 * 60 * 60

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie.match(
    new RegExp('(?:^|; )' + name.replace(/([.$?*|{}()[\]\\/+^])/g, '\\$1') + '=([^;]*)'),
  )
  return match ? decodeURIComponent(match[1]) : null
}

function rootCookieDomain(): string | null {
  if (typeof window === 'undefined') return null
  const host = window.location.hostname

  if (host === 'localhost' || /^[0-9.]+$/.test(host) || !host.includes('.')) return null
  const parts = host.split('.')

  const root = parts.slice(-2).join('.')

  if (root === 'vercel.app') return null
  return '.' + root
}

function writeCookie(name: string, value: string, maxAgeSeconds: number) {
  if (typeof document === 'undefined') return
  const domain = rootCookieDomain()
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  const domainAttr = domain ? `; Domain=${domain}` : ''
  document.cookie =
    `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}` +
    `${domainAttr}; SameSite=Lax${secure}`
}

export default function MetaClickIdCapture() {
  const pathname = usePathname()

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {

      const consent = (window as any).__pilotConsent
      if (consent?.ad !== 'granted') return

      const existingFbc = readCookie('_fbc')
      if (!existingFbc) {
        const fbclid = new URLSearchParams(window.location.search).get('fbclid')
        if (fbclid) {
          writeCookie('_fbc', `fb.1.${Date.now()}.${fbclid}`, FBC_MAX_AGE_SECONDS)
        }
      }

      const existingFbp = readCookie('_fbp')
      if (existingFbp && rootCookieDomain()) {
        writeCookie('_fbp', existingFbp, FBC_MAX_AGE_SECONDS)
      }
    } catch {

    }
  }, [pathname])

  return null
}
