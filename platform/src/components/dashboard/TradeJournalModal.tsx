'use client'

import { useEffect, useState, useRef } from 'react'

interface TradeSummary {
  id: string
  symbol: string | null
  side: string | null
  quantity: number | null
  pnl: number | null
  closedAt: string | null
  createdAt: string
}

interface TradeJournalEntry {
  id: string
  tradeId: string
  strategy: string | null
  notes: string | null
  screenshotUrl: string | null
  createdAt: string
  updatedAt: string
}

export default function TradeJournalModal({
  trade,
  onClose,
  onSaved,
}: {
  trade: TradeSummary
  onClose: () => void
  onSaved?: (entry: TradeJournalEntry | null) => void
}) {
  const [loading, setLoading] = useState(true)
  const [strategy, setStrategy] = useState('')
  const [notes, setNotes] = useState('')
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null)
  const [knownStrategies, setKnownStrategies] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [entryRes, stratsRes] = await Promise.all([
          fetch(`/api/trades/${trade.id}/journal`, { cache: 'no-store' }),
          fetch('/api/trades/strategies', { cache: 'no-store' }),
        ])
        if (cancelled) return
        if (entryRes.ok) {
          const data = await entryRes.json()
          if (data.entry) {
            setStrategy(data.entry.strategy || '')
            setNotes(data.entry.notes || '')
            setScreenshotUrl(data.entry.screenshotUrl || null)
          }
        }
        if (stratsRes.ok) {
          const data = await stratsRes.json()
          setKnownStrategies(Array.isArray(data.strategies) ? data.strategies : [])
        }
      } catch {

      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [trade.id])

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null)
    const f = e.target.files?.[0]
    if (!f) return
    if (!/^image\/(png|jpe?g|gif|webp)$/.test(f.type)) {
      setError('Screenshot must be PNG, JPG, GIF, or WebP')
      return
    }

    try {
      const dataUrl = await resizeImageToDataUrl(f, 1280)

      if (dataUrl.length > 700_000) {
        setError('Screenshot is too large even after resize. Try a smaller image.')
        return
      }
      setScreenshotUrl(dataUrl)
    } catch (err: any) {
      setError(err?.message || 'Failed to read screenshot')
    }
  }

  const save = async () => {
    setError(null)
    setSuccess(false)
    if (!strategy.trim() && !notes.trim() && !screenshotUrl) {
      setError('Add a strategy tag, notes, or a screenshot before saving.')
      return
    }
    setSaving(true)
    try {
      const res = await fetch(`/api/trades/${trade.id}/journal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strategy: strategy.trim() || null,
          notes: notes.trim() || null,
          screenshotUrl,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to save')
      setSuccess(true)
      if (onSaved) onSaved(data.entry)

      setTimeout(() => onClose(), 900)
    } catch (err: any) {
      setError(err?.message || 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4">
      <div className="w-full sm:max-w-lg bg-white dark:bg-slate-900 sm:rounded-2xl rounded-t-2xl shadow-2xl border border-slate-200 dark:border-slate-800 max-h-[92vh] overflow-y-auto">
        { }
        <div className="sticky top-0 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 px-4 lg:px-5 py-3.5 flex items-center justify-between">
          <div className="min-w-0">
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">Trade journal</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {trade.symbol || '—'}
              {trade.side ? <> · <span className={trade.side.toUpperCase() === 'BUY' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>{trade.side.toUpperCase()}</span></> : null}
              {trade.quantity != null ? <> · ×{trade.quantity}</> : null}
              {trade.pnl != null ? (
                <> · <span className={trade.pnl >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>{trade.pnl >= 0 ? '+' : ''}${trade.pnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></>
              ) : null}
            </p>
          </div>
          <button onClick={onClose} className="p-2 -mr-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200" aria-label="Close">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            <div className="skeleton h-10 rounded-lg" />
            <div className="skeleton h-32 rounded-lg" />
            <div className="skeleton h-10 w-24 rounded-lg" />
          </div>
        ) : (
          <div className="p-4 lg:p-5 space-y-4">
            { }
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Strategy</label>
              <input
                type="text"
                placeholder="e.g. ORB · Mean reversion · News fade"
                value={strategy}
                onChange={(e) => setStrategy(e.target.value)}
                maxLength={60}
                list="known-strategies"
                className="w-full px-3 py-2.5 min-h-[44px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500"
              />
              <datalist id="known-strategies">
                {knownStrategies.map((s) => <option key={s} value={s} />)}
              </datalist>
              {knownStrategies.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {knownStrategies.slice(0, 8).map((s) => (
                    <button
                      type="button"
                      key={s}
                      onClick={() => setStrategy(s)}
                      className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>

            { }
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Notes</label>
              <textarea
                placeholder="What was the setup? What worked, what didn't?"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={5}
                maxLength={8000}
                className="w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-red-500 focus:border-red-500 resize-y min-h-[120px]"
              />
              <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-1 text-right">{notes.length} / 8000</p>
            </div>

            { }
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Screenshot</label>
              {screenshotUrl ? (
                <div className="relative">
                  <img src={screenshotUrl} alt="Trade screenshot" className="w-full h-auto rounded-lg border border-slate-200 dark:border-slate-700" />
                  <button
                    type="button"
                    onClick={() => { setScreenshotUrl(null); if (fileInputRef.current) fileInputRef.current.value = '' }}
                    className="absolute top-2 right-2 px-2 py-1 text-xs font-medium rounded bg-black/70 text-white hover:bg-black/90"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <label className="flex items-center justify-center gap-2 px-4 py-6 border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer hover:border-slate-300 dark:hover:border-slate-600 text-slate-500 dark:text-slate-400 text-sm">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                  Tap to attach chart screenshot (PNG / JPG)
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
              )}
              <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-1">Resized to 1280px max width, stored as base64.</p>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 text-sm text-red-700 dark:text-red-300">
                {error}
              </div>
            )}
            {success && (
              <div className="p-3 rounded-lg bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-900/40 text-sm text-green-700 dark:text-green-300">
                Saved.
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <button
                onClick={save}
                disabled={saving}
                className="flex-1 py-3 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white font-semibold rounded-xl min-h-[48px]"
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button
                onClick={onClose}
                disabled={saving}
                className="px-4 py-3 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl min-h-[48px]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

async function resizeImageToDataUrl(file: File, maxWidth: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        const ratio = Math.min(1, maxWidth / img.width)
        const w = Math.round(img.width * ratio)
        const h = Math.round(img.height * ratio)
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('Canvas not supported'))
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/jpeg', 0.85))
      }
      img.onerror = () => reject(new Error('Could not read image'))
      img.src = String(reader.result)
    }
    reader.onerror = () => reject(new Error('Could not read file'))
    reader.readAsDataURL(file)
  })
}
