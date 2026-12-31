'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

export default function VerifyEmailPage() {
  const router = useRouter()
  const [code, setCode] = useState(['', '', '', '', '', ''])
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [maskedEmail, setMaskedEmail] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [alreadyVerified, setAlreadyVerified] = useState(false)
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])

  useEffect(() => {
    fetchEmail()

  }, [])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setTimeout(() => setCooldown(c => c - 1), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])

  const fetchEmail = async () => {
    try {
      const res = await fetch('/api/auth/me')
      if (!res.ok) {
        router.push('/login')
        return
      }
      const data = await res.json()
      const email = data.user?.email || ''
      setMaskedEmail(email.replace(/^(.{1,2})(.*)(@.*)$/, (_: string, a: string, b: string, c: string) => a + '*'.repeat(Math.min(b.length, 5)) + c))

      if (data.user?.emailVerified) {
        setAlreadyVerified(true)
        setTimeout(() => router.push('/dashboard'), 1500)
      }
    } catch {
      router.push('/login')
    }
  }

  const sendCode = async () => {
    setSending(true)
    setError('')
    try {
      const res = await fetch('/api/auth/send-verification', { method: 'POST' })
      const data = await res.json()

      if (!res.ok) {
        if (res.status === 401) {
          router.push('/login')
          return
        }
        throw new Error(data.error || 'Failed to send code')
      }

      if (data.email) setMaskedEmail(data.email)
      setSuccess('Verification code sent! Check your email.')
      setCooldown(30)
      setTimeout(() => setSuccess(''), 5000)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setSending(false)
    }
  }

  const handleChange = (index: number, value: string) => {

    if (value && !/^\d$/.test(value)) return

    const newCode = [...code]
    newCode[index] = value
    setCode(newCode)

    if (value && index < 5) {
      inputRefs.current[index + 1]?.focus()
    }

    if (value && index === 5 && newCode.every(d => d !== '')) {
      handleSubmit(newCode.join(''))
    }
  }

  const handleKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !code[index] && index > 0) {
      inputRefs.current[index - 1]?.focus()
    }
  }

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6)
    if (pasted.length === 6) {
      const newCode = pasted.split('')
      setCode(newCode)
      inputRefs.current[5]?.focus()
      handleSubmit(pasted)
    }
  }

  const handleSubmit = async (codeStr?: string) => {
    const finalCode = codeStr || code.join('')
    if (finalCode.length !== 6) {
      setError('Please enter the full 6-digit code')
      return
    }

    setLoading(true)
    setError('')

    try {
      const res = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: finalCode }),
      })

      const data = await res.json()

      if (!res.ok) {
        throw new Error(data.error || 'Verification failed')
      }

      setSuccess('Email verified! Redirecting...')

      setTimeout(() => {
        router.push('/dashboard')
      }, 1000)
    } catch (err: any) {
      setError(err.message)

      setCode(['', '', '', '', '', ''])
      inputRefs.current[0]?.focus()
    } finally {
      setLoading(false)
    }
  }

  const handleLogout = () => {

    window.location.href = '/api/auth/logout'
  }

  if (alreadyVerified) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="w-full max-w-md text-center">
          <div className="card">
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-emerald-100 flex items-center justify-center">
              <svg className="w-8 h-8 text-emerald-600" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            </div>
            <h1 className="text-2xl font-bold mb-2">Email Already Verified</h1>
            <p className="text-slate-600">Redirecting to dashboard...</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-md">
        <Link href="/" className="flex items-center justify-center gap-2 mb-8">
          <img src="/pilot-logo-transparent.png" alt={BRAND.name} className="h-10 w-auto" />
        </Link>

        <div className="card">
          { }
          <div className="flex justify-center mb-4">
            <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center">
              <svg className="w-8 h-8 text-primary" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
              </svg>
            </div>
          </div>

          <h1 className="text-2xl font-bold text-center mb-2">Check your email</h1>
          <p className="text-slate-600 text-center mb-2">
            We sent a 6-digit verification code to
          </p>
          {maskedEmail && (
            <p className="text-slate-900 text-center font-mono mb-6">{maskedEmail}</p>
          )}
          {!maskedEmail && (
            <p className="text-slate-500 text-center text-sm mb-6">Loading...</p>
          )}

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-600 px-4 py-3 rounded-lg mb-6 text-sm">
              {error}
            </div>
          )}

          {success && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-600 px-4 py-3 rounded-lg mb-6 text-sm">
              {success}
            </div>
          )}

          { }
          <div className="flex justify-center gap-3 mb-8" onPaste={handlePaste}>
            {code.map((digit, i) => (
              <input
                key={i}
                ref={el => { inputRefs.current[i] = el }}
                type="text"
                inputMode="numeric"
                maxLength={1}
                value={digit}
                onChange={(e) => handleChange(i, e.target.value)}
                onKeyDown={(e) => handleKeyDown(i, e)}
                className="w-12 h-14 text-center text-2xl font-bold bg-white border border-slate-200 text-slate-900 rounded-lg focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors"
                disabled={loading}
                autoFocus={i === 0}
              />
            ))}
          </div>

          <button
            onClick={() => handleSubmit()}
            disabled={loading || code.some(d => d === '')}
            className="btn btn-primary w-full mb-4"
          >
            {loading ? 'Verifying...' : 'Verify Email'}
          </button>

          <div className="text-center">
            <p className="text-slate-500 text-sm mb-2">Didn't receive the code? Check your spam folder or</p>
            <button
              onClick={sendCode}
              disabled={sending || cooldown > 0}
              className="btn bg-slate-100 text-slate-700 hover:bg-slate-200 w-full mb-2"
            >
              {sending ? 'Sending...' : cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend Verification Email'}
            </button>
          </div>

          <div className="mt-4 pt-4 border-t border-slate-200 text-center">
            <button
              onClick={handleLogout}
              className="text-slate-500 text-sm hover:text-slate-700"
            >
              Use a different email
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
