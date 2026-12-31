import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import fs from 'node:fs'
import path from 'node:path'
import {
  TRADESEA_STANDARD_EVAL_PRICING,
  tradeseaPremiumNote,
} from '../../src/lib/tradesea-pricing'
import { TRADESEA_LAUNCH_SURFACES } from '../../src/lib/tradesea-launch-funnel'
import { TRADESEA_WAITLIST_HREF } from '../../src/lib/tradesea-public-intent'

;(globalThis as unknown as { React: typeof React }).React = React

const root = path.join(__dirname, '../..')
const read = (relativePath: string) =>
  fs.readFileSync(path.join(root, relativePath), 'utf8')

const v2Route = read('src/app/v2/page.tsx')
const v3Route = read('src/app/home-preview/page.tsx')
const pricingV2Source = read('src/components/home/PricingV2.tsx')
const pricingV3Source = read('src/components/home-v3/PricingV3.tsx')
const middlewareSource = read('src/middleware.ts')

const UNSUPPORTED_PREVIEW_COPY =
  /\bR\s*\|\s*Trader\b|\bRTrader\b|lock launch pricing|launch-day heads-up|early[- ]access pricing|microsecond execution/i

function hrefs(html: string): string[] {
  return [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1])
}

describe('public legacy homepage preview routes', () => {
  it('/v2 and /home-preview still route to their intended designs and stay noindex', () => {
    expect(v2Route).toContain("import HomeV2 from '@/components/home/HomeV2'")
    expect(v2Route).toContain('<HomeV2 />')
    expect(v2Route).toContain('robots: { index: false, follow: false }')

    expect(v3Route).toContain("import HomeV3 from '@/components/home-v3/HomeV3'")
    expect(v3Route).toContain('<HomeV3 />')
    expect(v3Route).toContain('robots: { index: false, follow: false }')
  })

  it('neither public preview route is accidentally placed behind middleware auth', () => {
    const protectedDeclaration = middlewareSource.match(
      /const protectedRoutes\s*=\s*\[[^\]]*\]/,
    )?.[0]

    expect(protectedDeclaration).toBeDefined()
    expect(protectedDeclaration).not.toMatch(/['"]\/v2['"]/)
    expect(protectedDeclaration).not.toMatch(/['"]\/home-preview['"]/)
  })
})

describe('/v2 TradeSea pricing', () => {

  it('ignores a stale TradeSea provider and advertises nothing about TradeSea', async () => {
    const { default: PricingV2 } = await import('../../src/components/home/PricingV2')
    const html = renderToStaticMarkup(
      React.createElement(PricingV2, {
        provider: 'tradesea',
        setProvider: () => undefined,
        billingStyle: 'instant',
        setBillingStyle: () => undefined,

        refCode: 'SHOULD_NOT_REACH_THE_HIDDEN_PROVIDER',
      }),
    )

    expect(html).not.toMatch(/tradesea/i)
    expect(html).not.toContain('Coming Soon')
    expect(html).not.toContain(tradeseaPremiumNote())
    for (const tier of TRADESEA_STANDARD_EVAL_PRICING) {
      expect(html).not.toContain(`$${tier.priceUsd.toFixed(2)}`)
    }
    expect(html).not.toMatch(UNSUPPORTED_PREVIEW_COPY)

    const links = hrefs(html)
    expect(links).not.toContain(TRADESEA_WAITLIST_HREF)
    expect(html).not.toContain('Notify Me')
    for (const href of links) {
      expect(href).not.toMatch(/accountProvider=tradesea/i)
    }
  })

  it('offers no TradeSea option in the provider toggle', async () => {
    const { default: PricingV2 } = await import('../../src/components/home/PricingV2')
    const html = renderToStaticMarkup(
      React.createElement(PricingV2, {
        provider: 'volumetrica',
        setProvider: () => undefined,
        billingStyle: 'standard',
        setBillingStyle: () => undefined,
        refCode: '',
      }),
    )

    expect(html).not.toMatch(/tradesea/i)
  })

  it('uses the checked-in Coming Soon gate and emits typed impression/click events', () => {
    expect(pricingV2Source).toContain('isTradeseaCheckedInComingSoon()')
    expect(pricingV2Source).toContain("trackTradeseaLaunchImpression('home_v2_pricing'")
    expect(pricingV2Source).toContain("trackTradeseaComingSoonClick('home_v2_pricing'")
    expect(pricingV2Source).toContain('TRADESEA_STANDARD_EVAL_PRICING.map')
    expect(pricingV2Source).not.toMatch(UNSUPPORTED_PREVIEW_COPY)
  })

  it('keeps an affiliate value inert in live registration links', async () => {
    const { default: PricingV2 } = await import('../../src/components/home/PricingV2')
    const html = renderToStaticMarkup(
      React.createElement(PricingV2, {
        provider: 'volumetrica',
        setProvider: () => undefined,
        billingStyle: 'standard',
        setBillingStyle: () => undefined,
        refCode: 'partner&accountProvider=tradesea&size=150k',
      }),
    )

    for (const href of hrefs(html)) {
      const url = new URL(href.replaceAll('&amp;', '&'), 'https://pilot.test')
      expect(url.searchParams.has('accountProvider')).toBe(false)
      expect(url.searchParams.get('ref')).toBe(
        'partner&accountProvider=tradesea&size=150k',
      )
      expect(url.searchParams.getAll('size')).toHaveLength(1)
    }
  })
})

describe('/home-preview TradeSea pricing', () => {
  it('derives one standard-eval card per canonical tier and has no copied ladder', () => {
    expect(pricingV3Source).toContain(
      'const TRADESEA_PLANS: TsPlan[] = TRADESEA_STANDARD_EVAL_PRICING.map',
    )
    expect(pricingV3Source).not.toContain('Record<BillingStyle, TsPlan[]>')
    expect(pricingV3Source).not.toMatch(
      /\bpriceNum:\s*(?:70|130|178|190|250|430|574|694)\b/,
    )
    expect(pricingV3Source).not.toContain('TRADESEA_PLANS[tsStyle]')
    expect(pricingV3Source).not.toMatch(UNSUPPORTED_PREVIEW_COPY)
    expect(pricingV3Source).toContain('{tradeseaPremiumNote()}')
  })

  it('keeps every TradeSea CTA on Notify Me and emits typed impression/click events', () => {
    expect(pricingV3Source).toContain('href={TRADESEA_WAITLIST_HREF}')
    expect(pricingV3Source).toContain('Notify Me →')
    expect(pricingV3Source).toContain('isTradeseaCheckedInComingSoon()')
    expect(pricingV3Source).toContain("trackTradeseaLaunchImpression('home_v3_pricing'")
    expect(pricingV3Source).toContain("trackTradeseaComingSoonClick('home_v3_pricing'")
  })

  it('has distinct privacy-safe surface ids for both legacy previews', () => {
    expect(TRADESEA_LAUNCH_SURFACES).toContain('home_v2_pricing')
    expect(TRADESEA_LAUNCH_SURFACES).toContain('home_v3_pricing')
  })
})
