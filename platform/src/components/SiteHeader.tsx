'use client'

import { BRAND } from '@/config/brand'
import Link from 'next/link'
import { useState, useEffect } from 'react'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

const NAV_LINKS: { label: string; href: string; external?: boolean }[] = [
  { label: 'Pricing', href: '/#pricing' },
  { label: 'Instruments', href: '/#instruments' },
  { label: 'Rules', href: '/rules' },
  { label: 'Leaderboard', href: '/leaderboard' },
  { label: 'Getting Started', href: '/#getting-started' },
  { label: 'Interviews', href: '/#payout-interviews' },
  { label: 'FAQ', href: '/#faq' },
  { label: '💬 Discord', href: BRAND.community, external: true },
]

export default function SiteHeader() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [isLoggedIn, setIsLoggedIn] = useState(false)

  useEffect(() => {
    let cancelled = false
    const checkAuth = async () => {
      try {
        const res = await fetch('/api/auth/me')
        if (!cancelled && res.ok) setIsLoggedIn(true)
      } catch {
        if (!cancelled) setIsLoggedIn(false)
      }
    }
    checkAuth()
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <>
      <header
        className="sticky top-0 left-0 right-0 z-50 backdrop-blur-[30px] border-b border-black/8"
        style={{ background: 'rgba(255, 255, 255, 0.92)' }}
      >
        <nav className="max-w-[1400px] mx-auto px-4 sm:px-12 py-3 sm:py-5 flex items-center justify-between">
          <Link href="/" className="flex items-center group">
            <img
              src="/pilot-logo-transparent.png"
              alt={`${BRAND.name} logo — prop firm trading evaluation`}
              className="h-10 sm:h-16 w-auto transition-all duration-300 group-hover:scale-105"
            />
          </Link>
          <ul className="hidden md:flex gap-8 lg:gap-12 list-none m-0 p-0">
            {NAV_LINKS.map((item) => (
              <li key={item.label} className="list-none">
                {item.href.startsWith('/#') ? (
                  <a
                    href={item.href}
                    className="text-black/65 no-underline font-semibold text-[15px] tracking-wide transition-all duration-300 relative hover:text-black after:content-[''] after:absolute after:-bottom-2 after:left-1/2 after:-translate-x-1/2 after:w-0 after:h-0.5 after:bg-[#DC143C] after:transition-all after:duration-300 hover:after:w-full"
                  >
                    {item.label}
                  </a>
                ) : item.external ? (
                  <a
                    href={item.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-black/65 no-underline font-semibold text-[15px] tracking-wide transition-all duration-300 relative hover:text-black after:content-[''] after:absolute after:-bottom-2 after:left-1/2 after:-translate-x-1/2 after:w-0 after:h-0.5 after:bg-[#DC143C] after:transition-all after:duration-300 hover:after:w-full"
                  >
                    {item.label}
                  </a>
                ) : (
                  <Link
                    href={item.href}
                    className="text-black/65 no-underline font-semibold text-[15px] tracking-wide transition-all duration-300 relative hover:text-black after:content-[''] after:absolute after:-bottom-2 after:left-1/2 after:-translate-x-1/2 after:w-0 after:h-0.5 after:bg-[#DC143C] after:transition-all after:duration-300 hover:after:w-full"
                  >
                    {item.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-3">
            { }
            <Link
              href={isLoggedIn ? '/dashboard' : '/login'}
              className="hidden lg:flex items-center justify-center w-11 h-11 rounded-xl transition-all duration-300 hover:scale-110 hover:-translate-y-0.5 group"
              style={{ background: 'rgba(0, 0, 0, 0.05)' }}
              title={isLoggedIn ? 'Dashboard' : 'Login'}
            >
              <svg className="w-6 h-6 text-black/65 transition-colors duration-300 group-hover:text-[#DC143C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
            </Link>

            { }
            <Link
              href="/accounts"
              className="hidden lg:inline-block bg-gradient-to-r from-[#DC143C] to-[#B91C1C] text-white no-underline font-bold text-[15px] px-6 py-3 rounded-xl shadow-[0_8px_24px_rgba(220,20,60,0.35)] transition-all duration-300 hover:shadow-[0_12px_32px_rgba(220,20,60,0.45)] hover:scale-105 hover:-translate-y-0.5"
            >
              {SALES_DISABLED ? 'Purchases Closed' : 'Get Started'}
            </Link>

            { }
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="lg:hidden p-2 rounded-xl transition-all duration-300"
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
          <div className="lg:hidden glass-strong border-t border-black/10" style={{ animation: 'fadeIn 0.3s ease-out' }}>
            <div className="px-6 py-6 space-y-4">
              {NAV_LINKS.map((item) => (
                <a
                  key={item.label}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="block text-lg font-semibold py-3 px-4 rounded-xl transition-all duration-300 hover:bg-black/5 no-underline"
                  style={{ color: '#0F172A' }}
                  {...(item.external && { target: '_blank', rel: 'noopener noreferrer' })}
                >
                  {item.label}
                </a>
              ))}
              <Link
                href={isLoggedIn ? '/dashboard' : '/login'}
                onClick={() => setMobileMenuOpen(false)}
                className="block text-lg font-semibold py-3 px-4 rounded-xl transition-all duration-300 hover:bg-black/5 no-underline"
                style={{ color: '#0F172A' }}
              >
                {isLoggedIn ? 'Dashboard' : 'Login'}
              </Link>
              <Link
                href="/accounts"
                onClick={() => setMobileMenuOpen(false)}
                className="block text-center bg-gradient-to-r from-[#DC143C] to-[#B91C1C] text-white no-underline font-bold text-lg py-4 rounded-xl shadow-[0_8px_24px_rgba(220,20,60,0.35)]"
              >
                {SALES_DISABLED ? 'Purchases Closed' : 'Get Started'}
              </Link>
            </div>
          </div>
        )}
      </header>
    </>
  )
}
