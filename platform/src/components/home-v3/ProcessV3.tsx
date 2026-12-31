'use client'

import { useEffect, useRef, useState } from 'react'
import { PROCESS_STEPS } from '@/app/home-data'
import { useReveal } from './useReveal'

const TOTAL = PROCESS_STEPS.length

function Step({ step, i }: { step: (typeof PROCESS_STEPS)[number]; i: number }) {
  const { ref, shown } = useReveal<HTMLDivElement>({ threshold: 0.3 })
  return (
    <div
      ref={ref}
      className={`pv3-step rv-armed ${shown ? 'rv-shown' : ''}`}
      data-i={i}
    >
      { }
      <span className="pv3-node" aria-hidden />

      <div className="hv3-card pv3-card min-w-0 p-5 sm:p-7">
        <div className="flex items-start gap-4 sm:gap-5 min-w-0">
          { }
          <span
            className="rv-item hv3-mono pv3-num shrink-0"
            style={{ ['--rv-i' as string]: 0 }}
            aria-hidden
          >
            {String(step.num).padStart(2, '0')}
          </span>

          <div className="min-w-0">
            <span
              className="rv-item hv3-eyebrow"
              style={{ ['--rv-i' as string]: 1 }}
            >
              <span className="hv3-mono">{step.time}</span>
            </span>
            <h3
              className="rv-item mt-2 text-[20px] sm:text-[24px] font-extrabold tracking-tight"
              style={{ ['--rv-i' as string]: 2 }}
            >
              {step.title}
            </h3>
            <p
              className="rv-item mt-2 text-[14.5px] sm:text-[15.5px] leading-relaxed text-white/60"
              style={{ ['--rv-i' as string]: 3 }}
            >
              {step.body}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function ProcessV3() {

  const trackRef = useRef<HTMLDivElement | null>(null)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const [activeStep, setActiveStep] = useState(1)

  const header = useReveal<HTMLDivElement>({ threshold: 0.4 })

  useEffect(() => {
    const el = trackRef.current
    const grid = gridRef.current
    if (!el || !grid) return

    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      grid.style.setProperty('--p', '1')
      setActiveStep(TOTAL)
      return
    }

    let topAbs = 0
    let height = 0
    let lastStep = -1
    const measure = () => {
      const r = el.getBoundingClientRect()
      topAbs = r.top + window.scrollY
      height = r.height
    }

    let raf = 0
    const compute = () => {
      raf = 0
      const vh = window.innerHeight || 1

      const top = topAbs - window.scrollY
      const start = vh * 0.7
      const span = height + vh * 0.4
      const p = Math.min(1, Math.max(0, (start - top) / span))

      grid.style.setProperty('--p', String(p))
      const step = Math.min(TOTAL, Math.max(1, Math.ceil(p * TOTAL) || 1))
      if (step !== lastStep) {
        lastStep = step
        setActiveStep(step)
      }
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(compute)
    }

    let listening = false
    const attach = () => {
      if (listening) return
      listening = true
      window.addEventListener('scroll', onScroll, { passive: true })
    }
    const detach = () => {
      if (!listening) return
      listening = false
      window.removeEventListener('scroll', onScroll)
    }

    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            measure()
            attach()
            onScroll()
          } else {
            detach()
          }
        }
      },

      { rootMargin: '20% 0px 20% 0px' },
    )
    io.observe(el)

    const onResize = () => {
      measure()
      onScroll()
    }
    window.addEventListener('resize', onResize, { passive: true })

    measure()
    onScroll()

    return () => {
      io.disconnect()
      detach()
      window.removeEventListener('resize', onResize)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  return (
    <section id="getting-started" className="relative px-4 sm:px-6 py-20 sm:py-28">
      <style jsx>{`
        .pv3-grid {
          display: grid;
          grid-template-columns: 1fr;
          gap: 2.5rem;
        }
        @media (min-width: 1024px) {
          .pv3-grid {
            grid-template-columns: minmax(0, 0.82fr) minmax(0, 1.18fr);
            gap: 3.5rem;
            align-items: start;
          }
        }

        /* Sticky left rail (desktop only) */
        .pv3-rail {
          min-width: 0;
        }
        @media (min-width: 1024px) {
          .pv3-rail {
            position: sticky;
            top: calc(var(--hv3-nav-h, 64px) + 48px);
          }
        }

        /* The vertical progress connector inside the rail (desktop). */
        .pv3-connector {
          position: relative;
          width: 2px;
          border-radius: 2px;
          background: rgba(255, 255, 255, 0.08);
          margin-top: 1.75rem;
          height: 160px;
          overflow: hidden;
        }
        .pv3-connector-fill {
          position: absolute;
          inset: 0 0 auto 0;
          width: 100%;
          /* scaleY-from-top: transform-only, GPU-composited (no height anim). */
          height: 100%;
          transform-origin: top;
          transform: scaleY(var(--p, 0));
          background: linear-gradient(
            180deg,
            #ff4d6d 0%,
            var(--hv3-crimson, #dc143c) 55%,
            var(--hv3-crimson-deep, #c41e1e) 100%
          );
          box-shadow: 0 0 14px rgba(220, 20, 60, 0.55);
        }

        /* Steps column: a single vertical timeline with a static spine + a
           scroll-filled crimson overlay on the spine. */
        .pv3-track {
          position: relative;
          display: flex;
          flex-direction: column;
          gap: 1.5rem;
          min-width: 0;
        }
        @media (min-width: 640px) {
          .pv3-track {
            gap: 1.75rem;
          }
        }
        /* The spine runs down the left edge of the track (desktop). */
        .pv3-track::before,
        .pv3-track::after {
          content: '';
          position: absolute;
          left: 5px;
          top: 12px;
          bottom: 12px;
          width: 2px;
          border-radius: 2px;
        }
        .pv3-track::before {
          background: rgba(255, 255, 255, 0.08);
        }
        /* crimson fill overlay on the spine, scaled by scroll progress */
        .pv3-track::after {
          background: linear-gradient(
            180deg,
            #ff4d6d,
            var(--hv3-crimson, #dc143c) 55%,
            var(--hv3-crimson-deep, #c41e1e)
          );
          transform-origin: top;
          transform: scaleY(var(--p, 0));
          box-shadow: 0 0 12px rgba(220, 20, 60, 0.5);
        }
        @media (max-width: 1023px) {
          .pv3-track::before,
          .pv3-track::after {
            display: none;
          }
        }

        .pv3-step {
          position: relative;
          min-width: 0;
        }
        @media (min-width: 1024px) {
          .pv3-step {
            padding-left: 2.25rem;
          }
        }
        /* the node dot sitting on the spine */
        .pv3-node {
          display: none;
        }
        @media (min-width: 1024px) {
          .pv3-node {
            display: block;
            position: absolute;
            left: 0;
            top: 22px;
            width: 12px;
            height: 12px;
            border-radius: 50%;
            background: var(--hv3-surface, #0d0c10);
            border: 2px solid rgba(255, 255, 255, 0.18);
            transition: border-color 0.4s ease, box-shadow 0.4s ease;
            z-index: 1;
          }
          /* light the node once its step has revealed */
          .pv3-step.rv-shown .pv3-node {
            border-color: var(--hv3-crimson, #dc143c);
            box-shadow: 0 0 12px rgba(220, 20, 60, 0.7);
          }
        }

        .pv3-num {
          font-size: 30px;
          font-weight: 800;
          line-height: 1;
          letter-spacing: -0.02em;
          background: linear-gradient(160deg, #ff4d6d, #c41e1e);
          -webkit-background-clip: text;
          background-clip: text;
          color: transparent;
          -webkit-text-fill-color: transparent;
        }
        @media (min-width: 640px) {
          .pv3-num {
            font-size: 40px;
          }
        }

        .pv3-counter {
          font-size: 13px;
          letter-spacing: 0.14em;
          color: var(--hv3-faint, rgba(244, 244, 246, 0.42));
        }
        .pv3-counter strong {
          color: var(--hv3-ink, #f4f4f6);
          font-weight: 700;
        }

        @media (prefers-reduced-motion: reduce) {
          .pv3-connector-fill,
          .pv3-track::after {
            transform: scaleY(1) !important;
          }
        }
      `}</style>

      <div
        ref={gridRef}
        className="max-w-[1180px] mx-auto pv3-grid"

        style={{ ['--p' as string]: 0 }}
      >
        { }
        <div className="pv3-rail">
          <div
            ref={header.ref}
            className={`rv-armed ${header.shown ? 'rv-shown' : ''}`}
          >
            <span className="rv-item hv3-eyebrow" style={{ ['--rv-i' as string]: 0 }}>
              Getting started
            </span>
            <h2
              className="rv-item hv3-display mt-4 text-[34px] sm:text-[44px] leading-[1.04]"
              style={{ ['--rv-i' as string]: 1 }}
            >
              From checkout to{' '}
              <span className="hv3-gradient-text">your first trade.</span>
            </h2>
            <p
              className="rv-item mt-4 max-w-[420px] text-[15px] sm:text-[16px] leading-relaxed text-white/55"
              style={{ ['--rv-i' as string]: 2 }}
            >
              No paperwork, no waiting room. Three steps, and you are live on
              real CME data.
            </p>

            { }
            <div className="hidden lg:block">
              <div className="pv3-connector" aria-hidden>
                <div className="pv3-connector-fill" />
              </div>
              <div
                className="hv3-mono pv3-counter mt-4"
                aria-hidden
              >
                STEP <strong>{String(activeStep).padStart(2, '0')}</strong>
                {' '}/ {String(TOTAL).padStart(2, '0')}
              </div>
            </div>
          </div>
        </div>

        { }
        <div className="min-w-0">
          <div ref={trackRef} className="pv3-track">
            {PROCESS_STEPS.map((step, i) => (
              <Step key={step.num} step={step} i={i} />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
