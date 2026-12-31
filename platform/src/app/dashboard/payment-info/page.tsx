'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import DashboardShell from '@/components/DashboardShell'
import { WISE_SUPPORTED_CURRENCY_OPTIONS } from '@/lib/wise-supported-currencies'

type Method = 'ach' | 'wise'
type SavedMethod = 'ach' | 'international_wire' | 'wise'

type SafePaymentMethod = {
  method: SavedMethod
  accountHolderName: string | null
  bankName: string | null
  routingNumber: string | null
  accountNumberMask: string | null
  accountType: string | null
  swiftBic: string | null
  ibanMask: string | null
  bankCountry: string | null
  wiseEmail: string | null
  wiseCurrency: string | null
  wiseCountry: string | null
  addressLine1: string | null
  addressLine2: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  country: string | null
  updatedAt: string | null
}

const ACCOUNT_TYPES: Array<{ value: string; label: string }> = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
]

const WISE_COUNTRIES: string[] = [
  'United Kingdom', 'Ireland', 'Germany', 'France', 'Netherlands', 'Spain',
  'Italy', 'Portugal', 'Belgium', 'Switzerland', 'Sweden', 'Norway', 'Denmark',
  'Finland', 'Poland', 'Canada', 'Australia', 'New Zealand', 'Singapore',
  'Hong Kong', 'Japan', 'United Arab Emirates', 'South Africa', 'Brazil',
  'Mexico', 'India', 'Other (must match KYC country)',
]

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default function PaymentInfoPage() {
  const router = useRouter()
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<SafePaymentMethod | null>(null)
  const [method, setMethod] = useState<Method>('ach')
  const [form, setForm] = useState({
    accountHolderName: '',
    bankName: '',

    routingNumber: '',
    accountNumber: '',
    accountType: 'checking',

    wiseEmail: '',
    wiseEmailConfirmed: false,
    wiseCurrency: 'USD',
    wiseCountry: '',

    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    postalCode: '',
    country: 'US',
  })

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const meRes = await fetch('/api/auth/me')
        if (!meRes.ok) { router.push('/login'); return }
        const meData = await meRes.json()
        if (cancelled) return
        setIsAdmin(!!meData.user?.isAdmin)
        const pmRes = await fetch('/api/affiliate/payment-method')
        if (pmRes.ok) {
          const pmData = await pmRes.json()
          if (cancelled) return
          const pm: SafePaymentMethod | null = pmData?.paymentMethod ?? null
          setSaved(pm)
          if (pm) {

            setMethod(pm.method === 'ach' ? 'ach' : 'wise')
            setForm({
              accountHolderName: pm.accountHolderName ?? '',
              bankName: pm.bankName ?? '',
              routingNumber: pm.routingNumber ?? '',

              accountNumber: '',
              accountType: pm.accountType ?? 'checking',
              wiseEmail: pm.wiseEmail ?? '',
              wiseEmailConfirmed: false,
              wiseCurrency: pm.wiseCurrency ?? 'USD',
              wiseCountry: pm.wiseCountry ?? '',
              addressLine1: pm.addressLine1 ?? '',
              addressLine2: pm.addressLine2 ?? '',
              city: pm.city ?? '',
              state: pm.state ?? '',
              postalCode: pm.postalCode ?? '',
              country: pm.country ?? 'US',
            })
          }
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [router])

  const updateField = <K extends keyof typeof form>(key: K, value: typeof form[K]) =>
    setForm(prev => ({ ...prev, [key]: value }))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setMessage(null)
    setError(null)

    if (method === 'wise') {
      if (!EMAIL_RE.test(form.wiseEmail.trim())) {
        setError('Enter a valid Wise login email (e.g. you@example.com).')
        return
      }
      if (!form.wiseEmailConfirmed) {
        setError('Please confirm the Wise login email checkbox before submitting.')
        return
      }
      if (!form.wiseCountry.trim()) {
        setError('Select your country for Wise transfers.')
        return
      }
    }

    setSaving(true)
    try {
      const payload: Record<string, any> = {
        method,
        accountHolderName: form.accountHolderName,
        bankName: form.bankName || null,
        addressLine1: form.addressLine1,
        addressLine2: form.addressLine2 || null,
        city: form.city,
        state: form.state || null,
        postalCode: form.postalCode,
        country: form.country.toUpperCase(),
      }
      if (method === 'ach') {
        payload.routingNumber = form.routingNumber
        payload.accountNumber = form.accountNumber
        payload.accountType = form.accountType
      } else {

        payload.wiseEmail = form.wiseEmail.trim().toLowerCase()
        payload.wiseCurrency = (form.wiseCurrency || 'USD').toUpperCase()
        payload.wiseCountry = form.wiseCountry.trim()
      }
      const res = await fetch('/api/affiliate/payment-method', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error || 'Failed to save')
      } else {
        setSaved(data.paymentMethod)
        setMessage('Saved. Affiliate payouts on the 1st of every month will use this method.')
        setForm(prev => ({ ...prev, accountNumber: '' }))
      }
    } catch {
      setError('Network error — try again')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <DashboardShell isAdmin={isAdmin}>
        <div className="p-6 text-sm text-slate-500">Loading…</div>
      </DashboardShell>
    )
  }

  return (
    <DashboardShell isAdmin={isAdmin}>
      <div className="p-4 lg:p-8 max-w-3xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold">Payment Info</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Where we send your affiliate payouts. Saved here so you don't have to re-enter on every withdrawal.
          </p>
        </div>

        { }
        <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-900/20 p-4 mb-6">
          <div className="text-sm font-semibold text-amber-900 dark:text-amber-200">Payout schedule</div>
          <ul className="mt-2 text-sm text-amber-900/80 dark:text-amber-100/80 list-disc list-inside space-y-1">
            <li>Affiliate payouts run on the <strong>1st of every month</strong>.</li>
            <li>Choose <strong>ACH</strong> (US bank) or <strong>Wise</strong> (international — paid to your Wise login email).</li>
            <li><strong>$300 minimum</strong> to be included in a monthly cycle. Balances below carry over.</li>
          </ul>
        </div>

        {saved && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-900/40 dark:bg-emerald-900/20 p-4 mb-6 text-sm">
            <div className="font-semibold text-emerald-900 dark:text-emerald-200">On file</div>
            <div className="mt-1 text-emerald-900/80 dark:text-emerald-100/80">
              {saved.method === 'ach' ? (
                <>
                  ACH to {saved.bankName || 'bank'} · routing {saved.routingNumber} · acct {saved.accountNumberMask}
                  {saved.accountType && ` (${saved.accountType})`}
                </>
              ) : saved.method === 'wise' ? (
                <>
                  Wise to <span className="font-mono">{saved.wiseEmail || 'your Wise email'}</span> · receive in {saved.wiseCurrency || 'USD'}
                  {saved.wiseCountry && ` · ${saved.wiseCountry}`}
                </>
              ) : (
                <>
                  International wire (legacy) to {saved.bankName || 'bank'} · SWIFT {saved.swiftBic} · IBAN {saved.ibanMask}
                  {saved.bankCountry && ` (${saved.bankCountry})`}
                </>
              )}
            </div>
            <div className="mt-1 text-xs text-emerald-700/70 dark:text-emerald-200/60">
              {saved.method === 'ach'
                ? 'Re-enter the account number below to update.'
                : saved.method === 'international_wire'
                  ? 'International wire is no longer available for new saves — switch to Wise below to update.'
                  : 'Update your Wise details below.'}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          { }
          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Payout method</label>
            <div className="mt-2 inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
              <button
                type="button"
                onClick={() => setMethod('ach')}
                className={`px-4 py-2 text-sm font-medium ${method === 'ach' ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}
              >
                ACH (US)
              </button>
              <button
                type="button"
                onClick={() => setMethod('wise')}
                className={`px-4 py-2 text-sm font-medium ${method === 'wise' ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}
              >
                Wise (International)
              </button>
            </div>
          </div>

          { }
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field
              label={method === 'wise' ? 'Full legal name' : 'Account holder name'}
              value={form.accountHolderName}
              onChange={v => updateField('accountHolderName', v)}
              required
              placeholder={method === 'wise' ? 'Exact name on your Wise account' : 'As it appears on the bank account'}
            />
            {method === 'ach' && (
              <Field label="Bank name (optional)" value={form.bankName} onChange={v => updateField('bankName', v)} placeholder="e.g. Chase, HSBC" />
            )}
          </div>

          { }
          {method === 'ach' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field label="Routing number (9 digits)" value={form.routingNumber} onChange={v => updateField('routingNumber', v.replace(/\D/g, '').slice(0, 9))} required placeholder="123456789" />
              <Field label="Account number" type="password" value={form.accountNumber} onChange={v => updateField('accountNumber', v.replace(/\D/g, '').slice(0, 17))} required={!saved} placeholder={saved ? `Re-enter to update (${saved.accountNumberMask || ''})` : '4–17 digits'} />
              <div>
                <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Account type</label>
                <select
                  value={form.accountType}
                  onChange={e => updateField('accountType', e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  {ACCOUNT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg border border-blue-200 bg-blue-50 dark:border-blue-900/40 dark:bg-blue-900/20 p-4 text-xs text-blue-900 dark:text-blue-200 space-y-1.5">
                <p className="font-semibold">How Wise (international) payouts work:</p>
                <ol className="list-decimal list-inside space-y-0.5">
                  <li>We send the funds to <strong>your Wise login email</strong>.</li>
                  <li>You get an email from Wise with a claim link.</li>
                  <li>You choose your bank account / currency inside Wise.</li>
                  <li>Wise deposits to your bank in your local currency.</li>
                </ol>
                <p className="pt-1.5">
                  <strong>Do NOT enter your IBAN, SWIFT, or bank account number here.</strong> Only the email you use to log in to Wise.
                </p>
              </div>

              <div>
                <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Wise login email<span className="text-red-500 ml-0.5">*</span>
                </label>
                <input
                  type="email"
                  inputMode="email"
                  value={form.wiseEmail}
                  onChange={e => setForm(prev => ({ ...prev, wiseEmail: e.target.value, wiseEmailConfirmed: false }))}
                  required
                  maxLength={254}
                  placeholder="you@example.com"
                  autoComplete="email"
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  The email you use to sign in to{' '}
                  <a href="https://wise.com" target="_blank" rel="noopener noreferrer" className="underline">wise.com</a>. Not your bank&apos;s notification email.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Country (residency)<span className="text-red-500 ml-0.5">*</span>
                  </label>
                  <select
                    value={form.wiseCountry}
                    onChange={e => updateField('wiseCountry', e.target.value)}
                    required
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    <option value="">Select country…</option>
                    {WISE_COUNTRIES.map(c => <option key={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Receive in currency<span className="text-red-500 ml-0.5">*</span>
                  </label>
                  <select
                    value={form.wiseCurrency}
                    onChange={e => updateField('wiseCurrency', e.target.value)}
                    required
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono"
                  >
                    {WISE_SUPPORTED_CURRENCY_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2 cursor-pointer p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                <input
                  type="checkbox"
                  className="mt-0.5 w-4 h-4"
                  checked={form.wiseEmailConfirmed}
                  onChange={e => updateField('wiseEmailConfirmed', e.target.checked)}
                />
                <span className="text-xs text-slate-700 dark:text-slate-300">
                  I confirm that <strong className="font-mono">{form.wiseEmail || '(enter email above)'}</strong> is the email I use to sign in to my Wise account. I understand the funds will be sent to this email — not to a bank account directly.
                </span>
              </label>
            </div>
          )}

          { }
          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Beneficiary mailing address</label>
            <p className="text-[11px] text-slate-400 mt-0.5">Required by our payment processors and for 1099 tax reporting on US recipients.</p>
            <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field label="Address line 1" value={form.addressLine1} onChange={v => updateField('addressLine1', v)} required placeholder="Street" />
              <Field label="Address line 2 (optional)" value={form.addressLine2} onChange={v => updateField('addressLine2', v)} placeholder="Apt / suite" />
              <Field label="City" value={form.city} onChange={v => updateField('city', v)} required />
              <Field label="State / region" value={form.state} onChange={v => updateField('state', v)} placeholder="e.g. NY, ON, NSW" />
              <Field label="Postal code" value={form.postalCode} onChange={v => updateField('postalCode', v)} required />
              <Field label="Country (2-letter)" value={form.country} onChange={v => updateField('country', v.toUpperCase().slice(0, 2))} required />
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 dark:border-red-900/40 dark:bg-red-900/20 p-3 text-sm text-red-800 dark:text-red-200">
              {error}
            </div>
          )}
          {message && !error && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-900/40 dark:bg-emerald-900/20 p-3 text-sm text-emerald-800 dark:text-emerald-200">
              {message}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-lg bg-[#DC143C] hover:bg-[#B91C1C] text-white font-semibold text-sm shadow disabled:opacity-60"
          >
            {saving ? 'Saving…' : saved ? 'Update payment method' : 'Save payment method'}
          </button>
        </form>
      </div>
    </DashboardShell>
  )
}

function Field({
  label, value, onChange, required, placeholder, type,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  required?: boolean
  placeholder?: string
  type?: string
}) {
  return (
    <div>
      <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <input
        type={type || 'text'}
        value={value}
        onChange={e => onChange(e.target.value)}
        required={required}
        placeholder={placeholder}
        autoComplete="off"
        className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
      />
    </div>
  )
}
