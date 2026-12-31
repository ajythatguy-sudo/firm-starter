'use client'

import { useEffect, useState } from 'react'

const STORAGE_KEY = 'pilot-cookie-consent'

type Grant = 'granted' | 'denied'

interface ConsentChoice {
  ad: Grant
  analytics: Grant
}

function applyConsent(choice: ConsentChoice) {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(choice))
      ;(window as any).__pilotConsent = { ad: choice.ad, analytics: choice.analytics }
      window.dispatchEvent(new Event('consent-changed'))
    }
  } catch {

  }

  if (typeof window !== 'undefined' && typeof (window as any).gtag === 'function') {
    ;(window as any).gtag('consent', 'update', {
      ad_storage: choice.ad,
      ad_user_data: choice.ad,
      ad_personalization: choice.ad,
      analytics_storage: choice.analytics,
    })
  }

  if (typeof window !== 'undefined' && typeof (window as any).fbq === 'function') {
    ;(window as any).fbq('consent', choice.ad === 'granted' ? 'grant' : 'revoke')
  }
}

function readStoredChoice(): ConsentChoice | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const ad: Grant = parsed?.ad === 'granted' ? 'granted' : 'denied'
    const analytics: Grant = parsed?.analytics === 'granted' ? 'granted' : 'denied'
    return { ad, analytics }
  } catch {
    return null
  }
}

export default function CookieConsent() {
  const [visible, setVisible] = useState(false)
  const [showPrefs, setShowPrefs] = useState(false)

  const [adOn, setAdOn] = useState(false)
  const [analyticsOn, setAnalyticsOn] = useState(false)

  useEffect(() => {
    const stored = readStoredChoice()
    if (stored) {

      applyConsent(stored)
      setAdOn(stored.ad === 'granted')
      setAnalyticsOn(stored.analytics === 'granted')
      return
    }

    if (
      typeof navigator !== 'undefined' &&
      (navigator as any).globalPrivacyControl === true
    ) {
      applyConsent({ ad: 'denied', analytics: 'denied' })
      setAdOn(false)
      setAnalyticsOn(false)
      return
    }

    setVisible(true)
  }, [])

  const close = (choice: ConsentChoice) => {
    applyConsent(choice)
    setVisible(false)
  }

  const onAccept = () => close({ ad: 'granted', analytics: 'granted' })

  const onDismiss = () => close({ ad: 'denied', analytics: 'denied' })

  const onSavePrefs = () =>
    close({
      ad: adOn ? 'granted' : 'denied',
      analytics: analyticsOn ? 'granted' : 'denied',
    })

  if (!visible) return null

  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 px-3 sm:px-4 pb-3 sm:pb-4 animate-slide-up">
      <div className="glass-strong max-w-3xl mx-auto rounded-2xl p-4 sm:p-5 text-[#0F172A] dark:text-slate-100 relative">
        <button
          onClick={onDismiss}
          aria-label="Dismiss"
          className="absolute top-3 right-3 text-black/40 hover:text-black/70 dark:text-white/50 dark:hover:text-white/80 transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        <p className="text-sm leading-relaxed text-black/75 dark:text-white/80 pr-6">
          We use cookies to improve your experience and to measure and personalize ads. By continuing you agree to our use of cookies.
        </p>

        {showPrefs && (
          <div className="mt-4 space-y-2.5 border-t border-black/10 dark:border-white/15 pt-4">
            <ToggleRow label="Necessary cookies" desc="Required for the site to function. Always on." checked disabled />
            <ToggleRow
              label="Advertising cookies"
              desc="Used to measure and personalize ads."
              checked={adOn}
              onChange={setAdOn}
            />
            <ToggleRow
              label="Analytics cookies"
              desc="Help us understand how the site is used."
              checked={analyticsOn}
              onChange={setAnalyticsOn}
            />
          </div>
        )}

        <div className="mt-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
          {showPrefs ? (
            <button
              onClick={onSavePrefs}
              className="order-1 inline-flex items-center justify-center bg-gradient-to-r from-red-500 to-red-700 text-white font-bold text-sm px-5 py-2.5 rounded-xl shadow-lg shadow-red-600/30 hover:scale-[1.02] transition-transform"
            >
              Save preferences
            </button>
          ) : (
            <button
              onClick={onAccept}
              className="order-1 inline-flex items-center justify-center bg-gradient-to-r from-red-500 to-red-700 text-white font-bold text-sm px-5 py-2.5 rounded-xl shadow-lg shadow-red-600/30 hover:scale-[1.02] transition-transform"
            >
              Accept
            </button>
          )}
          <button
            onClick={() => setShowPrefs((v) => !v)}
            className="order-2 inline-flex items-center justify-center text-sm font-semibold text-black/60 hover:text-black/90 dark:text-white/70 dark:hover:text-white/95 transition-colors px-2 py-2.5"
          >
            {showPrefs ? 'Hide preferences' : 'Manage preferences'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ToggleRow({
  label,
  desc,
  checked,
  disabled,
  onChange,
}: {
  label: string
  desc: string
  checked: boolean
  disabled?: boolean
  onChange?: (v: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <div className="text-sm font-semibold text-black/85 dark:text-white/90">{label}</div>
        <div className="text-xs text-black/55 dark:text-white/60">{desc}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => !disabled && onChange && onChange(!checked)}
        className={[
          'shrink-0 mt-0.5 relative inline-flex h-6 w-11 items-center rounded-full transition-colors',
          checked ? 'bg-[#DC143C]' : 'bg-black/20',
          disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
        ].join(' ')}
      >
        <span
          className={[
            'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-6' : 'translate-x-1',
          ].join(' ')}
        />
      </button>
    </div>
  )
}
