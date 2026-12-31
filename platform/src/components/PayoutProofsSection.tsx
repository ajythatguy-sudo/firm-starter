'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useRef, useState } from 'react'

interface Proof {
  id: string
  username: string
  avatarUrl: string | null
  imageUrl: string
  contentSnippet: string | null
  postedAt: string
}

const LIMIT = 30

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(ms) || ms < 0) return 'just now'
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d}d ago`
  return new Date(iso).toLocaleDateString()
}

function Tile({ p, onOpen }: { p: Proof; onOpen: (p: Proof) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(p)}
      className="relative shrink-0 w-[150px] sm:w-[180px] h-[200px] sm:h-[240px] rounded-xl overflow-hidden bg-zinc-900 shadow-lg ring-1 ring-black/5 group/tile"
      aria-label={`View payout from @${p.username}`}
    >
      { }
      <img
        src={p.imageUrl}
        alt={`Payout posted by @${p.username}`}
        className="absolute inset-0 w-full h-full object-contain transition-transform duration-300 group-hover/tile:scale-[1.03]"
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
      />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2.5 py-2 flex items-center gap-1.5">
        <span className="text-[11px] font-semibold text-white truncate">@{p.username}</span>
        <span className="text-[10px] text-white/60 ml-auto shrink-0">{timeAgo(p.postedAt)}</span>
      </div>
    </button>
  )
}

function Row({ items, dir, dur, onOpen }: { items: Proof[]; dir: 'pp-left' | 'pp-right'; dur: number; onOpen: (p: Proof) => void }) {

  const doubled = [...items, ...items]
  return (
    <div className="overflow-hidden">
      <div className="pp-row flex gap-3 sm:gap-4 w-max" style={{ animation: `${dir} ${dur}s linear infinite` }}>
        {doubled.map((p, i) => (
          <Tile key={`${p.id}-${i}`} p={p} onOpen={onOpen} />
        ))}
      </div>
    </div>
  )
}

export default function PayoutProofsSection() {
  const [proofs, setProofs] = useState<Proof[] | null>(null)
  const [active, setActive] = useState<Proof | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    if (!BRAND.publishReviews) return
    mountedRef.current = true
    fetch(`/api/payout-proofs?limit=${LIMIT}`)
      .then(r => (r.ok ? r.json() : { proofs: [] }))
      .then(d => {
        if (!mountedRef.current) return
        setProofs(Array.isArray(d.proofs) ? d.proofs : [])
      })
      .catch(() => mountedRef.current && setProofs([]))
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setActive(null) }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [active])

  if (!BRAND.publishReviews) return null
  if (proofs == null) {
    return (
      <section id="payout-proofs" className="py-12 sm:py-16 px-4">
        <div className="max-w-[1200px] mx-auto">
          <div className="h-[240px] rounded-2xl bg-slate-100 animate-pulse" />
        </div>
      </section>
    )
  }
  if (proofs.length === 0) return null

  const mid = Math.ceil(proofs.length / 2)
  const rowA = proofs.slice(0, mid)
  const rowB = proofs.slice(mid).length >= 2 ? proofs.slice(mid) : proofs

  return (
    <section id="payout-proofs" className="py-12 sm:py-16 overflow-hidden">
      <style>{`
        @keyframes pp-left { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        @keyframes pp-right { from { transform: translateX(-50%); } to { transform: translateX(0); } }
        .pp-marquee:hover .pp-row { animation-play-state: paused; }
        @media (prefers-reduced-motion: reduce) { .pp-row { animation: none !important; } }
      `}</style>

      <div className="text-center mb-8 px-4">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-50 text-[#DC143C] text-[11px] font-bold uppercase tracking-wider mb-3 border border-[#DC143C]/20">
          <span className="w-1.5 h-1.5 rounded-full bg-[#DC143C] animate-pulse" />
          {proofs.length} recent payouts
        </div>
        <h2 className="text-[28px] sm:text-[40px] font-extrabold tracking-tight" style={{ color: '#0a0a0c' }}>Real Trader Payouts</h2>
        <p className="text-[15px] sm:text-[17px] text-black/55 mt-2 max-w-[560px] mx-auto">
          Real screenshots from our traders. Paid out in 24-48 hours. Tap any to view.
        </p>
      </div>

      { }
      <div
        className="pp-marquee space-y-3 sm:space-y-4"
        style={{ maskImage: 'linear-gradient(to right, transparent, black 4%, black 96%, transparent)', WebkitMaskImage: 'linear-gradient(to right, transparent, black 4%, black 96%, transparent)' }}
      >
        <Row items={rowA} dir="pp-left" dur={Math.max(28, rowA.length * 6)} onOpen={setActive} />
        <Row items={rowB} dir="pp-right" dur={Math.max(32, rowB.length * 6)} onOpen={setActive} />
      </div>

      { }
      {active && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in"
          onClick={() => setActive(null)}
          role="dialog"
          aria-modal="true"
        >
          <div className="relative max-w-2xl w-full max-h-[88vh] flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setActive(null)}
              aria-label="Close"
              className="absolute -top-10 right-0 w-9 h-9 inline-flex items-center justify-center rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            { }
            <img
              src={active.imageUrl}
              alt={`Payout posted by @${active.username}`}
              className="max-w-full max-h-[80vh] object-contain rounded-xl shadow-2xl bg-zinc-900"
              referrerPolicy="no-referrer"
            />
            <div className="flex items-center gap-2 mt-3 text-white">
              {active.avatarUrl && (

                <img src={active.avatarUrl} alt="" className="w-6 h-6 rounded-full bg-zinc-700" referrerPolicy="no-referrer" />
              )}
              <span className="font-semibold text-sm">@{active.username}</span>
              <span className="text-white/50 text-sm ml-2">{timeAgo(active.postedAt)}</span>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
