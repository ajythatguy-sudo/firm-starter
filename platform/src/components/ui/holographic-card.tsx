'use client'

import { useRef, type MouseEvent } from 'react'
import { cn } from '@/lib/utils'

export interface HolographicCardProps {

  quote: string

  name: string

  role: string

  avatar: string

  rating?: number
  className?: string
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const STAR_GOLD = '#f5b301'

function Stars({ rating }: { rating: number }) {
  const clamped = Math.max(0, Math.min(5, Math.round(rating)))
  return (
    <div
      aria-label={`${clamped} out of 5 stars`}
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
      }}
    >
      {[0, 1, 2, 3, 4].map((i) => {
        const on = i < clamped
        return (
          <svg
            key={i}
            viewBox="0 0 20 20"
            width={16}
            height={16}
            aria-hidden="true"
            style={{
              display: 'block',
              flex: '0 0 auto',
              fill: on ? STAR_GOLD : 'rgba(255, 255, 255, 0.22)',
              filter: on
                ? 'drop-shadow(0 0 4px rgba(245, 179, 1, 0.5))'
                : 'none',
            }}
          >
            <path d="M10 1.5l2.47 5.01 5.53.8-4 3.9.94 5.5L10 14.1 5.06 16.7l.94-5.5-4-3.9 5.53-.8z" />
          </svg>
        )
      })}
    </div>
  )
}

