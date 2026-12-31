'use client'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import DashboardShell from '@/components/DashboardShell'

type FormType = 'w9' | 'w8ben'

type TaxFormStatus = {
  onFile: boolean
  formType: FormType | null
  fileName: string | null
  uploadedAt: string | null
}

const MAX_MB = 4

export default function TaxFormPage() {
  const router = useRouter()
  const [isAdmin, setIsAdmin] = useState(false)
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<TaxFormStatus | null>(null)
  const [formType, setFormType] = useState<FormType>('w9')
  const [file, setFile] = useState<File | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const meRes = await fetch('/api/auth/me')
        if (!meRes.ok) { router.push('/login'); return }
        const meData = await meRes.json()
        if (cancelled) return
        setIsAdmin(!!meData.user?.isAdmin)
        const res = await fetch('/api/affiliate/tax-form')
        if (res.ok) {
          const data: TaxFormStatus = await res.json()
          if (cancelled) return
          setStatus(data)
          if (data.formType) setFormType(data.formType)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [router])

  const onPickFile = (f: File | null) => {
    setError(null)
    setMessage(null)
    if (f && f.size > MAX_MB * 1024 * 1024) {
      setError(`File is too large — max ${MAX_MB} MB.`)
      setFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    setFile(f)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!file) { setError('Choose your signed form to upload.'); return }
    setUploading(true)
    setMessage(null)
    setError(null)
    try {
      const body = new FormData()
      body.append('formType', formType)
      body.append('file', file)

      const res = await fetch('/api/affiliate/tax-form', { method: 'POST', body })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error || 'Upload failed')
      } else {
        setMessage(
          data.freedUsd > 0
            ? `Received — thank you. Your held balance of $${Number(data.freedUsd).toLocaleString('en-US', { minimumFractionDigits: 2 })} is cleared and will pay on the next monthly run.`
            : 'Received — thank you. Your tax form is on file.',
        )
        setFile(null)
        if (fileInputRef.current) fileInputRef.current.value = ''
        const refresh = await fetch('/api/affiliate/tax-form')
        if (refresh.ok) setStatus(await refresh.json())
      }
    } catch {
      setError('Network error — try again')
    } finally {
      setUploading(false)
    }
  }

  if (loading) {
    return (
      <DashboardShell isAdmin={isAdmin}>
        <div className="p-6 text-sm text-slate-500">Loading…</div>
      </DashboardShell>
    )
  }

  const blankFormUrl = formType === 'w9'
    ? 'https://www.irs.gov/pub/irs-pdf/fw9.pdf'
    : 'https://www.irs.gov/pub/irs-pdf/fw8ben.pdf'

  return (
    <DashboardShell isAdmin={isAdmin}>
      <div className="p-4 lg:p-8 max-w-3xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold">Tax Form</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Once your affiliate earnings cross $2,000 lifetime, the IRS requires a tax form on file before we can pay you.
            Upload your signed form here — your payout releases automatically.
          </p>
        </div>

        { }
        <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-900/20 p-4 mb-6">
          <div className="text-sm font-semibold text-amber-900 dark:text-amber-200">Which form?</div>
          <ul className="mt-2 text-sm text-amber-900/80 dark:text-amber-100/80 list-disc list-inside space-y-1">
            <li><strong>US person</strong> (citizen / resident / US business) → <strong>Form W-9</strong>.</li>
            <li><strong>Outside the US</strong> → <strong>Form W-8BEN</strong>.</li>
            <li>Download the form below, complete &amp; sign it, then upload it here (PDF, PNG, or JPG · max {MAX_MB} MB).</li>
          </ul>
        </div>

        {status?.onFile && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-900/40 dark:bg-emerald-900/20 p-4 mb-6 text-sm">
            <div className="font-semibold text-emerald-900 dark:text-emerald-200">On file</div>
            <div className="mt-1 text-emerald-900/80 dark:text-emerald-100/80">
              {status.formType ? status.formType.toUpperCase() : 'Tax form'}
              {status.fileName ? ` · ${status.fileName}` : ''}
              {status.uploadedAt ? ` · uploaded ${new Date(status.uploadedAt).toLocaleDateString()}` : ''}
            </div>
            <div className="mt-1 text-xs text-emerald-700/70 dark:text-emerald-200/60">
              You can re-upload below to replace it.
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          { }
          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Form type</label>
            <div className="mt-2 inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
              <button
                type="button"
                onClick={() => setFormType('w9')}
                className={`px-4 py-2 text-sm font-medium ${formType === 'w9' ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}
              >
                W-9 (US)
              </button>
              <button
                type="button"
                onClick={() => setFormType('w8ben')}
                className={`px-4 py-2 text-sm font-medium ${formType === 'w8ben' ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-white text-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}
              >
                W-8BEN (non-US)
              </button>
            </div>
          </div>

          { }
          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Step 1 — Download &amp; sign</label>
            <div className="mt-2">
              <a
                href={blankFormUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Download blank {formType === 'w9' ? 'W-9' : 'W-8BEN'} (IRS PDF)
              </a>
              <p className="text-[11px] text-slate-400 mt-1.5">Opens the official form on irs.gov. Fill it out and sign it.</p>
            </div>
          </div>

          { }
          <div>
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Step 2 — Upload your signed form</label>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              onChange={e => onPickFile(e.target.files?.[0] ?? null)}
              className="mt-2 block w-full text-sm text-slate-600 dark:text-slate-300 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-slate-900 file:text-white dark:file:bg-white dark:file:text-slate-900 hover:file:opacity-90"
            />
            <p className="text-[11px] text-slate-400 mt-1.5">PDF, PNG, or JPG · max {MAX_MB} MB. Stored encrypted; only our team can read it.</p>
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
            disabled={uploading || !file}
            className="px-5 py-2.5 rounded-lg bg-[#DC143C] hover:bg-[#B91C1C] text-white font-semibold text-sm shadow disabled:opacity-60"
          >
            {uploading ? 'Uploading…' : status?.onFile ? 'Replace tax form' : 'Submit tax form'}
          </button>
        </form>
      </div>
    </DashboardShell>
  )
}
