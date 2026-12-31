import { describe, test, expect, beforeEach, afterAll, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import fs from 'fs'
import path from 'path'

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}))

;(globalThis as unknown as { React: typeof React }).React = React

const env = process.env as Record<string, string | undefined>
const ORIGINAL = {
  visible: env.NEXT_PUBLIC_TRADESEA_ENABLED,
  purchase: env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED,
  server: env.TRADESEA_CUSTOMER_PURCHASE_ENABLED,
  wcVisible: env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED,
  wcPurchase: env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED,
}

function setProductionEnv() {
  delete env.NEXT_PUBLIC_TRADESEA_ENABLED
  delete env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED
  delete env.TRADESEA_CUSTOMER_PURCHASE_ENABLED

  env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED = 'true'
  env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED = 'true'
}

function setEnvOptOut() {
  env.NEXT_PUBLIC_TRADESEA_ENABLED = 'false'
  delete env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED
  delete env.TRADESEA_CUSTOMER_PURCHASE_ENABLED
  env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED = 'true'
  env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED = 'true'
}

function setStalePublicFlagsOn() {
  env.NEXT_PUBLIC_TRADESEA_ENABLED = 'true'
  env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED = 'true'
  delete env.TRADESEA_CUSTOMER_PURCHASE_ENABLED
  env.NEXT_PUBLIC_WEALTHCHARTS_ENABLED = 'true'
  env.NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED = 'true'
}

function expectNoTradeseaTrace(html: string) {
  expect(html).not.toMatch(/tradesea/i)
  expect(html).not.toContain('/tradesea-logo.webp')
  expect(html).not.toContain('/partners/tradesea')
  expect(tradeseaButtons(html)).toEqual([])
  expect(tradeseaHrefs(html)).toEqual([])
}

beforeEach(setProductionEnv)

afterAll(() => {
  for (const [k, v] of [
    ['NEXT_PUBLIC_TRADESEA_ENABLED', ORIGINAL.visible],
    ['NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED', ORIGINAL.purchase],
    ['TRADESEA_CUSTOMER_PURCHASE_ENABLED', ORIGINAL.server],
    ['NEXT_PUBLIC_WEALTHCHARTS_ENABLED', ORIGINAL.wcVisible],
    ['NEXT_PUBLIC_WEALTHCHARTS_PURCHASE_ENABLED', ORIGINAL.wcPurchase],
  ] as const) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
})

async function render(modulePath: string): Promise<string> {
  const mod = await import(modulePath)
  return renderToStaticMarkup(React.createElement(mod.default))
}

const readSource = (relativePath: string): string =>
  fs.readFileSync(path.join(__dirname, '../..', relativePath), 'utf8')

const stripStyles = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '')

function tradeseaButtons(html: string): string[] {
  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) || []
  return buttons.filter((b) => /tradesea/i.test(b))
}

function tradeseaHrefs(html: string): string[] {
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])
  return hrefs.filter((h) => /tradesea/i.test(h))
}

const PRICES = ['$139', '$159', '$278', '$338']

