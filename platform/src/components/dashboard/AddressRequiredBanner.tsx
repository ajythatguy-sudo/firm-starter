'use client'

import { useState } from 'react'
import { ALLOWED_COUNTRY_OPTIONS } from '@/lib/countries'

export interface AddressFields {
  phone?: string | null
  country?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
}

interface Props {
  user: AddressFields
  onSaved: () => void

  autoOpen?: boolean
}

export function isAddressIncomplete(user: AddressFields): boolean {
  if (!user.phone?.trim()) return true
  if (!user.country?.trim()) return true
  if (!user.address?.trim()) return true
  if (!user.city?.trim()) return true
  if (!user.postalCode?.trim()) return true
  const c = (user.country || '').toUpperCase().trim()
  const requiresState = c === 'US' || c === 'USA' || c === 'CA' || c === 'CANADA'
  if (requiresState && !user.state?.trim()) return true
  return false
}

export default function AddressRequiredBanner({ user, onSaved, autoOpen = false }: Props) {
  const [open, setOpen] = useState(autoOpen)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState({
    phone: user.phone || '',
    country: user.country || 'US',
    address: user.address || '',
    city: user.city || '',
    state: user.state || '',
    postalCode: user.postalCode || '',
  })

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setError('')
    setSaving(true)
    try {
      const res = await fetch('/api/settings/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: form.phone.trim(),
          country: form.country.trim(),
          address: form.address.trim(),
          city: form.city.trim(),
          state: form.state.trim(),
          postalCode: form.postalCode.trim(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Save failed')
      setOpen(false)
      onSaved()
    } catch (err: any) {
      setError(err?.message || 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const stateRequired = form.country.toUpperCase() === 'US' || form.country.toUpperCase() === 'CA'

  return (
    <div className="rounded-xl border border-amber-300 bg-gradient-to-br from-amber-50 to-orange-50 dark:border-amber-700/50 dark:from-amber-950/30 dark:to-orange-950/30 p-4 sm:p-5 mb-5">
      <div className="flex items-start gap-3">
        <div className="w-8 h-8 rounded-full bg-amber-100 dark:bg-amber-900/50 flex items-center justify-center flex-shrink-0">
          <svg className="w-4 h-4 text-amber-700 dark:text-amber-300" fill="none" viewBox="0 0 24 24" strokeWidth={2.2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 16.657L13.414 20.9a2 2 0 01-2.828 0l-4.243-4.243a8 8 0 1111.314 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-amber-900 dark:text-amber-200 text-sm">
            Add your address to unlock trading accounts
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
            We need your mailing address to provision your funded trading account with our brokerage partner. One-time setup — takes 30 seconds.
          </p>
          {!open && (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="mt-3 inline-flex items-center px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold rounded-lg transition-colors"
            >
              Add address
            </button>
          )}
        </div>
      </div>

      {open && (
        <form onSubmit={save} className="mt-4 space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Phone</label>
            <input
              type="tel"
              autoComplete="tel"
              className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="+1 555 123 4567"
              maxLength={30}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Country</label>
            <select
              className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
              value={form.country}
              onChange={(e) => setForm({ ...form, country: e.target.value, state: '' })}
              required
            >
              {ALLOWED_COUNTRY_OPTIONS.map(c => (
                <option key={c.code} value={c.code}>{c.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Street address</label>
            <input
              type="text"
              autoComplete="street-address"
              className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="123 Main Street"
              maxLength={250}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">City</label>
              <input
                type="text"
                autoComplete="address-level2"
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                maxLength={100}
                required
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                State / Province {stateRequired && <span className="text-red-500">*</span>}
              </label>
              <input
                type="text"
                autoComplete="address-level1"
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value })}
                placeholder={form.country === 'US' ? 'California' : form.country === 'CA' ? 'Ontario' : ''}
                maxLength={100}
                required={stateRequired}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">Postal / ZIP code</label>
            <input
              type="text"
              autoComplete="postal-code"
              className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
              value={form.postalCode}
              onChange={(e) => setForm({ ...form, postalCode: e.target.value })}
              maxLength={20}
              required
            />
          </div>

          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-sm font-semibold rounded-lg transition-colors"
            >
              {saving ? 'Saving…' : 'Save address'}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={saving}
              className="px-4 py-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
