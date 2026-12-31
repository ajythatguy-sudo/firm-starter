'use client'

import { BRAND } from '@/config/brand'

import Link from 'next/link'
import {
  FOOTER_LINKS,
  SOCIAL_LINKS,
  FOOTER_DISCLAIMERS,
} from '@/app/home-data'
import { useReveal } from './useReveal'

function SocialIcon({ label }: { label: string }) {
  switch (label) {
    case 'Reddit':
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden>
          <path d="M22 11.5a2.06 2.06 0 0 0-3.5-1.44 10.1 10.1 0 0 0-5.05-1.6l.86-4.05 2.82.6a1.5 1.5 0 1 0 .18-.86l-3.2-.68a.43.43 0 0 0-.51.33l-.96 4.52a10.13 10.13 0 0 0-5.12 1.6 2.06 2.06 0 1 0-2.27 3.36 4 4 0 0 0-.05.62c0 3.16 3.68 5.72 8.22 5.72s8.22-2.56 8.22-5.72a4 4 0 0 0-.05-.61A2.06 2.06 0 0 0 22 11.5ZM7 13a1.25 1.25 0 1 1 1.25 1.25A1.25 1.25 0 0 1 7 13Zm7.06 3.5a4.6 4.6 0 0 1-4.12 0 .43.43 0 0 1 .55-.66 3.7 3.7 0 0 0 3.02 0 .43.43 0 1 1 .55.66Zm-.31-2.25A1.25 1.25 0 1 1 15 13a1.25 1.25 0 0 1-1.25 1.25Z" />
        </svg>
      )
    case 'Instagram':
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.5" cy="6.5" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'X':
      return (
        <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden>
          <path d="M18.24 2.25h3.3l-7.2 8.23 8.47 11.27h-6.63l-5.2-6.8-5.95 6.8H1.71l7.7-8.8L1.29 2.25h6.8l4.7 6.22 5.45-6.22Zm-1.16 17.5h1.83L7.01 4.13H5.05l12.03 15.62Z" />
        </svg>
      )
    default:
      return null
  }
}

export default function FooterV3() {
  const { ref, shown } = useReveal<HTMLDivElement>()

  return (
    <footer className="relative border-t border-white/8 px-4 sm:px-6 pt-16 pb-10">
      <div
        ref={ref}
        className={`max-w-[1180px] mx-auto rv-armed ${shown ? 'rv-shown' : ''}`}
      >
        { }
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.6fr)] gap-12 lg:gap-16">
          {
 }
          <div
            className="rv-item min-w-0 flex flex-col items-center text-center lg:items-start lg:text-left"
            style={{ ['--rv-i' as string]: 0 }}
          >
            <div className="flex items-center">
              <img
                src="/pilot-logo-white.png"
                alt={BRAND.name}
                className="h-12 w-auto"
              />
            </div>
            <p className="mt-4 max-w-[320px] text-[13.5px] leading-relaxed text-white/55">
              A futures prop firm built for traders with skill and no capital.
              Prove your edge, get funded, keep 90%.
            </p>

            { }
            <div
              className="rv-item mt-6 flex items-center justify-center lg:justify-start gap-3"
              style={{ ['--rv-i' as string]: 1 }}
            >
              {SOCIAL_LINKS.map((s) => (
                <a
                  key={s.label}
                  href={s.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={s.label}
                  className="hv3-foot-social"
                >
                  <SocialIcon label={s.label} />
                </a>
              ))}
            </div>
          </div>

          {
 }
          <div className="min-w-0 flex flex-col items-center text-center lg:items-start lg:text-left">
            <div
              className="rv-item flex justify-center lg:justify-start"
              style={{ ['--rv-i' as string]: 2 }}
            >
              <span className="hv3-eyebrow">Company &amp; Legal</span>
            </div>
            <nav
              className="mt-5 grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3.5 justify-items-center lg:justify-items-start"
              aria-label="Footer"
            >
              {FOOTER_LINKS.map((l, i) => (
                <Link
                  key={l.href}
                  href={l.href}
                  className="rv-item hv3-foot-link min-w-0"
                  style={{ ['--rv-i' as string]: 3 + i }}
                >
                  {l.label}
                </Link>
              ))}
            </nav>
          </div>
        </div>

        { }
        <div className="mt-14 border-t border-white/8 pt-8 flex flex-col gap-3 text-center lg:text-left">
          {FOOTER_DISCLAIMERS.map((para, i) => (
            <p
              key={i}
              className={`rv-item min-w-0 ${
                i === 0
                  ? 'text-[13px] text-white/65'
                  : 'text-[11.5px] leading-relaxed text-white/45'
              }`}
              style={{ ['--rv-i' as string]: 11 + i }}
            >
              {para}
            </p>
          ))}
        </div>
      </div>

      <style jsx>{`
        .hv3-foot-mark {
          width: 14px;
          height: 14px;
          border-radius: 4px;
          background: linear-gradient(135deg, #e21d44, #c41e1e);
          box-shadow: 0 0 14px rgba(220, 20, 60, 0.55);
        }
        :global(.hv3-foot-link) {
          font-size: 13.5px;
          /* AA-readable footer nav link (#42) */
          color: rgba(244, 244, 246, 0.68);
          transition: color 0.2s ease, transform 0.2s ease;
          width: fit-content;
          border-radius: 4px;
          outline: none;
        }
        :global(.hv3-foot-link:hover) {
          color: rgba(244, 244, 246, 0.95);
          transform: translateX(2px);
        }
        :global(.hv3-foot-link:focus-visible) {
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }
        :global(.hv3-foot-social) {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 38px;
          height: 38px;
          border-radius: 10px;
          color: rgba(244, 244, 246, 0.6);
          background: rgba(255, 255, 255, 0.04);
          border: 1px solid rgba(255, 255, 255, 0.08);
          outline: none;
          transition: color 0.2s ease, border-color 0.2s ease,
            background 0.2s ease, transform 0.2s ease;
        }
        :global(.hv3-foot-social:hover) {
          color: #fff;
          background: rgba(220, 20, 60, 0.14);
          border-color: rgba(220, 20, 60, 0.5);
          transform: translateY(-2px);
        }
        :global(.hv3-foot-social:focus-visible) {
          color: #fff;
          box-shadow: 0 0 0 2px rgba(255, 99, 132, 0.9);
        }
        @media (prefers-reduced-motion: reduce) {
          :global(.hv3-foot-link),
          :global(.hv3-foot-social) {
            transition: none !important;
          }
        }
      `}</style>
    </footer>
  )
}