describe('flags: the checked-in constants that yield HIDDEN', () => {
  test('production env -> hidden, not selectable, no coming-soon announcement', async () => {
    const f = await import('../../src/lib/tradesea-flags')
    expect(f.TRADESEA_PUBLIC_ANNOUNCEMENT).toBe('hidden')
    expect(f.isTradeseaVisible()).toBe(false)
    expect(f.isTradeseaSelectable()).toBe(false)
    expect(f.isTradeseaComingSoon()).toBe(false)
    expect(f.isTradeseaCheckedInComingSoon()).toBe(false)
    expect(f.isTradeseaPlatformSelectable(f.TRADESEA_PLATFORM_NAME)).toBe(false)

    expect(f.isTradeseaPlatformSelectable('DeepCharts Web')).toBe(true)
    expect(f.isTradeseaPlatformSelectable('WealthCharts')).toBe(true)
  })

  test('an explicit env opt-out keeps it hidden', async () => {
    setEnvOptOut()
    const f = await import('../../src/lib/tradesea-flags')
    expect(f.isTradeseaVisible()).toBe(false)
    expect(f.isTradeseaComingSoon()).toBe(false)
    expect(f.isTradeseaPlatformSelectable('Tradesea')).toBe(false)
  })

  test('both public flags ON cannot re-announce it, nor exceed the release ceiling', async () => {
    setStalePublicFlagsOn()
    const f = await import('../../src/lib/tradesea-flags')

    expect(f.TRADESEA_PUBLIC_RELEASE_CEILING).toBe('coming_soon')

    expect(f.TRADESEA_PUBLIC_ANNOUNCEMENT).toBe('hidden')
    expect(f.isTradeseaVisible()).toBe(false)
    expect(f.isTradeseaSelectable()).toBe(false)
    expect(f.isTradeseaComingSoon()).toBe(false)
    expect(f.isTradeseaCheckedInComingSoon()).toBe(false)
    expect(f.isTradeseaPlatformSelectable('Tradesea')).toBe(false)
  })

  test('a direct TradeSea provider intent resolves to blocked, never DeepCharts', async () => {
    const f = await import('../../src/lib/tradesea-flags')
    expect(f.resolveLiveCustomerCheckoutProvider('tradesea', {
      wealthchartsEnabled: true,
    })).toBeNull()
    expect(f.resolveLiveCustomerCheckoutProvider('Tradesea (Rithmic)', {
      wealthchartsEnabled: true,
    })).toBeNull()
    expect(f.resolveLiveCustomerCheckoutProvider('volumetrica', {
      wealthchartsEnabled: true,
    })).toBe('volumetrica')
  })

  test('classifies every explicit provider intent without unsafe fallback', async () => {
    const f = await import('../../src/lib/tradesea-flags')
    const enabled = { wealthchartsEnabled: true }
    const disabled = { wealthchartsEnabled: false }

    expect(f.resolveCustomerCheckoutProviderIntent(null, enabled)).toEqual({
      kind: 'absent',
      provider: 'volumetrica',
    })
    expect(f.resolveCustomerCheckoutProviderIntent(' ', enabled)).toEqual({
      kind: 'absent',
      provider: 'volumetrica',
    })
    expect(f.resolveCustomerCheckoutProviderIntent('deepcharts', enabled)).toEqual({
      kind: 'live',
      provider: 'volumetrica',
    })
    expect(f.resolveCustomerCheckoutProviderIntent('wealthcharts', enabled)).toEqual({
      kind: 'live',
      provider: 'wealthcharts',
    })
    expect(f.resolveCustomerCheckoutProviderIntent('wealthcharts', disabled)).toEqual({
      kind: 'provider_unavailable',
      provider: null,
    })
    expect(f.resolveCustomerCheckoutProviderIntent('rithmic', enabled)).toEqual({
      kind: 'tradesea_coming_soon',
      provider: null,
    })
    expect(f.resolveCustomerCheckoutProviderIntent('unknown-provider', enabled)).toEqual({
      kind: 'invalid_provider',
      provider: null,
    })
    expect(f.resolveLiveCustomerCheckoutProvider('unknown-provider', enabled)).toBeNull()
    expect(f.resolveLiveCustomerCheckoutProvider('wealthcharts', disabled)).toBeNull()
  })

  test('all historical direct-URL forms recognize TradeSea with trim/case handling', async () => {
    const { hasTradeseaRegistrationIntent } = await import(
      '../../src/lib/tradesea-public-intent'
    )
    const directUrls = [
      '?tradesea=50k',
      '?accountProvider=%20TrAdEsEa%20',
      '?provider=tradesea',
      '?platform=%20Tradesea%20%28Rithmic%29%20',
    ]

    for (const query of directUrls) {
      expect(
        hasTradeseaRegistrationIntent(new URLSearchParams(query)),
        `expected ${query} to remain a blocked TradeSea intent`,
      ).toBe(true)
    }

    expect(
      hasTradeseaRegistrationIntent(
        new URLSearchParams('?accountProvider=wealthcharts'),
      ),
    ).toBe(false)
  })
})

