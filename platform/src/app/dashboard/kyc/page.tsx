'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useCallback, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import DashboardShell from '@/components/DashboardShell'
import { ALLOWED_COUNTRY_OPTIONS } from '@/lib/countries'

interface User {
  id: string
  name: string
  surname: string
  email: string
  emailVerified?: boolean
  isAdmin?: boolean
  address?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
  country?: string | null
}

interface Eligibility {
  eligible: boolean
  reason: 'no_funded_account' | 'insufficient_days' | 'eligible'
  bestTradingDays: number
  bestWinningDays: number
  minTradingDays: number
  minWinningDays: number
  fundedAccountCount: number
  kycMode: 'idenfy' | 'manual'
  emailVerified: boolean
  kycStatus: 'none' | 'pending' | 'in_review' | 'approved' | 'rejected'
}

interface KycStatus {
  kycStatus: 'none' | 'pending' | 'in_review' | 'approved' | 'rejected'
  kycProvider?: string | null
  idenfyVerified?: boolean
  kycSubmittedAt?: string
  kycApprovedAt?: string
  kycRejectedReason?: string
}

export default function KycPage() {
  const router = useRouter()
  const params = useSearchParams()
  const returnState = params.get('kyc')

  const [user, setUser] = useState<User | null>(null)
  const [eligibility, setEligibility] = useState<Eligibility | null>(null)
  const [kyc, setKyc] = useState<KycStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState(false)

  const [needsProDisclosure, setNeedsProDisclosure] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [manualInstructions, setManualInstructions] = useState<string | null>(null)

  const [addressLine, setAddressLine] = useState('')
  const [city, setCity] = useState('')
  const [stateRegion, setStateRegion] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [country, setCountry] = useState('')
  const [savingAddress, setSavingAddress] = useState(false)
  const [addressSavedAt, setAddressSavedAt] = useState<number | null>(null)

  const reload = useCallback(async () => {
    const [authRes, kycRes, eligRes] = await Promise.all([
      fetch('/api/auth/me'),
      fetch('/api/kyc'),
      fetch('/api/kyc/eligibility'),
    ])
    if (!authRes.ok) { router.push('/login'); return }
    const auth = await authRes.json()
    setUser(auth.user)

    setAddressLine(auth.user?.address ?? '')
    setCity(auth.user?.city ?? '')
    setStateRegion(auth.user?.state ?? '')
    setPostalCode(auth.user?.postalCode ?? '')
    setCountry(auth.user?.country ?? '')
    if (kycRes.ok) setKyc(await kycRes.json())
    if (eligRes.ok) setEligibility(await eligRes.json())
  }, [router])

  const addressComplete = !!(
    addressLine.trim() && city.trim() && stateRegion.trim() && postalCode.trim() && country.trim()
  )

  async function saveAddress() {
    if (savingAddress) return
    setSavingAddress(true)
    setError('')
    try {
      const res = await fetch('/api/settings/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address: addressLine.trim(),
          city: city.trim(),
          state: stateRegion.trim(),
          postalCode: postalCode.trim(),
          country: country.trim(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'Could not save address.')
        return
      }
      setAddressSavedAt(Date.now())

      reload()
    } catch (err: any) {
      setError(err?.message || 'Unexpected error saving address.')
    } finally {
      setSavingAddress(false)
    }
  }

  useEffect(() => {
    reload().finally(() => setLoading(false))
  }, [reload])

  useEffect(() => {
    if (returnState === 'success') {
      setInfo("Documents submitted. We'll email you when verification completes — usually within minutes.")
    } else if (returnState === 'error') {
      setError('Verification was rejected. You can restart below to try again with corrected information.')
    } else if (returnState === 'unverified') {
      setError("Verification didn't complete. You can restart it below whenever you're ready.")
    }
  }, [returnState])

  async function startKyc(professionalTraderHistory?: string) {
    if (starting) return
    setStarting(true)
    setError('')
    setInfo('')
    setManualInstructions(null)
    try {
      const res = await fetch('/api/kyc/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(professionalTraderHistory ? { professionalTraderHistory } : {}),
      })
      const data = await res.json()
      if (!res.ok) {

        if (data.gate === 'professional_disclosure_required') {
          setNeedsProDisclosure(true)
          setStarting(false)
          return
        }
        setError(data.error || 'Could not start KYC.')
        setStarting(false)
        return
      }
      setNeedsProDisclosure(false)
      if (data.mode === 'idenfy' && data.redirectUrl) {

        window.location.href = data.redirectUrl
        return
      }
      if (data.mode === 'manual') {
        setManualInstructions(data.instructions || `Email your documents to ${BRAND.support}`)
      }
      reload()
    } catch (err: any) {
      setError(err?.message || 'Unexpected error.')
    } finally {
      setStarting(false)
    }
  }

  const status = kyc?.kycStatus || eligibility?.kycStatus || 'none'

  const idenfyVerified = kyc?.idenfyVerified === true
  const manualApproved = status === 'approved' && !idenfyVerified
  const isLockedNotEligible = !!eligibility && !eligibility.eligible && !idenfyVerified

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50/30 dark:from-slate-950 dark:to-slate-900">
        <div className="spinner w-8 h-8" />
      </div>
    )
  }

  return (
    <DashboardShell isAdmin={user.isAdmin}>
      <div className="max-w-3xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl sm:text-3xl font-bold">Identity Verification (KYC)</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">
            Required before requesting your first payout. Unlocks at {eligibility?.minTradingDays ?? 8} trading days + {eligibility?.minWinningDays ?? 6} winning days on any funded account.
          </p>
        </div>

        {idenfyVerified && (
          <Banner kind="success" title="Verified ✓" body="Your identity is verified. Payouts are unlocked." cta={{ href: '/dashboard/payouts', label: 'Go to Payouts' }} />
        )}
        {manualApproved && (
          <Banner kind="warning" title="Re-verification required" body="Your identity was verified manually before we moved to iDenfy. To keep your payouts enabled, please complete a quick iDenfy verification below — it takes about 2–3 minutes." />
        )}
        {status === 'in_review' && (
          <Banner kind="warning" title="Under Review" body="Documents received — we typically verify within minutes. You'll get an email when it's done." />
        )}
        {status === 'pending' && kyc?.kycProvider === 'idenfy' && (
          <Banner kind="info" title="In Progress" body="Verification started but not finished. If you closed the verification window, it unlocks automatically once that session expires — you can restart then, or contact support to reset it now." />
        )}
        {status === 'pending' && kyc?.kycProvider !== 'idenfy' && (
          <Banner kind="info" title="In Progress" body="Your verification is not finished yet. Restart below when you're ready — or if you already emailed documents to support, our team is reviewing them." />
        )}
        {status === 'rejected' && (
          <Banner kind="error" title="Verification Failed" body={kyc?.kycRejectedReason || 'Verification was rejected. Restart below to resubmit with corrected information.'} />
        )}

        {error && <div className="alert alert-error mb-4">{error}</div>}
        {info && !error && <div className="alert alert-success mb-4">{info}</div>}

        {isLockedNotEligible && (
          <div className="glass-strong p-6 rounded-2xl mb-6 border border-slate-200 dark:border-slate-700">
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center flex-shrink-0">
                <svg className="w-5 h-5 text-slate-500" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" /></svg>
              </div>
              <div className="flex-1">
                <h3 className="font-bold text-slate-900 dark:text-slate-100 mb-1">KYC locked until you&apos;re payout-eligible</h3>
                {eligibility?.reason === 'no_funded_account' ? (
                  <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                    You&apos;ll be able to verify your identity once you pass an evaluation or buy an instant-funded account.
                  </p>
                ) : (
                  <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                    You&apos;re close — keep trading until you hit the payout floor and the verification step will unlock automatically.
                  </p>
                )}
                {eligibility && eligibility.fundedAccountCount > 0 && (
                  <div className="grid grid-cols-2 gap-3">
                    <Progress label="Trading days" current={eligibility.bestTradingDays} target={eligibility.minTradingDays} />
                    <Progress label="Winning days" current={eligibility.bestWinningDays} target={eligibility.minWinningDays} />
                  </div>
                )}
                {!eligibility?.emailVerified && (
                  <p className="text-xs text-amber-600 dark:text-amber-400 mt-3">Verify your email address first — check your inbox for the confirmation link.</p>
                )}
              </div>
            </div>
          </div>
        )}

        {manualInstructions && (
          <div className="glass-strong p-6 rounded-2xl mb-6 border border-blue-200 dark:border-blue-900/40">
            <h3 className="font-semibold mb-2">Manual review</h3>
            <pre className="text-xs whitespace-pre-wrap text-slate-700 dark:text-slate-200 font-sans">{manualInstructions}</pre>
          </div>
        )}

        {

 }
        {eligibility?.eligible && !idenfyVerified && (
          <div className="glass-strong p-6 rounded-2xl mb-6">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-1">Mailing address</h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
              Required for verification. We use this for compliance records and any physical mail tied to your account (1099s, certificates).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block sm:col-span-2">
                <span className="text-xs text-slate-500 dark:text-slate-400 block mb-1">Street address</span>
                <input
                  type="text"
                  value={addressLine}
                  onChange={(e) => setAddressLine(e.target.value)}
                  placeholder="123 Main St, Apt 4B"
                  maxLength={250}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500 dark:text-slate-400 block mb-1">City</span>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Austin"
                  maxLength={100}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500 dark:text-slate-400 block mb-1">State / region</span>
                <input
                  type="text"
                  value={stateRegion}
                  onChange={(e) => setStateRegion(e.target.value)}
                  placeholder="TX"
                  maxLength={100}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500 dark:text-slate-400 block mb-1">Postal code</span>
                <input
                  type="text"
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  placeholder="78701"
                  maxLength={20}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs text-slate-500 dark:text-slate-400 block mb-1">Country</span>
                <select
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                >
                  <option value="">Select a country</option>
                  {ALLOWED_COUNTRY_OPTIONS.map(c => (
                    <option key={c.code} value={c.code}>{c.name}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-4 flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={saveAddress}
                disabled={savingAddress || !addressComplete}
                className="btn btn-secondary"
              >
                {savingAddress ? 'Saving…' : 'Save address'}
              </button>
              {addressSavedAt && Date.now() - addressSavedAt < 8000 && (
                <span className="text-xs text-emerald-600 dark:text-emerald-400">Saved ✓</span>
              )}
              {!addressComplete && (
                <span className="text-xs text-slate-500 dark:text-slate-400">All five fields are required.</span>
              )}
            </div>
          </div>
        )}

        {

 }
        {needsProDisclosure && !idenfyVerified && (
          <div className="glass-strong p-6 rounded-2xl mb-6 border border-amber-200 dark:border-amber-900/40">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-1">One quick question first</h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
              Have you ever traded as a registered or licensed professional — for example at a proprietary trading desk, a broker-dealer, or under a financial license?
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <button type="button" disabled={starting} onClick={() => startKyc('never')} className="btn btn-primary">
                {starting ? 'Starting…' : 'No, never'}
              </button>
              <button type="button" disabled={starting} onClick={() => startKyc('former')} className="btn btn-secondary">
                I have in the past
              </button>
              <button type="button" disabled={starting} onClick={() => startKyc('current')} className="btn btn-secondary">
                Yes, currently
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-3">A one-time question required before verification. Selecting an answer starts your iDenfy verification.</p>
          </div>
        )}

        {

 }
        {eligibility?.eligible && !idenfyVerified && status !== 'in_review'
          && (status !== 'pending' || kyc?.kycProvider !== 'idenfy') && !needsProDisclosure && (
          <div className="glass-strong p-6 rounded-2xl mb-6">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-1">
              {status === 'rejected' || status === 'pending' ? 'Restart verification' : 'Ready to verify'}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
              You&apos;ll need a government-issued photo ID and a clear selfie. You&apos;ll be sent to our verification partner&apos;s page — it usually takes under 3 minutes.
            </p>
            <button
              type="button"
              onClick={() => startKyc()}
              disabled={starting || !addressComplete}
              className="btn btn-primary w-full sm:w-auto"
              title={!addressComplete ? 'Save your mailing address above first' : undefined}
            >
              {starting
                ? 'Starting…'
                : eligibility.kycMode === 'idenfy'
                  ? 'Start verification →'
                  : 'Submit for manual review →'}
            </button>
            {!addressComplete && (
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-3">
                Enter your mailing address above before starting verification.
              </p>
            )}
            {eligibility.kycMode === 'manual' && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-3">
                Automated verification is currently offline — your submission will be reviewed by our team within 1 business day.
              </p>
            )}
          </div>
        )}

        <div className="glass-strong p-6 rounded-2xl border border-blue-200 dark:border-blue-900/40">
          <h3 className="font-semibold mb-3">Why do we need this?</h3>
          <ul className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
            <li className="flex items-start gap-2"><span className="text-blue-600 dark:text-blue-400">•</span><span>Required by financial regulations to prevent fraud and money laundering.</span></li>
            <li className="flex items-start gap-2"><span className="text-blue-600 dark:text-blue-400">•</span><span>Ensures payouts are sent to the correct person.</span></li>
            <li className="flex items-start gap-2"><span className="text-blue-600 dark:text-blue-400">•</span><span>Documents go directly to our verification vendor — {BRAND.name} staff never see raw IDs.</span></li>
            <li className="flex items-start gap-2"><span className="text-blue-600 dark:text-blue-400">•</span><span>Verification typically completes in under 3 minutes once you submit.</span></li>
          </ul>
        </div>
      </div>
    </DashboardShell>
  )
}

function Banner({ kind, title, body, cta }: {
  kind: 'success' | 'warning' | 'info' | 'error'
  title: string
  body: string
  cta?: { href: string; label: string }
}) {
  const tone = {
    success: 'border-emerald-200 dark:border-emerald-900/40 bg-emerald-50 dark:bg-emerald-950/30',
    warning: 'border-amber-200 dark:border-amber-900/40 bg-amber-50 dark:bg-amber-950/30',
    info: 'border-blue-200 dark:border-blue-900/40 bg-blue-50 dark:bg-blue-950/30',
    error: 'border-red-200 dark:border-red-900/40 bg-red-50 dark:bg-red-950/30',
  }[kind]
  const titleTone = {
    success: 'text-emerald-700 dark:text-emerald-300',
    warning: 'text-amber-700 dark:text-amber-400',
    info: 'text-blue-700 dark:text-blue-300',
    error: 'text-red-700 dark:text-red-300',
  }[kind]
  return (
    <div className={`glass-strong p-6 rounded-2xl mb-6 ${tone}`}>
      <h3 className={`font-bold mb-1 ${titleTone}`}>{title}</h3>
      <p className="text-slate-700 dark:text-slate-200">{body}</p>
      {cta && (
        <a href={cta.href} className="inline-block mt-3 text-sm font-medium underline">{cta.label}</a>
      )}
    </div>
  )
}

function Progress({ label, current, target }: { label: string; current: number; target: number }) {
  const pct = Math.min(100, Math.round((current / target) * 100))
  const met = current >= target
  return (
    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-3">
      <div className="flex items-baseline justify-between">
        <div className="text-[11px] uppercase tracking-widest font-semibold text-slate-500">{label}</div>
        <div className={`text-sm font-mono font-bold ${met ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-200'}`}>
          {current}/{target}
        </div>
      </div>
      <div className="mt-2 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
        <div className={`h-full ${met ? 'bg-emerald-500' : 'bg-blue-500'} transition-all`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
