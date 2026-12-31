'use client'

import { BRAND } from '@/config/brand'
import Link from 'next/link'
import { NAV_LINKS } from '@/app/home-data'

export default function HomeNavV2({
  isLoggedIn,
  mobileMenuOpen,
  setMobileMenuOpen,
}: {
  isLoggedIn: boolean
  mobileMenuOpen: boolean
  setMobileMenuOpen: (open: boolean) => void
}) {
  return (
    <header
      className="fixed top-[42px] left-0 right-0 z-50 backdrop-blur-[14px] border-b border-black/10"
      style={{ background: 'rgba(255, 255, 255, 0.92)' }}
    >
      <nav className="max-w-[1240px] mx-auto px-5 sm:px-6 py-3.5 flex items-center justify-between gap-4">
        { }
        <Link href="/v2" className="flex items-center group shrink-0" aria-label={BRAND.name}>
          <img
            src="/pilot-logo-transparent.png"
            alt={BRAND.name}
            className="h-9 w-auto transition-transform duration-300 group-hover:scale-105"
            style={{ filter: 'drop-shadow(0 0 12px rgba(220, 20, 60, 0.18))' }}
          />
        </Link>

        { }
        <ul className="hidden md:flex items-center gap-7 lg:gap-8 list-none m-0 p-0 text-sm text-black/60">
          {NAV_LINKS.map((item) =>
            item.href.startsWith('#') ? (
              <li key={item.label}>
                <a href={item.href} className="no-underline transition-colors hover:text-black">
                  {item.label}
                </a>
              </li>
            ) : (
              <li key={item.label}>
                <Link href={item.href} className="no-underline transition-colors hover:text-black">
                  {item.label}
                </Link>
              </li>
            ),
          )}
        </ul>

        { }
        <div className="flex items-center gap-3">
          { }
          <Link
            href={isLoggedIn ? '/dashboard' : '/login'}
            title={isLoggedIn ? 'Dashboard' : 'Login'}
            className="hidden sm:flex items-center justify-center w-10 h-10 rounded-xl transition-all duration-300 hover:-translate-y-0.5 group"
            style={{ background: 'rgba(0, 0, 0, 0.05)' }}
          >
            <svg className="w-5 h-5 text-black/65 transition-colors group-hover:text-[#DC143C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
            </svg>
          </Link>

          { }
          <Link
            href="/accounts"
            className="btn-pill text-[14px] px-5 py-2.5 no-underline"
          >
            Get Funded
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
            </svg>
          </Link>

          { }
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="md:hidden p-2 rounded-xl transition-all duration-300"
            style={{ background: 'rgba(0, 0, 0, 0.05)' }}
            aria-label="Toggle menu"
          >
            {mobileMenuOpen ? (
              <svg className="w-6 h-6 text-[#0F172A]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
              </svg>
            ) : (
              <svg className="w-6 h-6 text-[#0F172A]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            )}
          </button>
        </div>
      </nav>

      { }
      {mobileMenuOpen && (
        <div className="md:hidden bg-white border-t border-black/10" style={{ animation: 'fadeIn 0.3s ease-out' }}>
          <div className="px-6 py-6 space-y-2">
            {NAV_LINKS.map((item) =>
              item.href.startsWith('#') ? (
                <a
                  key={item.label}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="block text-lg font-semibold py-3 px-4 rounded-xl transition-all hover:bg-black/5 no-underline text-[#0F172A]"
                >
                  {item.label}
                </a>
              ) : (
                <Link
                  key={item.label}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="block text-lg font-semibold py-3 px-4 rounded-xl transition-all hover:bg-black/5 no-underline text-[#0F172A]"
                >
                  {item.label}
                </Link>
              ),
            )}
            <Link
              href={isLoggedIn ? '/dashboard' : '/login'}
              onClick={() => setMobileMenuOpen(false)}
              className="block text-lg font-semibold py-3 px-4 rounded-xl transition-all hover:bg-black/5 no-underline text-[#0F172A]"
            >
              {isLoggedIn ? 'Dashboard' : 'Login'}
            </Link>
            <Link
              href="/accounts"
              onClick={() => setMobileMenuOpen(false)}
              className="btn-pill block text-center text-lg py-4 mt-2 no-underline"
            >
              Get Funded →
            </Link>
          </div>
        </div>
      )}
    </header>
  )
}