describe('homepage PricingV4', () => {
  test('renders NO Tradesea chip, price, premium copy, or waitlist link', async () => {
    const html = stripStyles(await render('../../src/components/home-v4/PricingV4'))
    const { tradeseaPremiumNote } = await import('../../src/lib/tradesea-pricing')

    expectNoTradeseaTrace(html)
    expect(html).not.toContain(tradeseaPremiumNote())

    expect(html).toMatch(/DeepCharts|WealthCharts/)
  })

  test('the Tradesea-only price ladder never reaches the homepage', async () => {
    const html = stripStyles(await render('../../src/components/home-v4/PricingV4'))
    for (const p of PRICES) expect(html, `leaked ${p}`).not.toContain(p)
  })

  test('stays hidden even when a stale deployment turns both public flags on', async () => {
    setStalePublicFlagsOn()
    const html = stripStyles(await render('../../src/components/home-v4/PricingV4'))
    expectNoTradeseaTrace(html)
  })

  test('tracks a Coming Soon impression and Notify Me click without gating navigation', () => {
    const source = readSource('src/components/home-v4/PricingV4.tsx')
    expect(source).toContain("trackTradeseaLaunchImpression('home_pricing'")
    expect(source).toContain("trackTradeseaComingSoonClick('home_pricing'")
    expect(source).toContain("placement: 'pricing_card'")
    expect(source).toContain("placement: 'pricing_cta'")
  })
})

describe('homepage PlatformsV4 (Platforms We Support)', () => {
  test('lists ONLY the two live platforms — no Tradesea tile', async () => {
    const html = stripStyles(await render('../../src/components/home-v4/PlatformsV4'))
    expect(html).toContain('DeepCharts')
    expect(html).toContain('WealthCharts')
    expectNoTradeseaTrace(html)
  })

  test('the section subheading carries no Tradesea coming-soon suffix', async () => {
    const html = stripStyles(await render('../../src/components/home-v4/PlatformsV4'))
    expect(html.toLowerCase()).not.toMatch(/tradesea[^.]*coming soon/)
    expect(html).not.toContain('Coming Soon')
  })

  test('customer copy never points at R|Trader Pro or a Rithmic download host', async () => {
    const html = stripStyles(await render('../../src/components/home-v4/PlatformsV4'))
    expect(html).not.toMatch(/\bR\s*\|\s*Trader\b|\bRTrader\b/i)
    expect(html.toLowerCase()).not.toContain('downloads.rithmic.com')
  })

  test('offers NO way to pick or buy it — the grid is display only', async () => {
    const html = stripStyles(await render('../../src/components/home-v4/PlatformsV4'))
    expect(tradeseaButtons(html)).toEqual([])
    expect(tradeseaHrefs(html)).toEqual([])
  })

  test('stays hidden even when a stale deployment turns both public flags on', async () => {
    setStalePublicFlagsOn()
    const html = stripStyles(await render('../../src/components/home-v4/PlatformsV4'))
    expectNoTradeseaTrace(html)
    expect(html).toContain('DeepCharts')
    expect(html).toContain('WealthCharts')
  })

  test('the tile + impression plumbing is retained in source, only dormant', () => {
    const source = readSource('src/components/home-v4/PlatformsV4.tsx')
    expect(source).toContain('isTradeseaCheckedInComingSoon()')
    expect(source).toContain("trackTradeseaLaunchImpression('home_platforms'")
    expect(source).toContain("placement: 'platform_card'")
  })
})

describe('homepage TrustedByStrip', () => {
  test('drops the Tradesea partner mark while keeping the real partners', async () => {
    const html = stripStyles(await render('../../src/components/home-v4/TrustedByStrip'))
    expectNoTradeseaTrace(html)
    expect(html).toContain('/partners/cme.svg')
    expect(html).toContain('/partners/wealthcharts.png')
  })

  test('stays hidden even when a stale deployment turns both public flags on', async () => {
    setStalePublicFlagsOn()
    const html = stripStyles(await render('../../src/components/home-v4/TrustedByStrip'))
    expectNoTradeseaTrace(html)
  })
})

describe('/rules Trading Platform section', () => {
  test('lists only DeepCharts and WealthCharts — no Tradesea entry', async () => {
    const html = stripStyles(await render('../../src/app/rules/page'))
    expect(html).toContain('DeepCharts')
    expect(html).toContain('WealthCharts')
    expectNoTradeseaTrace(html)
    expect(html).not.toContain('Not yet available for purchase')
  })

  test('no Tradesea premium copy and never points at R|Trader Pro', async () => {
    const html = stripStyles(await render('../../src/app/rules/page'))
    const { tradeseaPremiumNote } = await import('../../src/lib/tradesea-pricing')
    expect(html).not.toContain(tradeseaPremiumNote())
    expect(html).not.toMatch(/\bR\s*\|\s*Trader\b|\bRTrader\b/i)
    expect(html.toLowerCase()).not.toContain('downloads.rithmic.com')
  })

  test('stays hidden even when a stale deployment turns both public flags on', async () => {
    setStalePublicFlagsOn()
    const html = stripStyles(await render('../../src/app/rules/page'))
    expectNoTradeseaTrace(html)
    expect(html).toContain('DeepCharts')
  })

  test('the impression + Notify Me plumbing is retained in source, only dormant', () => {
    const source = readSource('src/app/rules/page.tsx')
    expect(source).toContain('isTradeseaCheckedInComingSoon()')
    expect(source).toContain("trackTradeseaLaunchImpression('rules'")
    expect(source).toContain("trackTradeseaComingSoonClick('rules'")
  })
})

