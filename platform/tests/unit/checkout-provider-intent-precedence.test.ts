import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import { resolveCheckoutProviderSelection } from '../../src/lib/checkout-provider-intent-state'
import { resolvePublicCheckoutProviderIntent } from '../../src/lib/tradesea-public-intent'

describe('checkout provider-intent precedence', () => {
  it('preserves dashboard TradeSea null state across an automatic WC giveaway', () => {
    expect(
      resolveCheckoutProviderSelection(null, 'wealthcharts', 'automatic'),
    ).toBeNull()
  })

  it.each([
    'Tradesea',
    ' TrAdEsEa ',
    'TradeSea powered by Rithmic',
    'Rithmic',
  ])('preserves the blocked %s platform across an automatic WC giveaway', (current) => {
    expect(
      resolveCheckoutProviderSelection(current, 'WealthCharts', 'automatic'),
    ).toBe(current)
  })

  it('allows an explicit live-provider choice to leave the blocked state', () => {
    expect(
      resolveCheckoutProviderSelection(null, 'wealthcharts', 'explicit'),
    ).toBe('wealthcharts')
    expect(
      resolveCheckoutProviderSelection('Tradesea', 'WealthCharts', 'explicit'),
    ).toBe('WealthCharts')
  })

  it('still applies an automatic giveaway target after a live provider is selected', () => {
    expect(
      resolveCheckoutProviderSelection('DeepCharts Web', 'WealthCharts', 'automatic'),
    ).toBe('WealthCharts')
    expect(
      resolveCheckoutProviderSelection('volumetrica', 'wealthcharts', 'automatic'),
    ).toBe('wealthcharts')
  })

  it('models blocked intent -> ignored auto-lock -> explicit WC selection', () => {
    let dashboardProvider: 'volumetrica' | 'wealthcharts' | null = null

    dashboardProvider = resolveCheckoutProviderSelection(
      dashboardProvider,
      'wealthcharts',
      'automatic',
    )
    expect(dashboardProvider).toBeNull()

    dashboardProvider = resolveCheckoutProviderSelection(
      dashboardProvider,
      'wealthcharts',
      'explicit',
    )
    expect(dashboardProvider).toBe('wealthcharts')
  })

  it('models the adversarial direct-URL + giveaway sequence on both checkout state shapes', () => {
    const searchParams = new URLSearchParams(
      '?accountProvider=tradesea&ref=WEALTHCHARTS_GIVEAWAY',
    )
    const intent = resolvePublicCheckoutProviderIntent(searchParams, {
      wealthchartsEnabled: true,
    })
    expect(intent).toEqual({
      kind: 'tradesea_coming_soon',
      provider: null,
    })

    expect(
      resolveCheckoutProviderSelection(
        intent.provider,
        'wealthcharts',
        'automatic',
      ),
    ).toBeNull()

    const configuratorInitial = intent.kind === 'tradesea_coming_soon'
      ? 'Tradesea'
      : 'DeepCharts Web'
    expect(
      resolveCheckoutProviderSelection(
        configuratorInitial,
        'WealthCharts',
        'automatic',
      ),
    ).toBe('Tradesea')
  })

  it.each([
    [
      '?provider=made-up',
      true,
      { kind: 'invalid_provider', provider: null },
    ],
    [
      '?platformProvider=wealthcharts',
      false,
      { kind: 'provider_unavailable', provider: null },
    ],
    [
      '?accountProvider=volumetrica&platformProvider=wealthcharts',
      true,
      { kind: 'invalid_provider', provider: null },
    ],
    [
      '?accountProvider=%20&platformProvider=',
      true,
      { kind: 'absent', provider: 'volumetrica' },
    ],
    [
      '?accountProvider=volumetrica&platformProvider=rithmic',
      true,
      { kind: 'tradesea_coming_soon', provider: null },
    ],
  ])(
    'classifies public provider query %s without a live-provider fallback',
    (query, wealthchartsEnabled, expected) => {
      expect(
        resolvePublicCheckoutProviderIntent(new URLSearchParams(query), {
          wealthchartsEnabled,
        }),
      ).toEqual(expected)
    },
  )

  it('blocks a same-route live -> TradeSea query transition before giveaway auto-lock', () => {
    const liveIntent = resolvePublicCheckoutProviderIntent(
      new URLSearchParams('?platformProvider=volumetrica'),
      { wealthchartsEnabled: true },
    )
    const blockedIntent = resolvePublicCheckoutProviderIntent(
      new URLSearchParams('?platformProvider=tradesea'),
      { wealthchartsEnabled: true },
    )

    expect(liveIntent).toEqual({ kind: 'live', provider: 'volumetrica' })
    expect(blockedIntent).toEqual({
      kind: 'tradesea_coming_soon',
      provider: null,
    })
    expect(
      resolveCheckoutProviderSelection(
        blockedIntent.provider,
        'wealthcharts',
        'automatic',
      ),
    ).toBeNull()
  })

  it('wires automatic and explicit transitions into both checkout implementations', () => {
    const root = path.join(__dirname, '../..')
    const configurator = fs.readFileSync(
      path.join(root, 'src/components/checkout-v4/CheckoutV4.tsx'),
      'utf8',
    )
    const dashboard = fs.readFileSync(
      path.join(root, 'src/app/dashboard/checkout/page.tsx'),
      'utf8',
    )

    for (const source of [configurator, dashboard]) {
      expect(source).toContain('resolvePublicCheckoutProviderIntent(')
      expect(source).toContain('resolveCheckoutProviderSelection(')
      expect(source).toContain('checkoutProviderQueryFingerprint(')
      expect(source).toContain('isCheckoutProviderQuerySynchronized(')
      expect(source).toContain('providerQuerySynchronized')
      expect(source).toContain('providerAdmissionReady')
      expect(source).toContain("'automatic'")
      expect(source).toContain("'explicit'")
    }
    expect(configurator).toContain('const providerQueryChanged =')
    expect(configurator).toContain('if (providerQueryChanged) {')
    expect(configurator).toContain('setPayOpen(false)')
    expect(configurator).toContain('{providerAdmissionReady && accountProvider !== null && (')
    expect(dashboard).toContain('setCheckoutReady(false)')
    expect(dashboard).toContain("setCardNumber('')")
    expect(dashboard).toContain("setCardExpiry('')")
    expect(dashboard).toContain("setCardCvv('')")
    expect(configurator).not.toContain('(wcGiveaway && isWealthCharts)')
  })
})
