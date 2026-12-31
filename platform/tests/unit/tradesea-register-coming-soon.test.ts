import fs from 'fs'
import path from 'path'
import { describe, expect, test } from 'vitest'

import {
  hasTradeseaRegistrationIntent,
  resolvePublicCheckoutProviderIntent,
  TRADESEA_WAITLIST_HREF,
} from '../../src/lib/tradesea-public-intent'
import { canonicalCheckoutProvider } from '../../src/lib/checkout-provider-canonicalization'
import { resolveCheckoutAccountProvider } from '../../src/lib/tradesea-release-policy-core'

describe('TradeSea registration deep-link containment', () => {
  test.each([
    ['legacy size parameter', 'tradesea=50k'],
    ['accountProvider parameter', 'accountProvider=TradeSea'],
    ['legacy platformProvider parameter', 'platformProvider=tradesea'],
    ['provider parameter', 'provider=%20tradesea%20'],
    ['platform label', 'platform=Tradesea+Rithmic'],
    ['Rithmic product alias', 'accountProvider=rithmic'],
    ['punctuated TradeSea alias', 'provider=trade-sea'],
    ['spaced TradeSea alias', 'platform=trade+sea'],
    ['combined Rithmic alias', 'platformProvider=Rithmic_TradeSea'],
    ['powered-by-Rithmic alias', 'provider=Tradesea+Powered+by+Rithmic'],
    ['public Tradesea.ai brand', 'accountProvider=Tradesea.ai'],
    ['public Tradesea app URL', 'platform=https%3A%2F%2Fapp.tradesea.ai%2F'],
    ['Rithmic system label', 'platform=Rithmic+Paper+Trading'],
  ])('recognizes %s', (_label, query) => {
    expect(hasTradeseaRegistrationIntent(new URLSearchParams(query))).toBe(true)
  })

  test('does not intercept absent or live-provider registration intents', () => {
    expect(hasTradeseaRegistrationIntent(new URLSearchParams(''))).toBe(false)
    expect(
      hasTradeseaRegistrationIntent(new URLSearchParams('accountProvider=volumetrica')),
    ).toBe(false)
    expect(
      hasTradeseaRegistrationIntent(new URLSearchParams('provider=wealthcharts')),
    ).toBe(false)
  })

  test.each([
    'tradesea',
    'rithmic',
    'trade-sea',
    'trade sea',
    'Tradesea Powered by Rithmic',
    'Rithmic_TradeSea',
    'TradeSea/Rithmic',
    'Tradesea.ai',
    'https://app.tradesea.ai/',
    'Rithmic Paper Trading',
  ])('shares the server money-boundary classification for alias %s', (alias) => {
    expect(canonicalCheckoutProvider(alias)).toBe('tradesea')
    expect(resolveCheckoutAccountProvider({ accountProvider: alias })).toEqual({
      kind: 'explicit',
      provider: 'tradesea',
    })
    expect(
      hasTradeseaRegistrationIntent(
        new URLSearchParams({ accountProvider: alias }),
      ),
    ).toBe(true)
  })

  test('classifies unknown, unavailable, conflicting, and repeated public intents safely', () => {
    const enabled = { wealthchartsEnabled: true }
    const disabled = { wealthchartsEnabled: false }

    expect(
      resolvePublicCheckoutProviderIntent(
        new URLSearchParams('accountProvider=bogus'),
        enabled,
      ),
    ).toEqual({ kind: 'invalid_provider', provider: null })
    expect(
      resolvePublicCheckoutProviderIntent(
        new URLSearchParams('accountProvider=wealthcharts'),
        disabled,
      ),
    ).toEqual({ kind: 'provider_unavailable', provider: null })
    expect(
      resolvePublicCheckoutProviderIntent(
        new URLSearchParams(
          'accountProvider=volumetrica&platformProvider=wealthcharts',
        ),
        enabled,
      ),
    ).toEqual({ kind: 'invalid_provider', provider: null })
    expect(
      resolvePublicCheckoutProviderIntent(
        new URLSearchParams(
          'accountProvider=deepcharts&provider=volumetrica',
        ),
        enabled,
      ),
    ).toEqual({ kind: 'live', provider: 'volumetrica' })
    expect(
      resolvePublicCheckoutProviderIntent(
        new URLSearchParams(
          'accountProvider=volumetrica&platform=Rithmic',
        ),
        enabled,
      ),
    ).toEqual({ kind: 'tradesea_coming_soon', provider: null })
    expect(
      resolvePublicCheckoutProviderIntent(
        new URLSearchParams(
          'accountProvider=volumetrica&accountProvider=tradesea',
        ),
        enabled,
      ),
    ).toEqual({ kind: 'tradesea_coming_soon', provider: null })
    expect(
      resolvePublicCheckoutProviderIntent(
        new URLSearchParams(
          'provider=volumetrica&provider=wealthcharts',
        ),
        enabled,
      ),
    ).toEqual({ kind: 'invalid_provider', provider: null })
  })

  test('the registration page renders a waitlist intercept before its live checkout form', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../../src/app/register/page.tsx'),
      'utf8',
    )
    const interceptIndex = source.indexOf('if (tradeseaRegistrationIntent) {')
    const liveFormIndex = source.indexOf('<form onSubmit={handleSubmit}')

    expect(TRADESEA_WAITLIST_HREF).toBe('/accounts/tradesea#waitlist')
    expect(interceptIndex).toBeGreaterThan(-1)
    expect(liveFormIndex).toBeGreaterThan(interceptIndex)
    expect(source).toContain('No other trading provider was')
    expect(source).toContain('substituted and no checkout was started.')
    expect(source).toContain('Notify me when Tradesea opens')
  })

  test('registration preserves a selected live provider through every checkout handoff', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../../src/app/register/page.tsx'),
      'utf8',
    )

    expect(source).toContain('resolvePublicCheckoutProviderIntent(new URLSearchParams(searchParamsKey)')
    expect(source).toContain('checkoutProviderQueryFingerprint(')
    expect(source).toContain('isCheckoutProviderQuerySynchronized(')
    expect(source).toContain('const providerAdmissionReady =')
    expect(source).toContain('if (!providerAdmissionReady || accountProvider === null)')
    expect(source).toContain('setCardNumber(\'\')')
    expect(source).toContain('setCardExpiry(\'\')')
    expect(source).toContain('setCardCvv(\'\')')
    expect(source).toContain('payNow && providerAdmissionReady')
    expect(source).toContain('activeRegistrationSubmissionRef.current')
    expect(source).toContain('finishRegistrationSubmission')
    expect(source).toContain('const providerAdmissionIsCurrent = () =>')
    expect(source).toContain('if (!providerAdmissionIsCurrent()) return')
    expect(source).toContain('buildCustomerCheckoutHandoffUrl(')
    expect(source).toContain('accountProvider: selectedCheckoutProvider')
    expect(source).not.toContain('accountProviderQuery')
    expect(source).not.toContain('encodeURIComponent(chargeData.error')
    expect(source).toContain('That platform is not available for checkout')
    expect(source).toContain('No replacement platform was selected')
  })
})