describe('/accounts page', () => {
  test('renders no Tradesea platform pill at all', async () => {
    const html = stripStyles(await render('../../src/app/accounts/page'))
    expectNoTradeseaTrace(html)
  })

  test('shows no Tradesea logo, price ladder, or premium explanation', async () => {
    const html = stripStyles(await render('../../src/app/accounts/page'))
    const { tradeseaPremiumNote } = await import('../../src/lib/tradesea-pricing')

    expect(html).not.toContain('/tradesea-logo.webp')
    for (const p of PRICES) expect(html, `leaked ${p}`).not.toContain(p)
    expect(html).not.toContain(tradeseaPremiumNote())
  })

  test('no Tradesea link of any kind, and no buy CTA carries the provider', async () => {
    const html = stripStyles(await render('../../src/app/accounts/page'))
    expect(tradeseaHrefs(html)).toEqual([])

    expect(html).not.toContain('accountProvider=tradesea')
  })

  test('stays hidden even when a stale deployment turns both public flags on', async () => {
    setStalePublicFlagsOn()
    const html = stripStyles(await render('../../src/app/accounts/page'))
    expectNoTradeseaTrace(html)
  })

  test('a direct TradeSea provider query becomes Notify Me, never a live checkout link', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../src/app/accounts/page.tsx'),
      'utf8',
    )
    expect(src).toContain('resolvePublicCheckoutProviderIntent(searchParams')
    expect(src).toContain(
      'providerOverride?.fingerprint === providerQueryFingerprint',
    )
    expect(src).toContain("currentProviderIntent.kind === 'tradesea_coming_soon'")
    expect(src).toContain("currentProviderIntent.kind === 'provider_unavailable'")
    expect(src).toContain("currentProviderIntent.kind === 'invalid_provider'")
    expect(src).toContain("if (directTradeseaIntent) return '/accounts/tradesea#waitlist'")
    expect(src).toContain('if (checkoutDisabled || neutralProviderBlock) return')
    expect(src).toContain("? 'Notify Me'")
    expect(src).toContain("? 'Choose a Live Platform'")
    expect(src).not.toContain('accountProvider=tradesea')
  })

  test('records the catalog impression and each owned Coming Soon click placement', () => {
    const src = readSource('src/app/accounts/page.tsx')
    expect(src).toContain("trackTradeseaLaunchImpression('accounts_catalog'")
    expect(src).toContain("trackTradeseaComingSoonClick('accounts_catalog'")
    expect(src).toContain("placement: 'platform_option'")
    expect(src).toContain("placement: 'info_link'")
    expect(src).toContain("placement: 'pricing_cta'")
  })
})

describe('checkout-v4 configurator', () => {
  test('the platform step lists NO Tradesea option', async () => {
    const html = stripStyles(await render('../../src/components/checkout-v4/CheckoutV4'))

    expectNoTradeseaTrace(html)
    expect(html).not.toContain('cfg4-platform-opt--soon')

    expect(html).toMatch(/DeepCharts|WealthCharts/)
  })

  test('no Tradesea premium or waitlist copy in the configurator', async () => {
    const html = stripStyles(await render('../../src/components/checkout-v4/CheckoutV4'))
    const { tradeseaPremiumNote } = await import('../../src/lib/tradesea-pricing')
    expect(html).not.toContain(tradeseaPremiumNote())
    expect(html).not.toContain('Notify Me')
  })

  test('stays hidden even when a stale deployment turns both public flags on', async () => {

    setStalePublicFlagsOn()
    const html = stripStyles(await render('../../src/components/checkout-v4/CheckoutV4'))
    expectNoTradeseaTrace(html)
    expect(html).toMatch(/DeepCharts|WealthCharts/)
  })

  test('the option + impression plumbing is retained in source, only dormant', () => {
    const src = readSource('src/components/checkout-v4/CheckoutV4.tsx')
    expect(src).toContain('isTradeseaCheckedInComingSoon()')
    expect(src).toContain('observeVisibilityOnce(')
    expect(src).toContain('tradeseaPlatformOptionRef.current')
    expect(src).toContain('ref={isTradesea ? tradeseaPlatformOptionRef : undefined}')
    expect(src).toContain("trackTradeseaLaunchImpression('checkout_v4'")
    expect(src).toContain("trackTradeseaComingSoonClick('checkout_v4'")
    expect(src).toContain("placement: 'platform_option'")
    expect(src).not.toContain("await trackTradeseaComingSoonClick('checkout_v4'")
  })
})

