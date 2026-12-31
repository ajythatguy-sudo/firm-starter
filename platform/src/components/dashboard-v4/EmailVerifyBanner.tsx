'use client'

import { useRef, useState } from 'react'

interface Props {

  email?: string

  onVerified: () => void
}

function maskEmail(email: string): string {
  return email.replace(/^(.{1,2})(.*)(@.*)$/, (_m, a: string, b: string, c: string) =>
    a + '*'.repeat(Math.min(b.length, 5)) + c,
  )
}

export default function EmailVerifyBanner({ email, onVerified }: Props) {
  const [code, setCode] = useState(['', '', '', '', '', ''])
  const [verifying, setVerifying] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [done, setDone] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])

  const tickCooldown = (seconds: number) => {
    setCooldown(seconds)
    const timer = setInterval(() => {
      setCooldown((c) => {
        if (c <= 1) {
          clearInterval(timer)
          return 0
        }
        return c - 1
      })
    }, 1000)
  }

  const submit = async (codeStr?: string) => {
    const finalCode = codeStr || code.join('')
    if (finalCode.length !== 6 || verifying) return
    setVerifying(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: finalCode }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Verification failed')

      setDone(true)
      setTimeout(onVerified, 1200)
    } catch (err: any) {
      setError(err?.message || 'Verification failed')
      setCode(['', '', '', '', '', ''])
      inputRefs.current[0]?.focus()
    } finally {
      setVerifying(false)
    }
  }

  const sendCode = async () => {
    if (sending || cooldown > 0) return
    setSending(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch('/api/auth/send-verification', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to send code')
      setNotice(`Code sent to ${data.email || (email ? maskEmail(email) : 'your email')}. It expires in 15 minutes.`)
      tickCooldown(30)
      inputRefs.current[0]?.focus()
    } catch (err: any) {
      setError(err?.message || 'Failed to send code')
    } finally {
      setSending(false)
    }
  }

  const handleChange = (index: number, value: string) => {
    if (value && !/^\d$/.test(value)) return
    const next = [...code]
    next[index] = value
    setCode(next)
    if (value && index < 5) inputRefs.current[index + 1]?.focus()
    if (value && index === 5 && next.every((d) => d !== '')) submit(next.join(''))
  }

  const handleKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !code[index] && index > 0) inputRefs.current[index - 1]?.focus()
  }

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6)
    if (pasted.length === 6) {
      setCode(pasted.split(''))
      inputRefs.current[5]?.focus()
      submit(pasted)
    }
  }

  if (done) {
    return (
      <div className="rounded-xl border border-emerald-300 bg-gradient-to-br from-emerald-50 to-teal-50 dark:border-emerald-700/50 dark:from-emerald-950/30 dark:to-teal-950/30 p-4 sm:p-5 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-900/50 flex items-center justify-center flex-shrink-0">
            <svg className="w-4 h-4 text-emerald-700 dark:text-emerald-300" fill="none" viewBox="0 0 24 24" strokeWidth={2.2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
            </svg>
          </div>
          <p className="font-semibold text-emerald-900 dark:text-emerald-200 text-sm">Email verified — you&apos;re all set.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-red-300 bg-gradient-to-br from-red-50 to-rose-50 dark:border-red-700/50 dark:from-red-950/30 dark:to-rose-950/30 p-4 sm:p-5 mb-5">
      <div className="flex items-start gap-3">
        <div className="w-8 h-8 rounded-full bg-red-100 dark:bg-red-900/50 flex items-center justify-center flex-shrink-0">
          <svg className="w-4 h-4 text-red-700 dark:text-red-300" fill="none" viewBox="0 0 24 24" strokeWidth={2.2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
          </svg>
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-red-900 dark:text-red-200 text-sm">Verify your email</p>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
            Enter the 6-digit code we sent to{' '}
            <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
              {email ? maskEmail(email) : 'your email'}
            </span>
            . Didn&apos;t get it? Check spam, or send a new one below.
          </p>

          <div className="flex flex-wrap gap-2 mt-3" onPaste={handlePaste}>
            {code.map((digit, i) => (
              <input
                key={i}
                ref={(el) => { inputRefs.current[i] = el }}
                type="text"
                inputMode="numeric"
                autoComplete={i === 0 ? 'one-time-code' : 'off'}
                maxLength={1}
                value={digit}
                onChange={(e) => handleChange(i, e.target.value)}
                onKeyDown={(e) => handleKeyDown(i, e)}
                disabled={verifying}
                aria-label={`Verification code digit ${i + 1}`}
                className="w-10 h-12 text-center text-lg font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-red-500 disabled:opacity-50"
              />
            ))}
          </div>

          <div className="flex flex-wrap gap-2 mt-3">
            <button
              type="button"
              onClick={() => submit()}
              disabled={verifying || code.some((d) => d === '')}
              className="inline-flex items-center px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
            >
              {verifying ? 'Verifying…' : 'Verify email'}
            </button>
            <button
              type="button"
              onClick={sendCode}
              disabled={sending || cooldown > 0}
              className="inline-flex items-center px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
            >
              {sending ? 'Sending…' : cooldown > 0 ? `Resend in ${cooldown}s` : 'Send a new code'}
            </button>
          </div>

          {error && <p className="text-xs text-red-600 dark:text-red-400 mt-2">{error}</p>}
          {notice && <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-2">{notice}</p>}
        </div>
      </div>
    </div>
  )
}
