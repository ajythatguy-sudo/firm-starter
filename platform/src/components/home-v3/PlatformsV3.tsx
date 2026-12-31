'use client'

import { PLATFORMS, PLATFORMS_SUBHEADING, type PlatformCard } from '@/app/home-data'
import { useReveal } from './useReveal'

function trackSpotlight(e: React.MouseEvent<HTMLElement>) {
  const el = e.currentTarget
  const r = el.getBoundingClientRect()
  el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`)
  el.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`)
}

type TagStyle = { dot: string; text: string; muted?: boolean }

function tagStyle(tag: string): TagStyle {
  if (tag === 'Included free') return { dot: '#10B981', text: 'text-[#34d399]' }
  if (tag.includes('upgrade')) return { dot: '#DC143C', text: 'text-[#ff5c78]' }
  if (tag === 'Coming soon')
    return { dot: '#F59E0B', text: 'text-amber-400/80', muted: true }

  return { dot: 'rgba(255,255,255,0.45)', text: 'text-white/55' }
}

function PlatformTile({
  p,
  i,
}: {
  p: PlatformCard
  i: number
}) {
  const s = tagStyle(p.tag)
  return (
    <article
      onMouseMove={trackSpotlight}
      className={`rv-item hv3-card min-w-0 flex flex-col p-5 sm:p-6 ${
        s.muted ? 'opacity-80' : ''
      }`}
      style={{ ['--rv-i' as string]: i }}
    >
      { }
      <div className="flex items-start justify-between gap-3 min-w-0">
        <h3 className="truncate text-[17px] sm:text-[18px] font-bold tracking-tight min-w-0">
          {p.name}
        </h3>
      </div>

      { }
      <span
        className={`hv3-mono mt-2 inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.14em] ${s.text}`}
      >
        <span
          aria-hidden
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ background: s.dot, boxShadow: `0 0 8px ${s.dot}` }}
        />
        {p.tag}
      </span>

      <p className="mt-4 text-[14px] leading-relaxed text-white/65 min-w-0">
        {p.description}
      </p>
    </article>
  )
}

export default function PlatformsV3() {
  const { ref, shown } = useReveal<HTMLDivElement>()

  return (
    <section id="platforms" className="px-4 sm:px-6 py-20 sm:py-28">
      <div
        ref={ref}
        className={`rv-armed ${shown ? 'rv-shown' : ''} max-w-[1180px] mx-auto min-w-0`}
      >
        { }
        <div className="max-w-[680px] mx-auto text-center">
          {
 }
          <span
            className="rv-item hv3-eyebrow justify-center"
            style={{ ['--rv-i' as string]: 0 }}
          >
            CME-licensed dxFeed data
          </span>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] leading-[1.04] sm:text-[44px]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            Platforms We Support
          </h2>
          <p
            className="rv-item mt-4 text-[15px] sm:text-[17px] leading-relaxed text-white/65"
            style={{ ['--rv-i' as string]: 2 }}
          >
            {PLATFORMS_SUBHEADING}
          </p>
        </div>

        { }
        <div className="mt-9 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 min-w-0">
          {PLATFORMS.map((p, idx) => (
            <PlatformTile key={p.name} p={p} i={idx + 3} />
          ))}
        </div>
      </div>
    </section>
  )
}