describe('/accounts/tradesea', () => {
  test('shows the NEW prices and the per-size premium, not the old ladder', async () => {
    const html = stripStyles(await render('../../src/app/accounts/tradesea/page'))
    const { tradeseaPremiumNote } = await import('../../src/lib/tradesea-pricing')

    for (const p of PRICES) expect(html, `missing ${p}`).toContain(p)
    expect(html).toContain(tradeseaPremiumNote())

    expect(html).not.toContain('>$70<')
    expect(html).not.toContain('>$130<')
    expect(html).not.toContain('>$190<')
    expect(html).not.toContain('>$250<')
  })

  test('replaces every tier purchase CTA with an enabled Notify Me link', async () => {
    const html = stripStyles(await render('../../src/app/accounts/tradesea/page'))
    const notifyLinks = (html.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) || []).filter((a) =>
      /href="#waitlist"/.test(a) && /Notify Me/.test(a),
    )
    expect(notifyLinks.length).toBe(5)
    expect(html.match(/Coming Soon/g)?.length).toBeGreaterThanOrEqual(5)
    expect(html).not.toMatch(/Get \$|Start Checkout|Buy Now/)
  })

  test('contains no dormant customer purchase path even if public purchase env is on', async () => {
    env.NEXT_PUBLIC_TRADESEA_PURCHASE_ENABLED = 'true'
    const html = stripStyles(await render('../../src/app/accounts/tradesea/page'))
    const source = fs.readFileSync(
      path.join(__dirname, '../../src/app/accounts/tradesea/page.tsx'),
      'utf8',
    )

    expect(html).toContain('Coming Soon')
    expect(html).toContain('Notify Me')
    expect(source).not.toContain('LAUNCH_LIVE')
    expect(source).not.toContain('startCheckout')
    expect(source).not.toContain('RequireAddress')
    expect(source).not.toContain("fetch('/api/checkout/tradesea'")
    expect(source).not.toContain("fetch('/api/notify-me'")
    expect(source).not.toContain('/register?tradesea=')
    expect(source).toContain('joinTradeseaWaitlist')
  })

  test('tracks the landing impression, CTA clicks, and successful waitlist conversion', () => {
    const source = readSource('src/app/accounts/tradesea/page.tsx')
    expect(source).toContain("trackTradeseaLaunchImpression('tradesea_landing'")
    expect(source).toContain("trackTradeseaComingSoonClick('tradesea_landing'")
    expect(source).toContain("surface: 'tradesea_landing'")
    expect(source).toContain("placement: 'hero_cta'")
    expect(source).toContain("placement: 'pricing_cta'")
    expect(source).toContain("placement: 'waitlist_form'")
    expect(source).toContain('accountSize: tier.sizeKey')
  })

  test('makes no launch-date, automatic-funding, payout-SLA, or compatibility promise', async () => {
    const html = stripStyles(await render('../../src/app/accounts/tradesea/page'))
    const source = fs.readFileSync(
      path.join(__dirname, '../../src/app/accounts/tradesea/page.tsx'),
      'utf8',
    )

    expect(source).not.toMatch(/launching this summer|24\s*[-–]\s*48\s*hours/i)
    expect(source).not.toMatch(/provisioned automatically|auto[- ]funded/i)
    expect(source).not.toMatch(/\bR\s*\|\s*Trader\b|\bRTrader\b/i)
    expect(source).not.toMatch(/Sierra Chart|NinjaTrader|MotiveWave|Bookmap|Quantower/i)
    expect(source).toContain('There is no public launch date yet')
    expect(source).toContain('no payout-speed promise')
    expect(html).toContain('Coming Soon')
  })
})

