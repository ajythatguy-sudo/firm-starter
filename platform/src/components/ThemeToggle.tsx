'use client'

import { useTheme, type ThemeMode } from '@/lib/useTheme'

export default function ThemeToggle({ className }: { className?: string }) {
  const { mode, resolved, setTheme } = useTheme()

  const nextMode: ThemeMode =
    mode === 'light' ? 'dark' : mode === 'dark' ? 'system' : 'light'
  const label =
    mode === 'light' ? 'Light' : mode === 'dark' ? 'Dark' : 'System'

  return (
    <button
      type="button"
      onClick={() => setTheme(nextMode)}
      className={`inline-flex items-center gap-2 px-3 py-2 min-h-[40px] rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 transition-colors ${className ?? ''}`}
      aria-label={`Theme: ${label}. Click to switch to ${nextMode}.`}
      title={`Theme: ${label}`}
    >
      {mode === 'system' ? (

        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="9" strokeWidth={2} />
          <path strokeWidth={2} strokeLinecap="round" d="M12 3v18" />
          <path fill="currentColor" d="M12 3a9 9 0 010 18z" />
        </svg>
      ) : resolved === 'dark' ? (

        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
        </svg>
      ) : (

        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364-6.364l-.707.707M6.343 17.657l-.707.707m12.728 0l-.707-.707M6.343 6.343l-.707-.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
        </svg>
      )}
      <span className="text-xs">{label}</span>
    </button>
  )
}
