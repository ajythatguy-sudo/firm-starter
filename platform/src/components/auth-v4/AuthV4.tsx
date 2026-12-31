'use client'

import { BRAND } from '@/config/brand'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import './auth-v4.css'

type Mode = 'login' | 'signup'

const LOGO_SRC = '/pilot-logo-white.png'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function scorePassword(pw: string): number {
  if (!pw) return 0
  let score = 0
  if (pw.length >= 8) score++
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++
  return score
}

export default function AuthV4({ mode }: { mode: Mode }) {
  const isLogin = mode === 'login'

  const [form, setForm] = useState({
    name: '',
    surname: '',
    email: '',
    password: '',
    confirmPassword: '',
  })
  const [agree, setAgree] = useState(false)
  const [remember, setRemember] = useState(true)
  const [showPw, setShowPw] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)

  const pwScore = useMemo(() => scorePassword(form.password), [form.password])
  const pwLabel = ['', 'Weak', 'Fair', 'Strong'][pwScore]

  const set = (key: keyof typeof form, value: string) => {
    setForm((f) => ({ ...f, [key]: value }))
    if (fieldErrors[key]) setFieldErrors((fe) => ({ ...fe, [key]: '' }))
  }

  const validate = () => {
    const fe: Record<string, string> = {}
    if (!isLogin) {
      if (!form.name.trim()) fe.name = 'Required'
      if (!form.surname.trim()) fe.surname = 'Required'
    }
    if (!form.email.trim()) fe.email = 'Email is required.'
    else if (!EMAIL_RE.test(form.email)) fe.email = 'Enter a valid email address.'
    if (!form.password) fe.password = 'Password is required.'
    else if (!isLogin && form.password.length < 8) fe.password = 'At least 8 characters.'
    if (!isLogin) {
      if (!form.confirmPassword) fe.confirmPassword = 'Confirm your password.'
      else if (form.password !== form.confirmPassword) fe.confirmPassword = 'Passwords do not match.'
    }
    return fe
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    const fe = validate()
    setFieldErrors(fe)
    if (Object.keys(fe).length > 0) {
      setError('Please fix the highlighted fields.')
      return
    }
    if (!isLogin && !agree) {
      setError('You must accept the Trader Agreement to create an account.')
      return
    }

    setSubmitting(true)

    window.setTimeout(() => {
      setSubmitting(false)
      setError('Preview only. Real authentication is not wired on this surface yet.')
    }, 1100)
  }

  return (
    <div className="auth4-root">
      <main className="auth4-shell">
        <Link href="/" className="auth4-brand" aria-label={`${BRAND.name} home`}>
          { }
          <img src={LOGO_SRC} alt={BRAND.name} className="auth4-brand-logo" />
        </Link>

        <section className="auth4-card" aria-labelledby="auth4-title">
          <span className="auth4-eyebrow">{isLogin ? 'Member Access' : 'Get Funded'}</span>
          <h1 className="auth4-title" id="auth4-title">
            {isLogin ? 'Welcome back' : 'Create your account'}
          </h1>
          <p className="auth4-subtitle">
            {isLogin ? `Sign in to your ${BRAND.name} account.` : `Start your funded evaluation with ${BRAND.name}.`}
          </p>

          <form className="auth4-form" onSubmit={handleSubmit} noValidate>
            {error && (
              <div className="auth4-error" role="alert">
                <span aria-hidden="true" className="auth4-error-dot" />
                {error}
              </div>
            )}

            {!isLogin && (
              <div className="auth4-row">
                <div className="auth4-field">
                  <label className="auth4-label" htmlFor="auth4-name">First name</label>
                  <input
                    id="auth4-name"
                    className="auth4-input"
                    type="text"
                    autoComplete="given-name"
                    value={form.name}
                    onChange={(e) => set('name', e.target.value)}
                    placeholder="John"
                    aria-invalid={!!fieldErrors.name}
                    required
                  />
                  {fieldErrors.name && <span className="auth4-field-error">{fieldErrors.name}</span>}
                </div>
                <div className="auth4-field">
                  <label className="auth4-label" htmlFor="auth4-surname">Last name</label>
                  <input
                    id="auth4-surname"
                    className="auth4-input"
                    type="text"
                    autoComplete="family-name"
                    value={form.surname}
                    onChange={(e) => set('surname', e.target.value)}
                    placeholder="Doe"
                    aria-invalid={!!fieldErrors.surname}
                    required
                  />
                  {fieldErrors.surname && <span className="auth4-field-error">{fieldErrors.surname}</span>}
                </div>
              </div>
            )}

            <div className="auth4-field">
              <label className="auth4-label" htmlFor="auth4-email">Email</label>
              <input
                id="auth4-email"
                className="auth4-input"
                type="email"
                autoComplete="email"
                value={form.email}
                onChange={(e) => set('email', e.target.value)}
                placeholder="you@example.com"
                aria-invalid={!!fieldErrors.email}
                required
              />
              {fieldErrors.email && <span className="auth4-field-error">{fieldErrors.email}</span>}
            </div>

            <div className="auth4-field">
              <label className="auth4-label" htmlFor="auth4-password">
                <span>Password</span>
                {isLogin && (
                  <Link href="/forgot-password" className="auth4-link">
                    Forgot password?
                  </Link>
                )}
              </label>
              <div className="auth4-input-wrap">
                <input
                  id="auth4-password"
                  className="auth4-input auth4-input--toggle"
                  type={showPw ? 'text' : 'password'}
                  autoComplete={isLogin ? 'current-password' : 'new-password'}
                  value={form.password}
                  onChange={(e) => set('password', e.target.value)}
                  placeholder={isLogin ? 'Enter your password' : 'Min 8 characters'}
                  aria-invalid={!!fieldErrors.password}
                  required
                />
                <button
                  type="button"
                  className="auth4-toggle"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                  aria-pressed={showPw}
                >
                  {showPw ? 'Hide' : 'Show'}
                </button>
              </div>
              {fieldErrors.password && <span className="auth4-field-error">{fieldErrors.password}</span>}

              {!isLogin && form.password.length > 0 && (
                <div className="auth4-strength" aria-live="polite">
                  <div className="auth4-strength-track">
                    <span className={`auth4-strength-bar auth4-strength-bar--${pwScore}`} />
                  </div>
                  <span className={`auth4-strength-label auth4-strength-label--${pwScore}`}>{pwLabel}</span>
                </div>
              )}
            </div>

            {!isLogin && (
              <div className="auth4-field">
                <label className="auth4-label" htmlFor="auth4-confirm">Confirm password</label>
                <div className="auth4-input-wrap">
                  <input
                    id="auth4-confirm"
                    className="auth4-input auth4-input--toggle"
                    type={showConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={form.confirmPassword}
                    onChange={(e) => set('confirmPassword', e.target.value)}
                    placeholder="Re-enter your password"
                    aria-invalid={!!fieldErrors.confirmPassword}
                    required
                  />
                  <button
                    type="button"
                    className="auth4-toggle"
                    onClick={() => setShowConfirm((v) => !v)}
                    aria-label={showConfirm ? 'Hide password' : 'Show password'}
                    aria-pressed={showConfirm}
                  >
                    {showConfirm ? 'Hide' : 'Show'}
                  </button>
                </div>
                {fieldErrors.confirmPassword && (
                  <span className="auth4-field-error">{fieldErrors.confirmPassword}</span>
                )}
              </div>
            )}

            {isLogin && (
              <div className="auth4-remember-row">
                <label className="auth4-check">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                  />
                  <span>Remember me</span>
                </label>
              </div>
            )}

            {!isLogin && (
              <div className="auth4-consent">
                <input
                  id="auth4-agree"
                  type="checkbox"
                  checked={agree}
                  onChange={(e) => setAgree(e.target.checked)}
                />
                <label htmlFor="auth4-agree">
                  I have read and agree to the{' '}
                  <Link href="/legal/trader-agreement" className="auth4-link">
                    Trader Agreement
                  </Link>
                  , including the trading rules and risk disclosures.
                </label>
              </div>
            )}

            <button type="submit" className="auth4-cta" disabled={submitting}>
              {submitting ? (
                <>
                  <span className="auth4-spinner" aria-hidden="true" />
                  {isLogin ? 'Signing in' : 'Creating account'}
                </>
              ) : isLogin ? (
                'Log in'
              ) : (
                'Create account'
              )}
            </button>
          </form>

          {isLogin && (
            <>
              <div className="auth4-divider">
                <span>or</span>
              </div>
              { }
              <button type="button" className="auth4-ghost" disabled={submitting}>
                Email me a sign-in link
              </button>
            </>
          )}

          <p className="auth4-foot">
            {isLogin ? (
              <>
                New here?{' '}
                <Link href="/signup-v4" className="auth4-link">
                  Create account
                </Link>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <Link href="/login-v4" className="auth4-link">
                  Log in
                </Link>
              </>
            )}
          </p>
        </section>

        <p className="auth4-trust">
          <span className="auth4-trust-dot" aria-hidden="true" />
          Secured access. Simulated funding program with real-money payouts.
        </p>

        <span className="auth4-stub-note">Preview scaffold. Auth not wired.</span>
      </main>
    </div>
  )
}