describe('/dashboard/checkout platform tiles', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../../src/app/dashboard/checkout/page.tsx'),
    'utf8',
  )

  test('Tradesea is a display-only tile with NO provider id', () => {
    expect(src).toContain("{ id: null, name: 'Tradesea'")
    expect(src).toContain('comingSoon: true')
  })

  test('a tile without an id can never be selected', () => {

    expect(src).toContain('if (!tileDisabled && selectedProvider)')
    expect(src).toContain("resolveCheckoutProviderSelection(current, selectedProvider, 'explicit')")
    expect(src).toContain('disabled={tileDisabled}')
  })

  test('the tile is gated on the checked-in ceiling, independent of env flags', () => {
    expect(src).toContain('const tradeseaComingSoon = isTradeseaCheckedInComingSoon()')
    expect(src).toContain('...(tradeseaComingSoon')
  })

  test('a direct TradeSea query remains blocked and disables both checkout stages', () => {
    expect(src).toContain('resolvePublicCheckoutProviderIntent(')
    expect(src).toContain('checkoutProviderQueryFingerprint(searchParams)')
    expect(src).toContain('isCheckoutProviderQuerySynchronized(')
    expect(src).toContain('const providerAdmissionReady =')
    expect(src).toContain('setCustomerProviderIntent(initialProviderIntent)')
    expect(src).toContain('setCheckoutReady(false)')
    expect(src).toContain('!checkoutReady || !providerAdmissionReady')
    expect(src).toContain("setCardNumber('')")
    expect(src).toContain("setCardExpiry('')")
    expect(src).toContain("setCardCvv('')")
    expect(src).toContain("if (!providerQuerySynchronized)")
    expect(src).toContain("if (effectiveAccountProvider === null)")
    expect(src).toContain("if (selectedCheckoutProvider === null)")
    expect(src).toContain('activeCardSubmissionRef.current')
    expect(src).toContain('const admissionCurrentAfterFetch = cardSubmissionIsCurrent()')
    expect(src).toContain('if (!admissionCurrentAfterFetch || !cardSubmissionIsCurrent()) return')
    expect(src).toContain('finishCardSubmission()')
    expect(src).toContain('accountProvider: selectedCheckoutProvider')
    expect(src).toContain('disabled={loading || cardProcessing || !guestFieldsValid || !acknowledgmentsComplete || !providerAdmissionReady}')
    expect(src).toContain('cardProcessing || !providerAdmissionReady')
    const providerResetEffect = src.slice(
      src.indexOf('if (!checkoutProviderQueryRequiresReset('),
      src.indexOf('const [powerupCatalog', src.indexOf('if (!checkoutProviderQueryRequiresReset(')),
    )
    expect(providerResetEffect).not.toContain('setCardProcessing(false)')
    expect(src).toContain('/accounts/tradesea#waitlist')
    expect(src).toContain('Notify Me')
  })

  test('records the dashboard option impression and Notify Me click', () => {
    expect(src).toContain('if (!authChecked) return')
    expect(src).toContain('observeVisibilityOnce(')
    expect(src).toContain('tradeseaPlatformOptionRef.current')
    expect(src).toContain('ref={p.id === null ? tradeseaPlatformOptionRef : undefined}')
    expect(src).toContain('}, [authChecked, tradeseaComingSoon])')
    expect(src).toContain("trackTradeseaLaunchImpression('dashboard_checkout'")
    expect(src).toContain("trackTradeseaComingSoonClick('dashboard_checkout'")
    expect(src).toContain("placement: 'platform_option'")
  })
})

