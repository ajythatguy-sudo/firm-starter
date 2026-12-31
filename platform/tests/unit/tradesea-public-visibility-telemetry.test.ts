import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import fs from 'node:fs'
import path from 'node:path'

;(globalThis as unknown as { React: typeof React }).React = React

const root = path.join(__dirname, '../..')
const read = (relativePath: string) =>
  fs.readFileSync(path.join(root, relativePath), 'utf8')

const pricingV4 = read('src/components/home-v4/PricingV4.tsx')
const platformsV4 = read('src/components/home-v4/PlatformsV4.tsx')
const pricingV2 = read('src/components/home/PricingV2.tsx')
const rules = read('src/app/rules/page.tsx')
const accounts = read('src/app/accounts/page.tsx')
const trustedByCss = read('src/components/home-v4/home-v4-page.css')
const launchRoute = read('src/app/api/tradesea-launch-event/route.ts')

function expectRevealGatedImpression(
  source: string,
  eventCall: string,
): void {
  const guardIndex = source.indexOf('if (!shown || !tradeseaComingSoon) return')
  const eventIndex = source.indexOf(eventCall)
  const dependencyIndex = source.indexOf('[shown, tradeseaComingSoon]', eventIndex)

  expect(guardIndex).toBeGreaterThan(-1)
  expect(eventIndex).toBeGreaterThan(guardIndex)
  expect(dependencyIndex).toBeGreaterThan(eventIndex)
}

describe('V4 TradeSea impressions reflect actual reveal visibility', () => {
  it('does not count the pricing card before the pricing section is shown', () => {
    expectRevealGatedImpression(
      pricingV4,
      "trackTradeseaLaunchImpression('home_pricing'",
    )
  })

  it('does not count the platform card before the platforms section is shown', () => {
    expectRevealGatedImpression(
      platformsV4,
      "trackTradeseaLaunchImpression('home_platforms'",
    )
  })
})

describe('all below-fold TradeSea impressions require element visibility', () => {
  it('gates the V2 pricing impression on the pricing section reveal', () => {
    expect(pricingV2).toContain('const { ref, shown } = useReveal<HTMLElement>')
    expect(pricingV2).toContain('if (!shown || !tradeseaComingSoon) return')
    expect(pricingV2).toContain('<section ref={ref} id="pricing"')
  })

  it('gates the rules impression on the TradeSea card itself', () => {
    expect(rules).toContain('shown: tradeseaPlatformShown')
    expect(rules).toContain('if (!TRADESEA_VISIBLE || !tradeseaPlatformShown) return')
    expect(rules).toContain('ref={tradeseaPlatformRef}')
  })

  it('gates the accounts-catalog impression on the provider selector', () => {
    expect(accounts).toContain('shown: tradeseaPlatformShown')
    expect(accounts).toContain('if (!tradeseaPlatformShown || !tradeseaComingSoon) return')
    expect(accounts).toContain('ref={tradeseaPlatformRef}')
  })
})

describe('TradeSea partner-logo qualifiers', () => {

  it('renders no TradeSea mark in the live V4 trust strip while hidden', async () => {
    const { default: TrustedByStrip } = await import(
      '../../src/components/home-v4/TrustedByStrip'
    )
    const html = renderToStaticMarkup(React.createElement(TrustedByStrip))

    expect(html).not.toMatch(/tradesea/i)
    expect(html).not.toContain('Coming Soon')

    expect(html).toContain('/partners/cme.svg')
    expect(html).toContain('/partners/wealthcharts.png')

    expect(trustedByCss).toContain('.hv4-trusted-coming-soon')
    expect(read('src/components/home-v4/TrustedByStrip.tsx'))
      .toContain('isTradeseaCheckedInComingSoon()')
  })

  it('marks TradeSea Coming Soon visibly and accessibly in the V2 proof strip', async () => {
    const { default: HomepageProofStrip } = await import(
      '../../src/components/HomepageProofStrip'
    )
    const html = renderToStaticMarkup(React.createElement(HomepageProofStrip))

    expect(html).toContain('/partners/tradesea.webp')
    expect(html).toContain('alt="Tradesea.ai — Coming Soon"')
    expect(html.match(/>Coming Soon</g)).toHaveLength(2)
  })

  it('qualifies TradeSea on the public noindex design-lab marquee', async () => {
    const { PixelHero } = await import(
      '../../src/components/ui/pixel-perfect-hero'
    )
    const html = renderToStaticMarkup(React.createElement(PixelHero))

    expect(html).toContain('/partners/tradesea.webp')
    expect(html).toContain('alt="TradeSea — Coming Soon"')
    expect(html.match(/>Coming Soon</g)).toHaveLength(2)
  })
})

describe('launch-event privacy documentation matches the limiter behavior', () => {
  it('limits the no-PII claim to event payload/persistence', () => {
    expect(launchRoute).toContain('No email, cookie, user id, IP,')
    expect(launchRoute).toContain('copied into the event payload/table')
    expect(launchRoute).toContain('may retain a raw')
    expect(launchRoute).not.toContain('request address transiently')
  })
})
