'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'

interface Raffle {
  id: string
  title: string
  prizeLabel: string | null
  status: 'open' | 'closed'
  createdAt: string
  closedAt: string | null
}

type GrantStatus = 'granting' | 'granted' | 'queued' | 'failed' | 'orphaned' | null

const STALE_GRANTING_MS = 2 * 60 * 1000

interface Winner {
  id: number
  email: string
  position: number
  prizeLabel: string | null
  drawnAt: string
  grantStatus: GrantStatus
  grantedAccountId: string | null
  grantDetail: string | null
  grantedAt: string | null
}

function GrantBadge({ status }: { status: GrantStatus }) {
  if (status === 'granted') return <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-900/60 text-emerald-300">✓ Granted</span>
  if (status === 'queued') return <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-sky-900/60 text-sky-300">✉ Claim sent</span>
  if (status === 'granting') return <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-900/60 text-amber-300">Granting…</span>
  if (status === 'failed') return <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-900/60 text-rose-300">✗ Failed</span>
  if (status === 'orphaned') return <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-900/60 text-rose-200" title="Vol account created but our DB insert failed — needs manual reconcile, not a retry">⚠ Needs manual fix</span>
  return null
}

function isGrantable(w: Winner): boolean {
  if (!w.grantStatus || w.grantStatus === 'failed') return true
  if (w.grantStatus === 'granting' && w.grantedAt) {
    return Date.now() - new Date(w.grantedAt).getTime() > STALE_GRANTING_MS
  }
  return false
}

interface Coupon {
  id: string
  code: string
  discountRate: number
  description?: string
  useCount: number
  maxUses?: number
  active: boolean
  createdAt: string
}