describe('purchase is impossible', () => {
  const root = path.join(__dirname, '../..')
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

  test('the checkout payload has NO Tradesea provider value to send', () => {

    const modal = read('src/components/checkout-v4/PaymentModal.tsx')
    expect(modal).toMatch(/accountProvider:\s*'volumetrica'\s*\|\s*'wealthcharts'/)
    expect(modal).not.toMatch(/accountProvider[^\n]*tradesea/i)

    const cfg = read('src/components/checkout-v4/CheckoutV4.tsx')
    expect(cfg).toContain('const accountProvider = effectiveProviderIntent?.provider ?? null')
    expect(cfg).toContain('{providerAdmissionReady && accountProvider !== null && (')
  })

  test('the configurator preserves every direct TradeSea intent as blocked before modal admission', () => {
    const cfg = read('src/components/checkout-v4/CheckoutV4.tsx')
    expect(cfg).toContain('resolvePublicCheckoutProviderIntent(')
    expect(cfg).toContain('const searchParamsKey = searchParams.toString()')
    expect(cfg).toContain('new URLSearchParams(searchParamsKey)')
    expect(cfg).toContain('checkoutProviderQueryFingerprint(')
    expect(cfg).toContain('isCheckoutProviderQuerySynchronized(')
    expect(cfg).toContain('const providerQueryChanged =')
    expect(cfg).toContain('if (providerQueryChanged) {')
    expect(cfg).toContain('setCustomerProviderIntent(nextProviderIntent)')
    expect(cfg).toContain('setPayOpen(false)')
    expect(cfg).toContain('setPlatform(TRADESEA_PLATFORM.name)')
    expect(cfg).toContain('const [urlPreselectResolved, setUrlPreselectResolved] = useState(false)')
    expect(cfg).toContain('if (!providerAdmissionReady)')
    expect(cfg).toContain('const providerSelectionBlocked = accountProvider === null')
    expect(cfg).toContain('disabled={!providerAdmissionReady || proAnswer === null}')
    expect(cfg).toContain('{providerAdmissionReady && accountProvider !== null && (')
    expect(cfg).toContain('const blocked = comingSoon || giveawayLocked || isTradesea')
  })

  test('masks live-provider pricing and promos while provider admission is blocked', () => {
    const cfg = read('src/components/checkout-v4/CheckoutV4.tsx')
    expect(cfg).toContain('const providerPricingUnavailable =')
    expect(cfg).toContain('disabled={providerPricingUnavailable}')
    expect(cfg).toContain(
      'Tradesea pricing and promo eligibility are unavailable until launch. Join the waitlist for updates.',
    )
    expect(cfg).toContain(
      'Tradesea pricing unavailable — join the waitlist for launch updates',
    )
    expect(cfg).toContain('<div className="cfg4-total-now">Pricing unavailable</div>')
    expect(cfg).toContain('!providerPricingUnavailable')
  })

  test('the SERVER gate on /api/checkout/tradesea is untouched', () => {
    const route = read('src/app/api/checkout/tradesea/route.ts')
    expect(route).toContain('if (!canAcceptTradeseaCustomerPurchase())')
    expect(route).toContain("getTradeseaReleaseDecision('new_eval_purchase')")
    expect(route).toContain('TRADESEA_CUSTOMER_PURCHASE_DISABLED')
    expect(route).toContain('{ status: 503 }')
  })

  test('paid TradeSea resets have two checked-in pre-charge barriers', () => {
    const start = read(
      'src/app/api/accounts/[accountId]/reset/start/route.ts',
    )
    const quote = read(
      'src/app/api/accounts/[accountId]/reset/quote/route.ts',
    )

    expect(start).toContain(
      'function canAcceptTradeseaResetPurchase(): boolean',
    )
    expect(start).toContain(
      "accountProvider === 'tradesea'",
    )
    expect(
      start.match(/!canAcceptTradeseaResetPurchase\(\)/g),
    ).toHaveLength(2)
    expect(start.indexOf('!canAcceptTradeseaResetPurchase()'))
      .toBeLessThan(start.indexOf('await rateLimit('))
    expect(start.lastIndexOf('!canAcceptTradeseaResetPurchase()'))
      .toBeLessThan(start.indexOf('await chargeWithNonce('))
    expect(start).toContain(
      'TradeSea reset release invariant violated; vendor dispatch suppressed',
    )
    expect(quote).toContain("provider === 'tradesea'")
    expect(quote).toContain('tradesea_paid_reset_unavailable')
  })

  test('POSTing the Tradesea checkout route returns 503 with the flag off', async () => {
    const { POST } = await import('../../src/app/api/checkout/tradesea/route')
    const { NextRequest } = await import('next/server')
    const req = new NextRequest('https://example.com/api/checkout/tradesea', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sizeKey: '50k' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.code).toBe('tradesea_customer_purchase_disabled')
  })

  test('POST still returns 503 when the legacy environment flag is true', async () => {
    env.TRADESEA_CUSTOMER_PURCHASE_ENABLED = 'true'
    const { POST } = await import('../../src/app/api/checkout/tradesea/route')
    const { NextRequest } = await import('next/server')
    const req = new NextRequest('https://example.com/api/checkout/tradesea', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sizeKey: '50k' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(503)
    expect((await res.json()).code).toBe(
      'tradesea_customer_purchase_disabled',
    )
  })
})
