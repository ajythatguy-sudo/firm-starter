'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import './hero-v4.css'
import { buildTradePlan, CENTER_PRICE, type MarketRef } from './market'

const CandlestickScene = dynamic(() => import('./CandlestickScene'), {
  ssr: false,
  loading: () => null,
})

const OrderOverlay = dynamic(() => import('./OrderOverlay'), { ssr: false })

interface HeroV4Props {
  eyebrow?: string
  word1?: string
  word2?: string
  subcopy?: string
  primaryCta?: { label: string; href: string }
  secondaryCta?: { label: string; href: string }
}

export default function HeroV4({
  eyebrow = 'Futures funding, done right',
  word1 = 'Get Funded.',
  word2 = 'Get Paid.',
  subcopy = 'Instant payouts. No consistency rules. No minimum days.',
  primaryCta = { label: 'Start Evaluation', href: '#pricing' },
  secondaryCta = { label: 'See Payouts', href: '#funded-certificates' },
}: HeroV4Props) {
  const [frozen, setFrozen] = useState(false)
  const [mounted, setMounted] = useState(false)

  const [sceneReady, setSceneReady] = useState(false)

  const [use3d, setUse3d] = useState(false)

  const marketRef = useRef<MarketRef['current']>({
    price: CENTER_PRICE,
    trend: 0,
    plan: buildTradePlan(1, CENTER_PRICE),
  })

  useEffect(() => {
    setMounted(true)
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setFrozen(mq.matches)
    const onChange = (e: MediaQueryListEvent) => setFrozen(e.matches)
    mq.addEventListener('change', onChange)

    const smallOrTouch = window.matchMedia('(max-width: 768px), (pointer: coarse)')
    const desktop = !smallOrTouch.matches
    const resolve3d = () => setUse3d(!smallOrTouch.matches)
    resolve3d()
    smallOrTouch.addEventListener('change', resolve3d)

    let rafId: number | undefined
    let toId: ReturnType<typeof setTimeout> | undefined
    if (desktop) {
      const preload = (
        CandlestickScene as unknown as { preload?: () => void }
      ).preload
      if (typeof preload === 'function') {
        try {
          preload()
        } catch {

        }
      }
      rafId = requestAnimationFrame(() => {
        toId = setTimeout(() => setSceneReady(true), 200)
      })
    }

    return () => {
      mq.removeEventListener('change', onChange)
      smallOrTouch.removeEventListener('change', resolve3d)
      if (rafId !== undefined) cancelAnimationFrame(rafId)
      if (toId !== undefined) clearTimeout(toId)
    }
  }, [])

  const scrollToHash = (href: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    const id = href.startsWith('#') ? href.slice(1) : ''
    if (!id) return
    const el = document.getElementById(id)
    if (!el) return
    e.preventDefault()
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
  }

  return (
    <section className="hv4-root" aria-label={`${BRAND.name} hero`}>
      <div className="hv4-vignette" aria-hidden="true" />

      {

 }
      {mounted && use3d && (
        <div className="hv4-canvas-wrap" aria-hidden="true">
          {

 }
          {sceneReady && (
            <CandlestickScene frozen={frozen} marketRef={marketRef} />
          )}
        </div>
      )}

      {

 }
      {mounted && sceneReady && use3d && (
        <OrderOverlay frozen={frozen} marketRef={marketRef} />
      )}

      {

 }
      <div className="hv4-inner">
        {
 }
        <div className="hv4-head">
          <span className="hv4-eyebrow">{eyebrow}</span>

          <h1 className="hv4-title">
            <span className="hv4-chrome-text hv4-chrome-serif">{word1}</span>
            <span className="hv4-chrome-text hv4-chrome-sans">{word2}</span>
          </h1>

          <p className="hv4-sub">{subcopy}</p>

          <div className="hv4-cta">
            <Link
              href={primaryCta.href}
              className="hv4-btn hv4-btn-primary"
              onClick={scrollToHash(primaryCta.href)}
            >
              {primaryCta.label}
            </Link>
            <Link
              href={secondaryCta.href}
              className="hv4-btn hv4-btn-ghost"
              onClick={scrollToHash(secondaryCta.href)}
            >
              {secondaryCta.label}
            </Link>
          </div>
        </div>

        {
 }
        <div className="hv4-chart-spacer" aria-hidden="true" />

        { }
        <div className="hv4-foot">
          <p className="hv4-disclaimer">
            Trading futures involves substantial risk of loss.
          </p>
        </div>
      </div>
    </section>
  )
}
