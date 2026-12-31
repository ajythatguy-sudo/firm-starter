'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useState, useRef } from 'react'
import { useParams } from 'next/navigation'

interface Giveaway {
  id: string
  title: string
  prizeLabel: string | null
  status: string
  winnerUserId: string | null
  endsAt: string
}

interface Participant {
  userId: string
  email: string
  name: string | null
  surname: string | null
  tickets: number
  entries: number
}

interface Stats {
  totalTickets: number
  uniqueParticipants: number
  totalEntries: number
}

interface Winner {
  userId: string
  entryId: string
  ticketCount: number
  name: string | null
  email: string | null
}

export default function LiveDrawPage() {
  const params = useParams<{ id: string }>()
  const giveawayId = params?.id
  const [giveaway, setGiveaway] = useState<Giveaway | null>(null)
  const [stats, setStats] = useState<Stats | null>(null)
  const [participants, setParticipants] = useState<Participant[]>([])
  const [winner, setWinner] = useState<Winner | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [drumName, setDrumName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const drumRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    if (!giveawayId) return
    fetch(`/api/admin/giveaway/${giveawayId}/entries`)
      .then(r => r.json())
      .then(data => {
        if (data.error) {
          setError(data.error)
          return
        }
        setGiveaway(data.giveaway)
        setStats({
          totalTickets: data.stats?.totalTickets || 0,
          uniqueParticipants: data.stats?.uniqueParticipants || 0,
          totalEntries: data.stats?.totalEntries || 0,
        })
        setParticipants(data.participants || [])
      })
      .catch(err => setError(err?.message || 'Failed to load'))
  }, [giveawayId])

  const startDraw = async () => {
    if (!giveawayId || drawing) return
    if (!confirm('Start the draw? This is final once a winner is locked in.')) return
    setDrawing(true)
    setWinner(null)

    const drumStart = Date.now()
    const drumDuration = 5000
    const tick = () => {
      if (participants.length === 0) return
      const elapsed = Date.now() - drumStart
      const pct = Math.min(1, elapsed / drumDuration)

      const interval = 50 + Math.round(300 * pct * pct)
      const random = participants[Math.floor(Math.random() * participants.length)]
      const fullName = `${random.name ?? 'Trader'} ${random.surname ?? ''}`.trim()
      setDrumName(fullName)
      if (elapsed < drumDuration) {
        drumRef.current = setTimeout(tick, interval)
      }
    }
    tick()

    try {

      const [drawRes] = await Promise.all([
        fetch(`/api/admin/giveaway/${giveawayId}/draw`, { method: 'POST' }),
        new Promise(r => setTimeout(r, drumDuration)),
      ])
      const data = await drawRes.json()
      if (drumRef.current) clearTimeout(drumRef.current)
      if (!drawRes.ok) {
        setError(data.error || 'Draw failed')
        setDrawing(false)
        setDrumName(null)
        return
      }
      setWinner(data.winner)
      setDrumName(null)

      setTimeout(() => fireConfetti(), 200)
    } catch (err: any) {
      if (drumRef.current) clearTimeout(drumRef.current)
      setError(err?.message || 'Draw failed')
      setDrawing(false)
      setDrumName(null)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-zinc-950 via-zinc-900 to-black text-white flex flex-col">
      { }
      <header className="px-6 py-4 border-b border-white/10 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-red-500 to-red-700 flex items-center justify-center font-black shadow-lg shadow-red-600/30">R</div>
          <div>
            <div className="text-xs uppercase tracking-widest text-red-400 font-bold">Live Drawing</div>
            <div className="text-sm font-semibold">{giveaway?.title || 'Loading…'}</div>
          </div>
        </div>
        {stats && (
          <div className="hidden md:flex items-center gap-6 text-xs">
            <div><span className="text-white/50">Pool:</span> <span className="font-bold tabular-nums">{stats.totalTickets.toLocaleString()}</span></div>
            <div><span className="text-white/50">Participants:</span> <span className="font-bold tabular-nums">{stats.uniqueParticipants.toLocaleString()}</span></div>
            <div><span className="text-white/50">Entries:</span> <span className="font-bold tabular-nums">{stats.totalEntries.toLocaleString()}</span></div>
          </div>
        )}
      </header>

      <main className="flex-1 flex flex-col items-center justify-center px-6 py-12">
        {

 }
        <div className="mb-6 px-5 py-4 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200 text-sm font-medium max-w-2xl text-center">
          <div className="font-bold uppercase tracking-widest text-amber-300 text-xs mb-1">Random draw — not for the judged skill contest</div>
          This tool selects a winner by weighted RANDOM draw. The prize promotion is a judged skill contest (winner chosen by {BRAND.name} judges on merit, no random draw). Do not run this draw for that contest. A manual judged-pick flow is required first.
        </div>

        {error && (
          <div className="mb-6 px-5 py-3 rounded-lg bg-red-500/15 border border-red-500/30 text-red-300 text-sm font-medium">
            {error}
          </div>
        )}

        {giveaway?.prizeLabel && !winner && !drawing && (
          <div className="text-center mb-10">
            <div className="text-xs uppercase tracking-[0.4em] text-white/50 font-bold mb-3">Drawing for</div>
            <div className="text-5xl sm:text-7xl lg:text-8xl font-black bg-gradient-to-r from-red-400 via-red-500 to-amber-400 bg-clip-text text-transparent">
              {giveaway.prizeLabel}
            </div>
          </div>
        )}

        { }
        {drawing && !winner && (
          <div className="text-center">
            <div className="text-xs uppercase tracking-[0.4em] text-white/50 font-bold mb-4">Drawing winner…</div>
            <div className="text-5xl sm:text-7xl lg:text-8xl font-black tabular-nums min-h-[1.2em] flex items-center justify-center">
              {drumName || '—'}
            </div>
            <div className="mt-8 flex justify-center gap-1">
              {[0, 1, 2, 3, 4].map(i => (
                <span key={i} className="w-2 h-2 rounded-full bg-red-500 animate-pulse" style={{ animationDelay: `${i * 100}ms` }} />
              ))}
            </div>
          </div>
        )}

        { }
        {winner && (
          <div className="text-center animate-in fade-in zoom-in duration-500">
            <div className="text-7xl sm:text-9xl mb-6">🎉</div>
            <div className="text-xs uppercase tracking-[0.4em] text-emerald-400 font-bold mb-3">The winner is</div>
            <div className="text-5xl sm:text-7xl lg:text-8xl font-black mb-4 bg-gradient-to-r from-emerald-300 via-emerald-400 to-emerald-500 bg-clip-text text-transparent">
              {winner.name || 'Trader'}
            </div>
            {winner.email && (
              <div className="text-base sm:text-xl text-white/70 font-mono mb-6">{winner.email}</div>
            )}
            <div className="inline-flex items-center gap-3 px-5 py-3 rounded-full bg-emerald-500/10 border border-emerald-400/30">
              <span className="text-xs uppercase tracking-widest text-emerald-300 font-bold">Won with</span>
              <span className="font-mono text-base font-bold text-white">{winner.ticketCount.toLocaleString()} tickets</span>
            </div>
            {giveaway?.prizeLabel && (
              <div className="mt-8 text-2xl sm:text-3xl font-black text-white/90">
                gets the <span className="text-amber-300">{giveaway.prizeLabel}</span>
              </div>
            )}
          </div>
        )}

        { }
        {!drawing && !winner && participants.length > 0 && (
          <div className="mt-12 max-w-2xl w-full">
            <div className="text-xs uppercase tracking-[0.3em] text-white/40 font-bold mb-3 text-center">Top ticket holders</div>
            <div className="space-y-1.5">
              {participants.slice(0, 5).map((p, i) => (
                <div key={p.userId} className="flex items-center justify-between text-sm py-2 px-4 rounded-lg bg-white/5 border border-white/10">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-white/40 w-6">#{i + 1}</span>
                    <span className="font-semibold">{p.name} {p.surname?.charAt(0)}.</span>
                  </div>
                  <span className="font-mono text-xs text-white/70">{p.tickets.toLocaleString()} tickets</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>

      { }
      <footer className="px-6 py-6 border-t border-white/10 flex justify-center">
        {giveaway?.status === 'ended' && giveaway.winnerUserId && !winner ? (
          <div className="text-sm text-white/50">This giveaway has already been drawn.</div>
        ) : (
          <button
            onClick={startDraw}
            disabled={drawing || !!winner || !stats || stats.totalTickets === 0}
            className="px-12 sm:px-16 py-4 sm:py-5 rounded-xl bg-gradient-to-r from-red-500 via-red-600 to-red-700 text-white font-black text-lg sm:text-xl uppercase tracking-widest shadow-[0_16px_48px_rgba(220,20,60,0.5)] hover:shadow-[0_20px_56px_rgba(220,20,60,0.6)] hover:scale-105 transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:scale-100"
          >
            {drawing ? 'Drawing…' : winner ? 'Winner Locked In' : 'Draw Winner'}
          </button>
        )}
      </footer>
    </div>
  )
}

function fireConfetti() {
  if (typeof document === 'undefined') return
  const colors = ['#10B981', '#34D399', '#DC143C', '#FBBF24', '#F472B6']
  const root = document.body
  for (let i = 0; i < 80; i++) {
    const piece = document.createElement('div')
    piece.style.cssText = `
      position: fixed;
      top: -10px;
      left: ${Math.random() * 100}vw;
      width: 8px;
      height: 14px;
      background: ${colors[i % colors.length]};
      transform: rotate(${Math.random() * 360}deg);
      z-index: 9999;
      pointer-events: none;
      transition: top 3s cubic-bezier(0.4, 0.4, 0.6, 1), transform 3s linear, opacity 3s ease-out;
    `
    root.appendChild(piece)
    requestAnimationFrame(() => {
      piece.style.top = `${100 + Math.random() * 20}vh`
      piece.style.transform = `rotate(${Math.random() * 1080}deg) translateX(${(Math.random() - 0.5) * 200}px)`
      piece.style.opacity = '0'
    })
    setTimeout(() => piece.remove(), 3500)
  }
}
