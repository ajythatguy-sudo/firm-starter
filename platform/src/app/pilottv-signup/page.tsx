'use client'

import { BRAND } from '@/config/brand'
import { useState } from 'react'
import Link from 'next/link'

type Languages = 'english' | 'spanish' | 'both'

export default function PilotTVSignupPage() {
  const [discordUsername, setDiscordUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [payoutAmount, setPayoutAmount] = useState('')
  const [languages, setLanguages] = useState<Languages>('english')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [status, setStatus] = useState<{ kind: 'success' | 'error'; message: string } | null>(null)

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (submitting) return
    const username = discordUsername.trim()
    if (!username) {
      setStatus({ kind: 'error', message: 'Discord username is required.' })
      return
    }
    setSubmitting(true)
    setStatus(null)
    try {
      const res = await fetch('/api/pilottv-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discordUsername: username,
          displayName: displayName.trim() || null,
          email: email.trim() || null,
          payoutAmount: payoutAmount ? Number(payoutAmount) : null,
          languages,
          notes: notes.trim() || null,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStatus({ kind: 'error', message: data.error || 'Could not submit — try again.' })
      } else {
        setStatus({
          kind: 'success',
          message: "You're on the list. We'll DM you on Discord with a show date.",
        })
        setDiscordUsername('')
        setDisplayName('')
        setEmail('')
        setPayoutAmount('')
        setNotes('')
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
        <Link href="/dashboard/payouts" className="text-xs sm:text-sm font-semibold text-white/70 hover:text-white transition-colors">My payouts</Link>
      </header>

      <section className="px-4 sm:px-6 pt-10 sm:pt-14 pb-16 max-w-2xl mx-auto">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-red-500/20 border border-red-400/40 mb-5">
            <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-widest text-red-200">PilotTV · 2:50–3:50pm PT</span>
          </div>
          <h1 className="text-3xl sm:text-5xl font-black mb-3 leading-[1.05]">Come on the show.</h1>
          <p className="text-white/70 text-sm sm:text-base max-w-lg mx-auto">
            Funded traders only. Tell us about your payout live on PilotTV — drop your details below and we&apos;ll DM you on Discord with a slot.
          </p>
        </div>

        <form
          onSubmit={onSubmit}
          className="bg-white/5 border border-white/10 rounded-2xl p-5 sm:p-7 space-y-5 backdrop-blur"
        >
          <div>
            <label className="block text-xs font-semibold text-white/80 mb-1.5">
              Discord username <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              required
              value={discordUsername}
              onChange={e => setDiscordUsername(e.target.value)}
              placeholder="yourname or yourname#1234"
              maxLength={64}
              className="w-full px-3.5 py-2.5 rounded-lg bg-white/10 border border-white/20 text-white placeholder:text-white/30 focus:outline-none focus:border-red-400 focus:bg-white/15 text-sm"
              disabled={submitting}
            />
            <p className="text-[11px] text-white/40 mt-1">This is how we&apos;ll reach you to schedule the appearance.</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-white/80 mb-1.5">Your name</label>
              <input
                type="text"
                value={displayName}
                onChange={e => setDisplayName(e.target.value)}
                placeholder="First name or alias"
                maxLength={120}
                className="w-full px-3.5 py-2.5 rounded-lg bg-white/10 border border-white/20 text-white placeholder:text-white/30 focus:outline-none focus:border-red-400 focus:bg-white/15 text-sm"
                disabled={submitting}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-white/80 mb-1.5">Email</label>
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="you@example.com"
                maxLength={255}
                className="w-full px-3.5 py-2.5 rounded-lg bg-white/10 border border-white/20 text-white placeholder:text-white/30 focus:outline-none focus:border-red-400 focus:bg-white/15 text-sm"
                disabled={submitting}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-white/80 mb-1.5">Payout amount (optional)</label>
            <input
              type="number"
              min={0}
              step="1"
              value={payoutAmount}
              onChange={e => setPayoutAmount(e.target.value)}
              placeholder="e.g. 1500"
              className="w-full px-3.5 py-2.5 rounded-lg bg-white/10 border border-white/20 text-white placeholder:text-white/30 focus:outline-none focus:border-red-400 focus:bg-white/15 text-sm"
              disabled={submitting}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-white/80 mb-2">
              Languages spoken <span className="text-red-400">*</span>
            </label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { v: 'english', label: 'English' },
                { v: 'spanish', label: 'Spanish' },
                { v: 'both', label: 'Both' },
              ] as Array<{ v: Languages; label: string }>).map(opt => (
                <button
                  type="button"
                  key={opt.v}
                  onClick={() => setLanguages(opt.v)}
                  disabled={submitting}
                  className={`px-3 py-2.5 rounded-lg border text-sm font-semibold transition-all ${
                    languages === opt.v
                      ? 'bg-red-500/20 border-red-400/60 text-white'
                      : 'bg-white/5 border-white/15 text-white/70 hover:bg-white/10'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-white/40 mt-1.5">English, Spanish, and bilingual traders are all welcome.</p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-white/80 mb-1.5">Anything else? (optional)</label>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="What you want to talk about, time-zone constraints, etc."
              rows={3}
              maxLength={2000}
              className="w-full px-3.5 py-2.5 rounded-lg bg-white/10 border border-white/20 text-white placeholder:text-white/30 focus:outline-none focus:border-red-400 focus:bg-white/15 text-sm resize-y"
              disabled={submitting}
            />
          </div>

          <button
            type="submit"
            disabled={submitting || !discordUsername.trim()}
            className="w-full px-6 py-3 bg-gradient-to-r from-red-500 to-red-700 text-white font-black rounded-xl shadow-lg disabled:opacity-50 disabled:cursor-not-allowed hover:scale-[1.01] transition-transform"
          >
            {submitting ? 'Submitting…' : 'Sign me up'}
          </button>

          {status && (
            <div
              className={`text-sm font-semibold text-center ${
                status.kind === 'success' ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {status.message}
            </div>
          )}
        </form>

        <p className="text-[11px] text-white/40 text-center mt-5">
          PilotTV airs live 2:50pm–3:50pm PT. We&apos;ll DM you on Discord with a confirmed slot.
        </p>
      </section>
    </div>
  )
}
