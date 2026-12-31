'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { NAV_LINKS, type NavLink } from '@/app/home-data'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

const AFFILIATES_LINK: NavLink = { label: 'Affiliates', href: '/affiliates' }
const faqIdx = NAV_LINKS.findIndex((l) => l.label === 'FAQ')
const NAV_LINKS_WITH_AFFILIATES =
  faqIdx === -1
    ? [...NAV_LINKS, AFFILIATES_LINK]
    : [...NAV_LINKS.slice(0, faqIdx), AFFILIATES_LINK, ...NAV_LINKS.slice(faqIdx)]

export default function HomeNavV3() {
  const [scrolled, setScrolled] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const salesHref = SALES_DISABLED ? '/v4-dashboard' : '/checkout-v4'
  const salesLabel = SALES_DISABLED ? 'Open demo' : 'Get Started'

  useEffect(() => {
    let raf = 0
    let last = false
    const read = () => {
      raf = 0
      const next = window.scrollY > 12
      if (next !== last) {
        last = next
        setScrolled(next)
      }
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(read)
    }
    last = window.scrollY > 12
    setScrolled(last)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  useEffect(() => {
    if (menuOpen) {
      const prev = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      return () => {
        document.body.style.overflow = prev
      }
    }
  }, [menuOpen])

  return (
    <nav className={`hv3-nav ${scrolled ? 'is-scrolled' : ''}`}>
      <div className="w-full max-w-[1180px] mx-auto px-4 sm:px-6 flex items-center justify-between">
        { }
        <Link href="/" className="flex items-center shrink-0" aria-label={`${BRAND.name} home`}>
          <img
            src="/pilot-logo-white.png"
            alt={BRAND.name}
            className="h-10 w-auto"
          />
        </Link>

        { }
        <div className="hidden lg:flex items-center gap-7">
          {NAV_LINKS_WITH_AFFILIATES.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="hv3-navlink"
              {...(l.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
            >
              {l.label}
            </Link>
          ))}
        </div>

        { }
        <div className="hidden lg:flex items-center gap-3">
          <Link href="/login" className="hv3-navlink text-sm font-medium">
            Log in
          </Link>
          <Link href={salesHref} className="hv3-btn hv3-btn-primary hv3-btn-sm">
            {salesLabel}
          </Link>
        </div>

        { }
        <button
          type="button"
          className="lg:hidden inline-flex flex-col gap-[5px] p-2"
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <span
            className="block w-6 h-[2px] bg-white transition-transform duration-300"
            style={menuOpen ? { transform: 'translateY(7px) rotate(45deg)' } : undefined}
          />
          <span
            className="block w-6 h-[2px] bg-white transition-opacity duration-300"
            style={menuOpen ? { opacity: 0 } : undefined}
          />
          <span
            className="block w-6 h-[2px] bg-white transition-transform duration-300"
            style={menuOpen ? { transform: 'translateY(-7px) rotate(-45deg)' } : undefined}
          />
        </button>
      </div>

      { }
      {menuOpen && (
        <div
          className="hv3-mobile-panel lg:hidden fixed left-0 right-0 top-[var(--hv3-nav-h)] z-40 px-4 pb-6 pt-4"
          style={{
            background: 'rgba(7, 6, 9, 0.98)',
            borderBottom: '1px solid rgba(255,255,255,0.1)',
            backdropFilter: 'blur(8px)',
            WebkitBackdropFilter: 'blur(8px)',
          }}
        >
          <div className="flex flex-col gap-1">
            {NAV_LINKS_WITH_AFFILIATES.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                onClick={() => setMenuOpen(false)}
                className="py-3 px-2 text-[15px] font-medium text-white/85 hover:text-white border-b border-white/5"
                {...(l.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              >
                {l.label}
              </Link>
            ))}
          </div>
          <div className="flex flex-col gap-3 mt-5">
            <Link
              href="/login"
              onClick={() => setMenuOpen(false)}
              className="hv3-btn hv3-btn-ghost w-full"
            >
              Log in
            </Link>
            <Link
              href={salesHref}
              onClick={() => setMenuOpen(false)}
              className="hv3-btn hv3-btn-primary w-full"
            >
              {salesLabel}
            </Link>
          </div>
        </div>
      )}
    </nav>
  )
}
