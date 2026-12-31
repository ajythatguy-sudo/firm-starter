'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'

function SetPasswordInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const token = searchParams.get('token') || ''
  const isFresh = searchParams.get('fresh') === '1'

  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [phone, setPhone] = useState('')
  const [country, setCountry] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tokenEmail, setTokenEmail] = useState<string | null>(null)
  const [tokenValid, setTokenValid] = useState<boolean | null>(null)

  const [needsName, setNeedsName] = useState(false)
  const [pendingGrant, setPendingGrant] = useState<{ accountType: 'evaluation' | 'funded'; accountSize: number; billingStyle: string } | null>(null)

  useEffect(() => {
    if (!token) {
      if (!isFresh) setTokenValid(false)
      else setTokenValid(true)
      return
    }
    fetch(`/api/auth/set-password/peek?token=${encodeURIComponent(token)}`, { credentials: 'include' })
      .then(r => r.json())
      .then(d => {
        if (d?.ok) {
          setTokenEmail(d.email ?? null)
          setNeedsName(Boolean(d.needsName))
          setPendingGrant(d.pendingGrant ?? null)
          setTokenValid(true)
        } else {
          setTokenValid(false)
        }
      })
      .catch(() => setTokenValid(false))
  }, [token, isFresh])

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (password.length < 8) {
      setError('Password must be at least 8 characters')
      return
    }
    if (password !== confirm) {
      setError('Passwords don\'t match')
      return
    }
    if (needsName && (!firstName.trim() || !lastName.trim())) {
      setError('First and last name are required to activate your account')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch('/api/auth/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          token: token || undefined,
          password,
          name: firstName.trim() || undefined,
          surname: lastName.trim() || undefined,
          phone: phone || undefined,
          country: country || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'Failed to save')
        setSubmitting(false)
        return
      }
      router.push('/dashboard')
    } catch (err: any) {
      setError(err?.message || 'Network error')
      setSubmitting(false)
    }
  }

  if (tokenValid === false) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="w-full max-w-md card">
          <h1 className="text-2xl font-bold mb-2">Link expired</h1>
          <p className="text-slate-600 mb-6">
            This set-password link is either expired or already used. Request a fresh
            sign-in link below — no password needed.
          </p>
          <Link href="/login" className="btn btn-primary w-full">
            Email me a sign-in link
          </Link>
        </div>
      </div>
    )
  }

  if (tokenValid === null) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <Link href="/" className="flex items-center justify-center gap-2 mb-8">
          <img src="/pilot-logo-transparent.png" alt={BRAND.name} className="h-10 w-auto" />
        </Link>

        <div className="card">
          <h1 className="text-2xl font-bold mb-2">Finish setting up your account</h1>
          <p className="text-slate-600 mb-6">
            {tokenEmail
              ? <>Setting up <strong>{tokenEmail}</strong>. {needsName ? 'Add your name and pick a password — your account activates as soon as you submit.' : 'Pick a password — phone & country are optional now (KYC will collect them later).'}</>
              : <>Pick a password. Phone &amp; country are optional now (KYC will collect them later).</>}
          </p>

          {pendingGrant && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-lg mb-6 text-sm">
              <strong>An admin granted you a ${pendingGrant.accountSize.toLocaleString()} {pendingGrant.accountType === 'funded' ? 'Funded' : 'Evaluation'} account.</strong> It activates automatically once you finish this form.
            </div>
          )}

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-600 px-4 py-3 rounded-lg mb-6 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={onSubmit} className="space-y-5">
            {needsName && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">First name</label>
                  <input
                    type="text"
                    className="input"
                    value={firstName}
                    onChange={e => setFirstName(e.target.value)}
                    required
                    maxLength={100}
                    autoComplete="given-name"
                  />
                </div>
                <div>
                  <label className="label">Last name</label>
                  <input
                    type="text"
                    className="input"
                    value={lastName}
                    onChange={e => setLastName(e.target.value)}
                    required
                    maxLength={100}
                    autoComplete="family-name"
                  />
                </div>
              </div>
            )}
            <div>
              <label className="label">Password</label>
              <input
                type="password"
                className="input"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
              />
            </div>
            <div>
              <label className="label">Confirm password</label>
              <input
                type="password"
                className="input"
                value={confirm}
                onChange={e => setConfirm(e.target.value)}
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
              />
            </div>
            <div>
              <label className="label">Phone <span className="text-slate-400 font-normal">(optional)</span></label>
              <input
                type="tel"
                className="input"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                placeholder="+1 555 123 4567"
              />
            </div>
            <div>
              <label className="label">Country <span className="text-slate-400 font-normal">(optional)</span></label>
              <input
                type="text"
                className="input"
                value={country}
                onChange={e => setCountry(e.target.value)}
                placeholder="United States"
              />
            </div>
            <button type="submit" disabled={submitting} className="btn btn-primary w-full">
              {submitting ? <span className="spinner" /> : 'Save and continue'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}

export default function SetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <SetPasswordInner />
    </Suspense>
  )
}
