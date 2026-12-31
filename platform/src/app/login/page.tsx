'use client'

import { BRAND } from '@/config/brand'
import { useState, Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import './auth-skin.css'

function LoginInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const initialError = searchParams.get('error')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>(
    initialError === 'expired_link' ? 'That sign-in link expired. Request a new one below.' :
    initialError === 'invalid_link' ? 'That sign-in link was invalid.' :
    initialError === 'user_missing' ? 'We couldn\'t find your account. Contact support.' :
    '',
  )
  const [form, setForm] = useState({ email: '', password: '' })
  const [magicSent, setMagicSent] = useState(false)
  const [magicLoading, setMagicLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError('')

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })

      const data = await res.json()

      if (!res.ok) {
        throw new Error(data.error || 'Login failed')
      }

      const landing = typeof data?.landing === 'string'
        && data.landing.startsWith('/')
        && !data.landing.startsWith('//')
        && !data.landing.includes('://')
        ? data.landing
        : '/dashboard'

      router.push(landing)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleMagicLink = async () => {
    setError('')
    if (!form.email) {
      setError('Enter your email above first')
      return
    }
    setMagicLoading(true)
    try {
      await fetch('/api/auth/magic-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email }),
      })
      setMagicSent(true)
    } catch {

      setMagicSent(true)
    } finally {
      setMagicLoading(false)
    }
  }

  return (
    <div className="pf-auth">
      <div className="pf-auth-shell">
        <Link href="/" className="pf-auth-brand" aria-label={`${BRAND.name} home`}>
          <img src="/pilot-logo-white.png" alt={BRAND.name} className="pf-auth-brand-logo" />
        </Link>

        <section className="pf-auth-card" aria-labelledby="pf-login-title">
          <span className="pf-auth-eyebrow">Member Access</span>
          <h1 className="pf-auth-title" id="pf-login-title">Welcome back</h1>
          <p className="pf-auth-subtitle">Sign in to your {BRAND.name} account.</p>

          {error && (
            <div className="pf-auth-notice pf-auth-notice--error" role="alert" style={{ marginBottom: 16 }}>
              <span aria-hidden="true" className="pf-auth-notice-dot" />
              {error}
            </div>
          )}

          {magicSent && (
            <div className="pf-auth-notice pf-auth-notice--success" style={{ marginBottom: 16 }}>
              <span aria-hidden="true" className="pf-auth-notice-dot" />
              If that email is registered, a sign-in link is on its way. Check your inbox (expires in 15 minutes).
            </div>
          )}

          <form onSubmit={handleSubmit} className="pf-auth-form">
            <div className="pf-auth-field">
              <label className="pf-auth-label" htmlFor="pf-login-email">Email</label>
              <input
                id="pf-login-email"
                type="email"
                className="pf-auth-input"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="you@example.com"
                required
              />
            </div>

            <div className="pf-auth-field">
              <label className="pf-auth-label" htmlFor="pf-login-password">
                <span>Password</span>
                <Link href="/forgot-password" className="pf-auth-link">
                  Forgot password?
                </Link>
              </label>
              <input
                id="pf-login-password"
                type="password"
                className="pf-auth-input"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Enter your password"
                required
              />
            </div>

            <button type="submit" disabled={loading} className="pf-auth-cta">
              {loading ? <span className="pf-auth-spinner" aria-hidden="true" /> : 'Sign In'}
            </button>
          </form>

          <div className="pf-auth-divider">
            <span>or</span>
          </div>

          <button
            type="button"
            onClick={handleMagicLink}
            disabled={magicLoading || magicSent}
            className="pf-auth-ghost"
          >
            {magicLoading ? <span className="pf-auth-spinner" aria-hidden="true" /> : magicSent ? 'Link sent' : 'Email me a sign-in link'}
          </button>

          <p className="pf-auth-foot">
            Don't have an account?{' '}
            <Link href="/register" className="pf-auth-link">
              Sign up
            </Link>
          </p>
        </section>
      </div>
    </div>
  )
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginInner />
    </Suspense>
  )
}
