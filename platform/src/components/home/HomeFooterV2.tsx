'use client'

import { BRAND } from '@/config/brand'
import Link from 'next/link'
import { FOOTER_LINKS, FOOTER_DISCLAIMERS } from '@/app/home-data'

export default function HomeFooterV2() {
  const [copyright, instantNote, riskNote] = FOOTER_DISCLAIMERS

  return (
    <footer className="bg-[#f4f4f7] border-t border-black/10 py-12 px-5 sm:px-6 text-[13px] text-black/55">
      <div className="max-w-[1240px] mx-auto">
        { }
        <div className="flex flex-col md:flex-row items-center justify-between gap-6">
          <img src="/pilot-logo-transparent.png" alt={`${BRAND.name} logo`} className="h-11 w-auto" />
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3">
            {FOOTER_LINKS.map((link) => (
              <Link key={link.label} href={link.href} className="no-underline transition-colors hover:text-black">
                {link.label}
              </Link>
            ))}
          </div>
        </div>

        { }
        <div className="mt-10 pt-8 border-t border-black/10 flex flex-col items-center gap-4">
          <p className="text-[11px] font-bold tracking-[0.18em] uppercase text-black/45">Follow {BRAND.name}</p>
          <div className="flex items-center gap-5">
            <a
              href={BRAND.reddit}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${BRAND.name} on Reddit`}
              className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-white border border-black/10 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all"
              style={{ color: '#FF4500' }}
            >
              <svg viewBox="0 0 24 24" className="w-6 h-6" fill="currentColor" aria-hidden="true">
                <path d="M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0zm5.01 4.744c.688 0 1.25.561 1.25 1.249a1.25 1.25 0 0 1-2.498.056l-2.597-.547-.8 3.747c1.824.07 3.48.632 4.674 1.488.308-.309.73-.491 1.207-.491.968 0 1.754.786 1.754 1.754 0 .716-.435 1.333-1.01 1.614a3.111 3.111 0 0 1 .042.52c0 2.694-3.13 4.87-7.004 4.87s-7.004-2.176-7.004-4.87a3.05 3.05 0 0 1 .043-.534A1.748 1.748 0 0 1 4.028 12c0-.968.786-1.754 1.754-1.754.463 0 .898.196 1.207.49 1.207-.883 2.878-1.43 4.744-1.487l.885-4.182a.342.342 0 0 1 .14-.197.35.35 0 0 1 .238-.042l2.906.617a1.214 1.214 0 0 1 1.108-.701zM9.25 12C8.561 12 8 12.562 8 13.25c0 .687.561 1.248 1.25 1.248.687 0 1.248-.561 1.248-1.249 0-.688-.561-1.249-1.249-1.249zm5.5 0c-.687 0-1.248.561-1.248 1.25 0 .687.561 1.248 1.249 1.248.688 0 1.249-.561 1.249-1.249 0-.687-.562-1.249-1.25-1.249zm-5.466 3.99a.327.327 0 0 0-.231.094.33.33 0 0 0 0 .463c.842.842 2.484.913 2.961.913.477 0 2.105-.056 2.961-.913a.361.361 0 0 0 .029-.463.33.33 0 0 0-.464 0c-.547.533-1.684.73-2.512.73-.828 0-1.979-.196-2.512-.73a.326.326 0 0 0-.232-.095z" />
              </svg>
            </a>
            <a
              href={BRAND.instagram}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${BRAND.name} on Instagram`}
              className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-white border border-black/10 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all"
            >
              <svg viewBox="0 0 24 24" className="w-6 h-6" aria-hidden="true">
                <defs>
                  <radialGradient id="ig-gradient-v2" cx="0.3" cy="1.0" r="1.2">
                    <stop offset="0" stopColor="#FED576" />
                    <stop offset="0.3" stopColor="#F47133" />
                    <stop offset="0.6" stopColor="#BC3081" />
                    <stop offset="1" stopColor="#4C63D2" />
                  </radialGradient>
                </defs>
                <path
                  fill="url(#ig-gradient-v2)"
                  d="M12 0C8.74 0 8.333.015 7.053.072 5.775.132 4.905.333 4.14.63c-.789.306-1.459.717-2.126 1.384S.935 3.35.63 4.14C.333 4.905.131 5.775.072 7.053.012 8.333 0 8.74 0 12s.015 3.667.072 4.947c.06 1.277.261 2.148.558 2.913.306.788.717 1.459 1.384 2.126.667.666 1.336 1.079 2.126 1.384.766.296 1.636.499 2.913.558C8.333 23.988 8.74 24 12 24s3.667-.015 4.947-.072c1.277-.06 2.148-.262 2.913-.558.788-.306 1.459-.718 2.126-1.384.666-.667 1.079-1.335 1.384-2.126.296-.765.499-1.636.558-2.913.06-1.28.072-1.687.072-4.947s-.015-3.667-.072-4.947c-.06-1.277-.262-2.149-.558-2.913-.306-.789-.718-1.459-1.384-2.126C21.319 1.347 20.651.935 19.86.63c-.765-.297-1.636-.499-2.913-.558C15.667.012 15.26 0 12 0zm0 2.16c3.203 0 3.585.016 4.85.071 1.17.055 1.805.249 2.227.415.562.217.96.477 1.382.896.419.42.679.819.896 1.381.164.422.36 1.057.413 2.227.057 1.266.07 1.646.07 4.85s-.015 3.585-.074 4.85c-.061 1.17-.256 1.805-.421 2.227-.224.562-.479.96-.897 1.382-.419.419-.824.679-1.38.896-.42.164-1.065.36-2.235.413-1.274.057-1.649.07-4.859.07-3.211 0-3.586-.015-4.859-.074-1.171-.061-1.816-.256-2.236-.421-.569-.224-.96-.479-1.379-.897-.421-.419-.69-.824-.9-1.38-.165-.42-.359-1.065-.42-2.235-.045-1.26-.061-1.649-.061-4.844 0-3.196.016-3.586.061-4.861.061-1.17.255-1.814.42-2.234.21-.57.479-.96.9-1.381.419-.419.81-.689 1.379-.898.42-.166 1.051-.361 2.221-.421 1.275-.045 1.65-.06 4.859-.06zM12 5.838c-3.405 0-6.162 2.76-6.162 6.162 0 3.405 2.76 6.162 6.162 6.162 3.405 0 6.162-2.76 6.162-6.162 0-3.405-2.76-6.162-6.162-6.162zM12 16c-2.21 0-4-1.79-4-4s1.79-4 4-4 4 1.79 4 4-1.79 4-4 4zm7.846-10.405c0 .795-.646 1.44-1.44 1.44-.795 0-1.44-.646-1.44-1.44 0-.794.646-1.44 1.44-1.44.793 0 1.44.646 1.44 1.44z"
                />
              </svg>
            </a>
            <a
              href={BRAND.x}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${BRAND.name} on X (Twitter)`}
              className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-white border border-black/10 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all"
              style={{ color: '#000' }}
            >
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor" aria-hidden="true">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
            </a>
          </div>
        </div>

        { }
        <div className="mt-8 pt-8 border-t border-black/10 text-center text-black/45">
          <p className="mb-2 font-medium">{copyright}</p>
          <p className="text-[12px] leading-relaxed max-w-[800px] mx-auto mb-2">{instantNote}</p>
          <p className="text-[12px] leading-relaxed max-w-[800px] mx-auto">{riskNote}</p>
        </div>
      </div>
    </footer>
  )
}