export function HolographicCard({
  quote,
  name,
  role,
  avatar,
  rating,
  className,
}: HolographicCardProps) {
  const cardRef = useRef<HTMLDivElement>(null)

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    const card = cardRef.current
    if (!card) return

    const rect = card.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    const centerX = rect.width / 2
    const centerY = rect.height / 2

    card.style.setProperty('--x', `${x}px`)
    card.style.setProperty('--y', `${y}px`)
    card.style.setProperty('--bg-x', `${(x / rect.width) * 100}%`)
    card.style.setProperty('--bg-y', `${(y / rect.height) * 100}%`)

    if (prefersReducedMotion()) return
    const rotateX = (y - centerY) / 14
    const rotateY = (centerX - x) / 14
    card.style.transform = `perspective(1000px) rotateX(${rotateX}deg) rotateY(${rotateY}deg)`
  }

  const handleMouseLeave = () => {
    const card = cardRef.current
    if (!card) return

    card.style.setProperty('--x', '50%')
    card.style.setProperty('--y', '50%')
    card.style.setProperty('--bg-x', '50%')
    card.style.setProperty('--bg-y', '50%')
    card.style.transform = 'perspective(1000px) rotateX(0deg) rotateY(0deg)'
  }

  return (
    <div
      ref={cardRef}
      className={cn('holographic-card', className)}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <div className="holo-content">
        {typeof rating === 'number' && <Stars rating={rating} />}
        <p className="holo-quote">{quote}</p>
        <div className="holo-person">
          { }
          <img
            src={avatar}
            alt={name}
            className="holo-avatar"
            width={44}
            height={44}
            loading="lazy"
            draggable={false}
          />
          <div className="holo-meta">
            <span className="holo-name">{name}</span>
            <span className="holo-role">{role}</span>
          </div>
        </div>
      </div>

      { }
      <div className="holo-glow" aria-hidden="true" />
      { }
      <div className="holo-sheen" aria-hidden="true" />

      <style jsx>{`
        .holographic-card {
          --x: 50%;
          --y: 50%;
          --bg-x: 50%;
          --bg-y: 50%;
          position: relative;
          width: 100%;
          max-width: 340px;
          border-radius: 20px;
          padding: 1px; /* room for the crisp crimson edge */
          background: var(--dlab-card-bg, rgba(13, 10, 14, 0.55));
          border: 1px solid var(--dlab-card-border, rgba(220, 20, 60, 0.28));
          box-shadow:
            0 18px 50px -22px rgba(0, 0, 0, 0.7),
            inset 0 1px 0 rgba(255, 255, 255, 0.06);
          backdrop-filter: blur(14px) saturate(125%);
          -webkit-backdrop-filter: blur(14px) saturate(125%);
          overflow: hidden;
          transform: perspective(1000px) rotateX(0deg) rotateY(0deg);
          transform-style: preserve-3d;
          transition:
            transform 0.45s var(--hv3-ease, cubic-bezier(0.22, 1, 0.36, 1)),
            border-color 0.35s ease,
            box-shadow 0.35s ease;
          will-change: transform;
        }

        .holographic-card:hover {
          border-color: var(--dlab-card-border-hover, rgba(220, 20, 60, 0.7));
          box-shadow:
            0 22px 60px -22px rgba(0, 0, 0, 0.8),
            var(--hv3-glow-red, 0 0 24px -2px rgba(220, 20, 60, 0.55)),
            inset 0 1px 0 rgba(255, 255, 255, 0.08);
        }

        .holo-content {
          position: relative;
          z-index: 3;
          display: flex;
          flex-direction: column;
          gap: 14px;
          padding: 24px 22px;
          transform: translateZ(40px); /* lifts content forward in 3D */
        }

        /* cursor-tracked radial crimson sheen */
        .holo-glow {
          position: absolute;
          inset: 0;
          z-index: 2;
          pointer-events: none;
          border-radius: inherit;
          opacity: 0;
          transition: opacity 0.4s ease;
          background: radial-gradient(
            340px circle at var(--x) var(--y),
            rgba(255, 235, 238, 0.16),
            rgba(220, 20, 60, 0.22) 28%,
            rgba(196, 30, 30, 0.08) 52%,
            transparent 70%
          );
        }
        .holographic-card:hover .holo-glow {
          opacity: 1;
        }

        /* chromatic holographic sheen (red + warm white, NOT rainbow/purple) */
        .holo-sheen {
          position: absolute;
          inset: -1px;
          z-index: 1;
          pointer-events: none;
          border-radius: inherit;
          opacity: 0;
          mix-blend-mode: screen;
          transition: opacity 0.4s ease;
          background: linear-gradient(
            115deg,
            transparent 0%,
            rgba(220, 20, 60, 0.0) 30%,
            rgba(255, 244, 246, 0.22) 46%,
            rgba(220, 20, 60, 0.38) 52%,
            rgba(196, 30, 30, 0.16) 58%,
            transparent 74%
          );
          background-size: 220% 220%;
          background-position: var(--bg-x) var(--bg-y);
        }
        .holographic-card:hover .holo-sheen {
          opacity: 0.9;
        }

        .holo-quote {
          margin: 0;
          font-size: 0.95rem;
          line-height: 1.55;
          color: var(--hv3-ink, #f4f4f6);
          letter-spacing: -0.01em;
        }

        .holo-person {
          display: flex;
          align-items: center;
          gap: 12px;
          margin-top: 2px;
        }
        .holo-avatar {
          width: 44px;
          height: 44px;
          border-radius: 999px;
          object-fit: cover;
          border: 1px solid var(--dlab-card-border, rgba(220, 20, 60, 0.28));
          box-shadow: var(--hv3-glow-red, 0 0 24px -2px rgba(220, 20, 60, 0.55));
          flex-shrink: 0;
        }
        .holo-meta {
          display: flex;
          flex-direction: column;
          line-height: 1.25;
        }
        .holo-name {
          font-size: 0.9rem;
          font-weight: 600;
          color: var(--hv3-ink, #f4f4f6);
        }
        .holo-role {
          font-size: 0.74rem;
          font-weight: 500;
          letter-spacing: 0.02em;
          color: var(--hv3-crimson, #dc143c);
        }

        @media (prefers-reduced-motion: reduce) {
          .holographic-card {
            transition: border-color 0.35s ease, box-shadow 0.35s ease;
            transform: none !important;
          }
        }
      `}</style>
    </div>
  )
}

export default HolographicCard
