'use client'

import { useState } from 'react'
import { FAQS } from '@/app/home-data'
import { POWERUPS_FAQ } from '@/lib/powerups-faq'
import { useReveal } from './useReveal'

const ITEMS = [...FAQS, ...POWERUPS_FAQ.slice(0, 5)]

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`hv3-faq-chev ${open ? 'is-open' : ''}`}
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

export default function FaqV3() {
  const { ref, shown } = useReveal<HTMLDivElement>()
  const [openIdx, setOpenIdx] = useState<number | null>(0)

  return (
    <section id="faq" className="relative px-4 sm:px-6 py-20 sm:py-28">
      <div
        ref={ref}
        className={`max-w-[820px] mx-auto rv-armed ${shown ? 'rv-shown' : ''}`}
      >
        { }
        <div className="text-center mb-10 sm:mb-12">
          <div className="rv-item flex justify-center" style={{ ['--rv-i' as string]: 0 }}>
            <span className="hv3-eyebrow">FAQ</span>
          </div>
          <h2
            className="rv-item hv3-display mt-4 text-[32px] sm:text-[44px] leading-[1.04]"
            style={{ ['--rv-i' as string]: 1 }}
          >
            Common <span className="hv3-gradient-text">Questions</span>
          </h2>
        </div>

        { }
        <div className="flex flex-col gap-2.5">
          {ITEMS.map((item, i) => {
            const open = openIdx === i
            const panelId = `faqv3-panel-${i}`
            const btnId = `faqv3-btn-${i}`
            return (
              <div
                key={`${item.q}-${i}`}
                className="rv-item hv3-card min-w-0 overflow-hidden"

                style={{ ['--rv-i' as string]: 2 + i }}
              >
                <h3 className="m-0">
                  <button
                    id={btnId}
                    type="button"
                    aria-expanded={open}
                    aria-controls={panelId}
                    onClick={() => setOpenIdx(open ? null : i)}
                    className="flex w-full items-start justify-between gap-4 rounded-[16px] px-5 py-4 sm:px-6 sm:py-5 text-left min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#ff6384]"
                  >
                    <span className="min-w-0 text-[15px] sm:text-[16.5px] font-semibold leading-snug text-white/90">
                      {item.q}
                    </span>
                    <span className="mt-0.5 shrink-0 text-[#dc143c]">
                      <Chevron open={open} />
                    </span>
                  </button>
                </h3>

                <div
                  id={panelId}
                  role="region"
                  aria-labelledby={btnId}
                  className={`hv3-faq-panel ${open ? 'is-open' : ''}`}
                >
                  <div className="hv3-faq-panel-inner min-w-0">
                    <p className="px-5 pb-5 sm:px-6 sm:pb-6 text-[14px] sm:text-[15px] leading-relaxed text-white/65">
                      {item.a}
                    </p>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <style jsx>{`
        /* Chevron rotates on open. transform-only → GPU composited. */
        :global(.hv3-faq-chev) {
          transition: transform 0.32s cubic-bezier(0.16, 1, 0.3, 1);
          will-change: transform;
        }
        :global(.hv3-faq-chev.is-open) {
          transform: rotate(180deg);
        }

        /* Smooth collapse via grid-template-rows 0fr → 1fr (no fixed
           max-height guessing). Opacity is the only paint here; rows animation
           is height-equivalent but jank-free in modern engines. */
        .hv3-faq-panel {
          display: grid;
          grid-template-rows: 0fr;
          opacity: 0;
          transition:
            grid-template-rows 0.4s cubic-bezier(0.16, 1, 0.3, 1),
            opacity 0.34s ease;
        }
        .hv3-faq-panel.is-open {
          grid-template-rows: 1fr;
          opacity: 1;
        }
        .hv3-faq-panel-inner {
          overflow: hidden;
        }

        @media (prefers-reduced-motion: reduce) {
          :global(.hv3-faq-chev),
          .hv3-faq-panel {
            transition: none !important;
          }
        }
      `}</style>
    </section>
  )
}
