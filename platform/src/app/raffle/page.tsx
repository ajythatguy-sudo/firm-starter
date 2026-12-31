'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useState } from 'react'
import Link from 'next/link'

interface Raffle {
  id: string
  title: string
  prizeLabel: string | null
}

export default function RafflePage() {
  const [raffle, setRaffle] = useState<Raffle | null>(null)
  const [entryCount, setEntryCount] = useState(0)
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [status, setStatus] = useState<{ kind: 'success' | 'duplicate' | 'error'; message: string } | null>(null)

  const load = () => {
    fetch('/api/live-raffle/active')
      .then(r => r.json())
      .then(d => {
        setRaffle(d.raffle || null)
        setEntryCount(d.entryCount || 0)
      })
      .catch(() => setRaffle(null))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    load()
    const t = setInterval(load, 8000)
    return () => clearInterval(t)
  }, [])

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!email.trim() || submitting) return
    setSubmitting(true)
    setStatus(null)
    try {
      const res = await fetch('/api/live-raffle/enter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStatus({ kind: 'error', message: data.error || 'Could not enter — try again.' })
      } else if (data.alreadyEntered) {
        setStatus({ kind: 'duplicate', message: "You're already in — good luck!" })
      } else {
        setStatus({ kind: 'success', message: "You're entered. Stay on the stream for the draw!" })
        setEmail('')
        load()
      }
    } catch {
      setStatus({ kind: 'error', message: 'Network error. Try again.' })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-[#0F172A] via-[#1E1B4B] to-[#0F172A] text-white">
      <header className="px-4 sm:px-6 py-4 flex items-center justify-between max-w-6xl mx-auto">
        <Link href="/" className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-red-500 to-red-700 flex items-center justify-center font-black text-sm shadow-lg shadow-red-600/30">R</div>
          <div className="font-semibold text-sm">{BRAND.name}</div>
        </Link>
        <Link href="/accounts" className="text-xs sm:text-sm font-semibold text-white/70 hover:text-white transition-colors">Plans</Link>
      </header>

      <section className="px-4 sm:px-6 pt-10 sm:pt-16 pb-12 max-w-3xl mx-auto text-center">
        {loading ? (
          <div className="py-24 text-white/40">Loading…</div>
        ) : !raffle ? (
          <>
            <div className="text-5xl mb-4">📺</div>
            <h1 className="text-3xl sm:text-5xl font-black mb-3">No live raffle right now</h1>
            <p className="text-white/70 mb-8">
              We run free email raffles every Sunday during the Discord livestream. Drop in then to enter.
            </p>
            <Link href="/accounts" className="inline-flex items-center gap-2 bg-gradient-to-r from-red-500 to-red-700 text-white font-bold px-8 py-4 rounded-xl shadow-lg">
              See plans
            </Link>
          </>
        ) : (
          <>
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-red-500/20 border border-red-400/40 mb-5">
              <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
              <span className="text-[10px] sm:text-xs font-bold uppercase tracking-widest text-red-200">Live now</span>
            </div>

            <h1 className="text-4xl sm:text-6xl font-black mb-3 leading-[1.05]">
              {raffle.title}
            </h1>
            {raffle.prizeLabel && (
              <p className="text-lg sm:text-2xl text-white/85 font-semibold mb-8">
                <span className="bg-gradient-to-r from-amber-300 to-red-400 bg-clip-text text-transparent">{raffle.prizeLabel}</span>
              </p>
            )}

            <form onSubmit={onSubmit} className="max-w-md mx-auto">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  required
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="flex-1 px-4 py-3 rounded-xl bg-white/10 border border-white/20 text-white placeholder:text-white/40 focus:outline-none focus:border-red-400 focus:bg-white/15"
                  disabled={submitting}
                />
                <button
                  type="submit"
                  disabled={submitting || !email.trim()}
                  className="px-6 py-3 bg-gradient-to-r from-red-500 to-red-700 text-white font-black rounded-xl shadow-lg disabled:opacity-50 disabled:cursor-not-allowed hover:scale-[1.02] transition-transform"
                >
                  {submitting ? 'Entering…' : 'Enter'}
                </button>
              </div>
              {status && (
                <div className={`mt-4 text-sm font-semibold ${
                  status.kind === 'success' ? 'text-emerald-300'
                  : status.kind === 'duplicate' ? 'text-amber-300'
                  : 'text-rose-300'
                }`}>
                  {status.message}
                </div>
              )}
            </form>

            <p className="text-xs text-white/40 mt-6">
              {entryCount.toLocaleString()} {entryCount === 1 ? 'person has' : 'people have'} entered. We&apos;ll draw on the livestream — winners contacted at the email above.
            </p>
          </>
        )}
      </section>
    </div>
  )
}
