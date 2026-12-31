'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useState } from 'react'

interface InterviewVideo {
  id: number
  driveFileId: string
  title: string
  thumbnailUrl: string | null
  durationSeconds: number | null
  embedUrl: string
}

const ROTATION_INTERVAL_MS = 7000
const TILES_VISIBLE = 3

export default function PayoutInterviewsCarousel() {
  const [videos, setVideos] = useState<InterviewVideo[] | null>(null)
  const [rotationIndex, setRotationIndex] = useState(0)
  const [openVideo, setOpenVideo] = useState<InterviewVideo | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/payout-interviews')
      .then(r => r.ok ? r.json() : { videos: [] })
      .then(d => { if (!cancelled) setVideos(d.videos || []) })
      .catch(() => { if (!cancelled) setVideos([]) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!videos || videos.length <= TILES_VISIBLE) return
    const id = window.setInterval(() => {
      setRotationIndex(i => (i + TILES_VISIBLE) % videos.length)
    }, ROTATION_INTERVAL_MS)
    return () => clearInterval(id)
  }, [videos])

  useEffect(() => {
    if (!openVideo) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenVideo(null) }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [openVideo])

  if (videos == null) {
    return (
      <section id="payout-interviews" className="py-16 px-4 sm:px-8">
        <div className="max-w-5xl mx-auto grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[0, 1, 2].map(i => (
            <div key={i} className="aspect-[9/16] rounded-2xl bg-slate-100 animate-pulse" />
          ))}
        </div>
      </section>
    )
  }
  if (videos.length === 0) return null

  const visible: InterviewVideo[] = []
  const count = Math.min(TILES_VISIBLE, videos.length)
  for (let i = 0; i < count; i++) {
    visible.push(videos[(rotationIndex + i) % videos.length])
  }

  return (
    <section id="payout-interviews" className="py-16 px-4 sm:px-8 bg-gradient-to-b from-slate-50 to-white">
      <div className="max-w-5xl mx-auto">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-100 text-emerald-700 text-xs font-semibold uppercase tracking-wider mb-3">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Real Traders, Real Payouts
          </div>
          <h2 className="text-3xl sm:text-4xl font-bold text-slate-900 mb-3">Payout Interviews</h2>
          <p className="text-slate-600 max-w-2xl mx-auto">
            Hear from funded {BRAND.name} traders about their evaluation journey, strategy, and the payouts they&apos;ve received.
          </p>
          { }
          <p className="text-xs text-slate-400 max-w-2xl mx-auto mt-3">
            Results not typical. Most evaluation accounts do not pass.
          </p>
        </div>

        { }
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-3xl mx-auto">
          {visible.map((v, i) => (
            <button
              key={`${rotationIndex}-${i}-${v.id}`}
              onClick={() => setOpenVideo(v)}
              aria-label={`Play interview: ${v.title}`}
              className="group relative aspect-[9/16] rounded-2xl overflow-hidden bg-slate-900 shadow-lg hover:shadow-2xl transition-all duration-300 hover:scale-[1.02] focus:outline-none focus:ring-2 focus:ring-[#DC143C]"
              style={{ animation: 'fadeIn 600ms ease-out both' }}
            >
              {v.thumbnailUrl ? (
                <img
                  src={v.thumbnailUrl}
                  alt={v.title}
                  className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                  loading="lazy"
                />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-br from-slate-800 to-slate-950" />
              )}

              { }
              <div className="absolute inset-0 bg-black/20 group-hover:bg-black/10 transition-colors flex items-center justify-center">
                <div className="w-14 h-14 rounded-full bg-white/90 group-hover:bg-white flex items-center justify-center shadow-lg transition-transform group-hover:scale-110">
                  <svg className="w-7 h-7 text-[#DC143C] ml-0.5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </div>
              </div>
            </button>
          ))}
        </div>

        {videos.length > TILES_VISIBLE && (
          <p className="text-center text-xs text-slate-500 mt-4">
            {videos.length} interviews — rotating every {ROTATION_INTERVAL_MS / 1000}s
          </p>
        )}
      </div>

      { }
      {openVideo && (
        <div
          onClick={() => setOpenVideo(null)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4 sm:p-8"
          style={{ animation: 'fadeIn 200ms ease-out both' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-sm aspect-[9/16] bg-black rounded-2xl overflow-hidden shadow-2xl"
          >
            <iframe
              src={openVideo.embedUrl}
              title={openVideo.title}
              className="absolute inset-0 w-full h-full"
              allow="autoplay; encrypted-media"
              allowFullScreen
            />
          </div>
          <button
            onClick={() => setOpenVideo(null)}
            aria-label="Close"
            className="absolute top-4 right-4 sm:top-6 sm:right-6 w-10 h-10 rounded-full bg-white/15 hover:bg-white/30 text-white flex items-center justify-center transition-colors"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
          <div className="absolute bottom-6 left-1/2 -translate-x-1/2 text-white/80 text-sm font-semibold text-center px-4 max-w-xl truncate">
            {openVideo.title}
          </div>
        </div>
      )}
    </section>
  )
}
