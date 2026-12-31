'use client'

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react'

declare global {
  interface Window {
    turnstile?: {
      ready: (cb: () => void) => void
      render: (el: HTMLElement, opts: Record<string, unknown>) => string
      execute: (id: string) => void
      remove: (id: string) => void
      reset: (id: string) => void
      getResponse: (id: string) => string | undefined
    }
  }
}

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const SOLVE_TIMEOUT_MS = 20000
const RETRY_TIMEOUT_MS = 12000

export interface TurnstileHandle {

  getToken: () => Promise<string | null>
}

export const TurnstileWidget = forwardRef<TurnstileHandle, { onToken?: (t: string | null) => void }>(
  function TurnstileWidget({ onToken }, ref) {
    const containerRef = useRef<HTMLDivElement>(null)
    const widgetIdRef = useRef<string | null>(null)
    const tokenRef = useRef<string | null>(null)
    const pendingResolve = useRef<((t: string | null) => void) | null>(null)

    const prewarm = useCallback(() => {
      const t = window.turnstile
      const id = widgetIdRef.current
      if (!t || !id) return
      try { t.execute(id) } catch {   }
    }, [])

    useEffect(() => {
      if (!SITE_KEY) return
      let cancelled = false

      const renderWidget = () => {
        if (cancelled || !containerRef.current || !window.turnstile || widgetIdRef.current) return
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: SITE_KEY,
          appearance: 'interaction-only',
          execution: 'execute',
          retry: 'auto',
          'refresh-expired': 'auto',
          callback: (token: string) => {
            tokenRef.current = token
            onToken?.(token)
            if (pendingResolve.current) { pendingResolve.current(token); pendingResolve.current = null }
          },
          'error-callback': () => {
            tokenRef.current = null
            onToken?.(null)
            if (pendingResolve.current) { pendingResolve.current(null); pendingResolve.current = null }
          },
          'expired-callback': () => {

            tokenRef.current = null
            onToken?.(null)
            prewarm()
          },
          'timeout-callback': () => {
            if (pendingResolve.current) { pendingResolve.current(null); pendingResolve.current = null }
          },
        })

        prewarm()
      }

      const ready = () => window.turnstile?.ready(renderWidget)
      if (window.turnstile) {
        ready()
      } else {
        let script = document.querySelector<HTMLScriptElement>('script[data-turnstile]')
        if (!script) {
          script = document.createElement('script')
          script.src = SCRIPT_SRC

          script.async = false
          script.defer = false
          script.setAttribute('data-turnstile', '1')
          document.head.appendChild(script)
        }
        script.addEventListener('load', ready)
      }

      return () => {
        cancelled = true
        if (widgetIdRef.current && window.turnstile) {
          try { window.turnstile.remove(widgetIdRef.current) } catch {   }
          widgetIdRef.current = null
        }
      }
    }, [onToken, prewarm])

    useImperativeHandle(ref, () => ({
      getToken: () =>
        new Promise<string | null>((resolve) => {
          const t = window.turnstile
          const id = widgetIdRef.current
          if (!SITE_KEY || !t || !id) { resolve(null); return }

          const ready = tokenRef.current || (() => { try { return t.getResponse(id) || null } catch { return null } })()
          if (ready) {
            tokenRef.current = null
            resolve(ready)
            try { t.reset(id) } catch {   }
            prewarm()
            return
          }

          let done = false
          let retried = false
          let timer: ReturnType<typeof setTimeout> | null = null

          const finish = (val: string | null) => {
            if (done) return
            done = true
            if (timer) clearTimeout(timer)
            pendingResolve.current = null
            resolve(val)

            try { t.reset(id) } catch {   }
            prewarm()
          }

          const onTimeout = () => {
            if (done) return
            const cur = (() => { try { return t.getResponse(id) || null } catch { return null } })()
            if (cur) { finish(cur); return }
            if (!retried) {
              retried = true
              try { t.reset(id) } catch {   }
              try { t.execute(id) } catch { finish(null); return }
              timer = setTimeout(onTimeout, RETRY_TIMEOUT_MS)
            } else {
              finish(null)
            }
          }

          pendingResolve.current = (token) => finish(token)
          try { t.execute(id) } catch { finish(null); return }
          timer = setTimeout(onTimeout, SOLVE_TIMEOUT_MS)
        }),
    }), [prewarm])

    if (!SITE_KEY) return null
    return <div ref={containerRef} className="cf-turnstile-container" />
  },
)