export default function AdminLivePage() {
  const [raffle, setRaffle] = useState<Raffle | null>(null)
  const [entryCount, setEntryCount] = useState(0)
  const [winners, setWinners] = useState<Winner[]>([])
  const [recent, setRecent] = useState<Raffle[]>([])
  const [coupons, setCoupons] = useState<Coupon[]>([])
  const [loading, setLoading] = useState(true)
  const [drawCount, setDrawCount] = useState(1)
  const [drawPrize, setDrawPrize] = useState('')
  const [drawing, setDrawing] = useState(false)
  const [lastDrawn, setLastDrawn] = useState<Winner[]>([])
  const [granting, setGranting] = useState<Set<number>>(new Set())
  const [grantingAll, setGrantingAll] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)

  const [newTitle, setNewTitle] = useState('Sunday Livestream Giveaway')
  const [newPrize, setNewPrize] = useState('')

  const [flashCode, setFlashCode] = useState('')
  const [flashPercent, setFlashPercent] = useState(20)
  const [flashDescription, setFlashDescription] = useState('')

  const loadRaffle = useCallback(async () => {
    const res = await fetch('/api/admin/live-raffle')
    if (res.status === 401 || res.status === 403) {
      setAuthError('Admin only — sign in with an admin account.')
      setLoading(false)
      return
    }
    const data = await res.json().catch(() => ({}))
    setRaffle(data.active || null)
    setEntryCount(data.entryCount || 0)
    setWinners(data.winners || [])
    setRecent(data.recent || [])
    setLoading(false)
  }, [])

  const loadCoupons = useCallback(async () => {
    const res = await fetch('/api/admin/flash-sale')
    if (!res.ok) return
    const data = await res.json().catch(() => ({}))
    setCoupons(data.coupons || [])
  }, [])

  useEffect(() => {
    loadRaffle()
    loadCoupons()
    const t = setInterval(() => {
      loadRaffle()
    }, 5000)
    return () => clearInterval(t)
  }, [loadRaffle, loadCoupons])

  async function createRaffle() {
    if (!newTitle.trim()) return
    await fetch('/api/admin/live-raffle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create', title: newTitle.trim(), prizeLabel: newPrize.trim() || null }),
    })
    setLastDrawn([])
    loadRaffle()
  }

  async function closeRaffle() {
    if (!raffle) return
    if (!confirm('Close the current raffle? People can no longer enter, but you can still draw winners.')) return
    await fetch('/api/admin/live-raffle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'close', raffleId: raffle.id }),
    })
    loadRaffle()
  }

  async function resetWinners() {
    if (!raffle) return
    if (!confirm('Clear all winners drawn so far on this raffle? The entries themselves are kept.')) return
    await fetch('/api/admin/live-raffle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'resetWinners', raffleId: raffle.id }),
    })
    setLastDrawn([])
    loadRaffle()
  }

  async function wipeEntries() {
    if (!raffle) return
    if (!confirm(`Wipe ALL ${entryCount.toLocaleString()} entries on this raffle? This deletes every email submitted so far and any winners drawn from them. Cannot be undone.`)) return
    if (entryCount > 50 && !confirm(`Really wipe ${entryCount.toLocaleString()} entries? Type-confirm by clicking OK once more.`)) return
    await fetch('/api/admin/live-raffle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'clearEntries', raffleId: raffle.id }),
    })
    setLastDrawn([])
    loadRaffle()
  }

  async function drawWinners() {
    if (!raffle || drawing) return
    setDrawing(true)
    setLastDrawn([])
    try {
      const res = await fetch('/api/admin/live-raffle/draw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raffleId: raffle.id,
          count: drawCount,
          prizeLabel: drawPrize.trim() || null,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert(data.error || 'Could not draw winners')
      } else {
        setLastDrawn(data.winners || [])
        loadRaffle()
      }
    } finally {
      setDrawing(false)
    }
  }

  function liveWinner(id: number): Winner | undefined {
    return winners.find(w => w.id === id)
  }

  function grantControl(id: number) {
    const w = liveWinner(id)
    const status = w?.grantStatus ?? null
    if (w && !isGrantable(w)) return <GrantBadge status={status} />
    const inFlight = granting.has(id)
    const retry = status === 'failed' || status === 'granting'
    return (
      <button
        onClick={() => grantWinner(id)}
        disabled={inFlight || grantingAll}
        className="px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
      >
        {inFlight ? 'Granting…' : retry ? 'Retry $50K grant' : 'Grant $50K eval'}
      </button>
    )
  }

  async function grantWinner(winnerId: number) {
    if (!raffle || granting.has(winnerId)) return
    setGranting(prev => new Set(prev).add(winnerId))
    try {
      const res = await fetch('/api/admin/live-raffle/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raffleId: raffle.id, winnerId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert(data.error || 'Grant failed')
      } else {
        const r = (data.results || [])[0]
        if (r?.status === 'failed') alert(`Grant failed: ${r.detail || 'unknown error'}`)
      }
      await loadRaffle()
    } finally {
      setGranting(prev => { const n = new Set(prev); n.delete(winnerId); return n })
    }
  }

  async function grantAllWinners() {
    if (!raffle || grantingAll) return
    const grantable = winners.filter(isGrantable)
    if (grantable.length === 0) { alert('No ungranted winners to grant.'); return }
    if (!confirm(`Grant a free $50K activation eval to ${grantable.length} winner(s)?\n\nRegistered traders are provisioned immediately; everyone else gets a "claim your account" email.`)) return
    setGrantingAll(true)
    try {
      const res = await fetch('/api/admin/live-raffle/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raffleId: raffle.id, all: true }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert(data.error || 'Grant failed')
      } else {
        const results = data.results || []
        const failed = results.filter((r: any) => r.status === 'failed').length
        const orphaned = results.filter((r: any) => r.status === 'orphaned').length
        if (data.remaining > 0) alert(`Granted a batch — ${data.remaining} still pending (hit the time budget). Click "Grant all ungranted" again to continue.`)
        else if (orphaned > 0) alert(`Done — ${orphaned} winner(s) need manual fix (Vol account created but DB insert failed). ${failed > 0 ? `${failed} failed — use Retry.` : ''}`)
        else if (failed > 0) alert(`Done — ${failed} grant(s) failed. Use "Retry" on those rows.`)
      }
      await loadRaffle()
    } finally {
      setGrantingAll(false)
    }
  }

  async function downloadEntries() {
    if (!raffle) return
    const res = await fetch(`/api/admin/live-raffle/entries?raffleId=${encodeURIComponent(raffle.id)}`)
    const data = await res.json().catch(() => ({ entries: [] }))
    const entries: Array<{ email: string; createdAt: string }> = data.entries || []
    const csv = ['email,entered_at', ...entries.map(e => `${e.email},${e.createdAt}`)].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `raffle-entries-${raffle.id}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  async function createFlash() {
    const code = flashCode.trim().toUpperCase()
    if (!code) return
    const discountRate = Math.max(1, Math.min(99, Number(flashPercent))) / 100
    const res = await fetch('/api/admin/flash-sale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, discountRate, description: flashDescription.trim() || undefined }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      alert(data.error || 'Could not create flash code')
      return
    }
    setFlashCode('')
    setFlashDescription('')
    loadCoupons()
  }

  async function endFlash(couponId: string) {
    if (!confirm('End this flash sale? The code will be deleted and stop applying to new orders.')) return
    await fetch(`/api/admin/flash-sale?couponId=${encodeURIComponent(couponId)}`, { method: 'DELETE' })
    loadCoupons()
  }

  async function toggleFlash(couponId: string, active: boolean) {
    await fetch('/api/admin/flash-sale', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ couponId, active }),
    })
    loadCoupons()
  }

  if (authError) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
        <div className="text-center">
          <div className="text-3xl mb-2">🔒</div>
          <div className="font-bold mb-1">Admin only</div>
          <p className="text-slate-400 text-sm mb-4">{authError}</p>
          <Link href="/login" className="text-red-400 underline">Sign in</Link>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center">
        <div className="text-slate-500">Loading…</div>
      </div>
    )
  }

  const publicUrl = typeof window !== 'undefined' ? `${window.location.origin}/raffle` : '/raffle'
  const activeFlashes = coupons.filter(c => c.active)

  return (
    <div className="min-h-screen bg-slate-950 text-white p-4 sm:p-6">
      <div className="max-w-6xl mx-auto">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-black">Live Giveaway Control</h1>
            <p className="text-slate-400 text-sm mt-1">Run the Sunday livestream raffle + flash-sale codes from one screen.</p>
          </div>
          <div className="flex gap-2">
            <Link href="/admin" className="px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
              ← Back to admin
            </Link>
            <Link href="/raffle" target="_blank" className="px-3 py-2 text-xs font-semibold rounded-lg bg-emerald-700 hover:bg-emerald-600 transition-colors">
              Open public page ↗
            </Link>
          </div>
        </header>

        { }
        <section className="rounded-2xl bg-slate-900 border border-slate-800 p-5 sm:p-6 mb-6">
          {!raffle ? (
            <div>
              <h2 className="text-lg font-bold mb-1">Start a new raffle</h2>
              <p className="text-sm text-slate-400 mb-4">Anyone with the link can enter their email. One row per email per raffle.</p>
              <div className="grid sm:grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1 uppercase tracking-wider">Title</label>
                  <input
                    type="text"
                    value={newTitle}
                    onChange={e => setNewTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white focus:outline-none focus:border-red-400"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1 uppercase tracking-wider">Prize (optional)</label>
                  <input
                    type="text"
                    value={newPrize}
                    onChange={e => setNewPrize(e.target.value)}
                    placeholder="e.g. 3× $100K Funded Accounts"
                    className="w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white focus:outline-none focus:border-red-400"
                  />
                </div>
              </div>
              <button onClick={createRaffle} className="px-5 py-2.5 bg-gradient-to-r from-red-500 to-red-700 font-bold rounded-lg shadow-lg hover:scale-[1.02] transition-transform">
                Start raffle
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-widest ${
                      raffle.status === 'open' ? 'bg-emerald-900/60 text-emerald-300 border border-emerald-700/50' : 'bg-slate-800 text-slate-400 border border-slate-700'
                    }`}>
                      {raffle.status === 'open' ? 'Open · entries accepted' : 'Closed · no new entries'}
                    </span>
                  </div>
                  <h2 className="text-xl sm:text-2xl font-black">{raffle.title}</h2>
                  {raffle.prizeLabel && <div className="text-sm text-amber-300 mt-0.5">{raffle.prizeLabel}</div>}
                </div>
                <div className="text-right">
                  <div className="text-3xl sm:text-4xl font-black tabular-nums">{entryCount.toLocaleString()}</div>
                  <div className="text-[11px] uppercase tracking-widest text-slate-400">Entries</div>
                </div>
              </div>

              <div className="mb-4 rounded-lg bg-slate-800/50 border border-slate-700 p-3 flex items-center justify-between gap-3">
                <div className="text-xs text-slate-300 break-all font-mono">{publicUrl}</div>
                <button
                  onClick={() => { navigator.clipboard.writeText(publicUrl); }}
                  className="shrink-0 px-3 py-1.5 text-xs font-semibold rounded-md bg-slate-700 hover:bg-slate-600 transition-colors"
                >
                  Copy link
                </button>
              </div>

              { }
              <div className="rounded-xl bg-slate-800/40 border border-slate-700 p-4 mb-4">
                <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300 mb-3">Draw winners on-screen</h3>
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400 mb-1">How many</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={drawCount}
                      onChange={e => setDrawCount(Math.max(1, Math.min(50, parseInt(e.target.value || '1', 10) || 1)))}
                      className="w-24 px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white text-center text-lg font-bold focus:outline-none focus:border-red-400"
                    />
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-xs font-semibold text-slate-400 mb-1">Prize label (optional)</label>
                    <input
                      type="text"
                      value={drawPrize}
                      onChange={e => setDrawPrize(e.target.value)}
                      placeholder="e.g. $100K Funded Account"
                      className="w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white focus:outline-none focus:border-red-400"
                    />
                  </div>
                  <button
                    onClick={drawWinners}
                    disabled={drawing || entryCount === 0}
                    className="px-6 py-2.5 bg-gradient-to-r from-amber-500 to-red-600 font-black rounded-lg shadow-lg disabled:opacity-40 disabled:cursor-not-allowed hover:scale-[1.02] transition-transform"
                  >
                    {drawing ? 'Drawing…' : `🎲 Draw ${drawCount}`}
                  </button>
                </div>
              </div>

              { }
              {lastDrawn.length > 0 && (
                <div className="mb-4 rounded-2xl bg-gradient-to-br from-amber-500/20 to-red-600/20 border border-amber-400/40 p-5">
                  <div className="text-xs font-bold uppercase tracking-widest text-amber-200 mb-3">
                    Just drawn {lastDrawn[0]?.prizeLabel ? `· ${lastDrawn[0].prizeLabel}` : ''}
                  </div>
                  <div className="space-y-2">
                    {lastDrawn.map(w => (
                      <div key={w.id} className="flex items-center gap-3 bg-black/30 rounded-xl px-4 py-3">
                        <div className="text-2xl font-black text-amber-300 tabular-nums w-10">#{w.position}</div>
                        <div className="flex-1 text-lg sm:text-2xl font-mono break-all">{w.email}</div>
                        <div className="shrink-0">{grantControl(w.id)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-2 mb-2">
                <button onClick={downloadEntries} className="px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
                  Export entries CSV
                </button>
                {raffle.status === 'open' && (
                  <button onClick={closeRaffle} className="px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
                    Close raffle (stop entries)
                  </button>
                )}
                <button onClick={resetWinners} className="px-3 py-2 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
                  Clear winners list
                </button>
                <button
                  onClick={wipeEntries}
                  disabled={entryCount === 0}
                  className="px-3 py-2 text-xs font-semibold rounded-lg bg-rose-900/60 hover:bg-rose-800 text-rose-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Wipe all entries
                </button>
                <button onClick={createRaffle} className="px-3 py-2 text-xs font-semibold rounded-lg bg-rose-900/60 hover:bg-rose-800 transition-colors text-rose-200">
                  Start a fresh raffle (closes this one)
                </button>
              </div>
              <p className="text-[11px] text-slate-500 mb-4">
                Each raffle has its own isolated entry pool — entries from previous raffles never leak into a new one.
                Use <span className="text-slate-300 font-semibold">Start a fresh raffle</span> for a brand-new pool, or <span className="text-rose-300 font-semibold">Wipe all entries</span> to nuke this raffle&apos;s pool in place (keeps the raffle row but deletes every email + winner).
              </p>

              { }
              {winners.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">All winners drawn on this raffle</h3>
                    {winners.some(isGrantable) && (
                      <button
                        onClick={grantAllWinners}
                        disabled={grantingAll}
                        className="px-3 py-1.5 text-[11px] font-semibold rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {grantingAll ? 'Granting…' : 'Grant all ungranted ($50K eval each)'}
                      </button>
                    )}
                  </div>
                  <div className="rounded-lg bg-slate-800/30 border border-slate-700 divide-y divide-slate-800">
                    {winners.map(w => (
                      <div key={w.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="text-amber-300 font-bold tabular-nums w-8 shrink-0">#{w.position}</div>
                          <div className="min-w-0">
                            <div className="font-mono break-all">{w.email}</div>
                            {(w.grantStatus === 'failed' || w.grantStatus === 'orphaned') && w.grantDetail && (
                              <div className="text-[10px] text-rose-400 mt-0.5 break-all">{w.grantDetail}</div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs text-slate-500 hidden sm:inline">
                            {w.prizeLabel || ''} {new Date(w.drawnAt).toLocaleTimeString()}
                          </span>
                          {grantControl(w.id)}
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-2">
                    Granting gives the winner a free <span className="text-slate-300 font-semibold">$50K evaluation</span> (activation billing — they pay the $129 activation fee only if they pass). Registered traders are provisioned immediately; new emails get a claim link to set a password.
                  </p>
                </div>
              )}
            </>
          )}
        </section>

        { }
        <section className="rounded-2xl bg-slate-900 border border-slate-800 p-5 sm:p-6 mb-6">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-lg font-bold">Flash-sale code</h2>
              <p className="text-sm text-slate-400 mt-0.5">Spin up a site-wide discount in seconds. Delete it to end the window.</p>
            </div>
            {activeFlashes.length > 0 && (
              <span className="px-2 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest bg-emerald-900/60 text-emerald-300 border border-emerald-700/50 animate-pulse">
                Sale live
              </span>
            )}
          </div>

          <div className="grid sm:grid-cols-4 gap-2 mb-3">
            <input
              type="text"
              value={flashCode}
              onChange={e => setFlashCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              placeholder="CODE (e.g. SUNDAY)"
              className="px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white font-mono focus:outline-none focus:border-red-400"
              maxLength={32}
            />
            <div className="relative">
              <input
                type="number"
                min={1}
                max={99}
                value={flashPercent}
                onChange={e => setFlashPercent(Math.max(1, Math.min(99, parseInt(e.target.value || '0', 10) || 0)))}
                className="w-full px-3 py-2 pr-8 rounded-lg bg-slate-800 border border-slate-700 text-white text-center font-bold focus:outline-none focus:border-red-400"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">%</span>
            </div>
            <input
              type="text"
              value={flashDescription}
              onChange={e => setFlashDescription(e.target.value)}
              placeholder="Internal note (optional)"
              className="px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-white focus:outline-none focus:border-red-400 sm:col-span-1"
            />
            <button
              onClick={createFlash}
              disabled={!flashCode || !flashPercent}
              className="px-4 py-2 bg-gradient-to-r from-emerald-500 to-emerald-700 font-bold rounded-lg shadow-lg disabled:opacity-40 disabled:cursor-not-allowed hover:scale-[1.02] transition-transform"
            >
              Launch sale
            </button>
          </div>

          <div className="text-xs text-slate-500 mb-3">
            Buyers apply this code at checkout — it stacks like any other site-wide coupon. Delete the row to end the sale.
          </div>

          {coupons.length === 0 ? (
            <div className="text-sm text-slate-500 py-4 text-center bg-slate-800/30 rounded-lg">No flash codes yet.</div>
          ) : (
            <div className="rounded-lg overflow-hidden border border-slate-700">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-800/50 border-b border-slate-700">
                    <th className="text-left py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Code</th>
                    <th className="text-left py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Off</th>
                    <th className="text-left py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Uses</th>
                    <th className="text-left py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Note</th>
                    <th className="text-left py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Status</th>
                    <th className="text-right py-2 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {coupons.map(c => (
                    <tr key={c.id}>
                      <td className="py-2 px-3 font-mono font-bold text-emerald-300">{c.code}</td>
                      <td className="py-2 px-3">{Math.round(c.discountRate * 100)}%</td>
                      <td className="py-2 px-3 text-slate-300">{c.useCount}{c.maxUses ? ` / ${c.maxUses}` : ''}</td>
                      <td className="py-2 px-3 text-slate-400 text-xs">{c.description || '—'}</td>
                      <td className="py-2 px-3">
                        {c.active ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-900/60 text-emerald-300 border border-emerald-700/50">Active</span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-400 border border-slate-700">Paused</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="flex justify-end gap-1">
                          <button
                            onClick={() => toggleFlash(c.id, !c.active)}
                            className="px-2 py-1 text-[11px] font-semibold rounded-md bg-slate-700 hover:bg-slate-600 transition-colors"
                          >
                            {c.active ? 'Pause' : 'Resume'}
                          </button>
                          <button
                            onClick={() => endFlash(c.id)}
                            className="px-2 py-1 text-[11px] font-semibold rounded-md bg-rose-900/60 hover:bg-rose-800 text-rose-200 transition-colors"
                          >
                            End sale
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        { }
        {recent.length > 0 && (
          <section className="rounded-2xl bg-slate-900 border border-slate-800 p-5">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 mb-3">Recent raffles</h2>
            <div className="rounded-lg overflow-hidden border border-slate-800">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-800">
                  {recent.map(r => (
                    <tr key={r.id}>
                      <td className="py-2 px-3 font-semibold">{r.title}</td>
                      <td className="py-2 px-3 text-slate-400 text-xs">{r.prizeLabel || '—'}</td>
                      <td className="py-2 px-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${r.status === 'open' ? 'bg-emerald-900/60 text-emerald-300 border border-emerald-700/50' : 'bg-slate-800 text-slate-400 border border-slate-700'}`}>
                          {r.status}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right text-xs text-slate-500">
                        {new Date(r.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
