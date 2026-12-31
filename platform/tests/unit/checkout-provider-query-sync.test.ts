import { describe, expect, it } from 'vitest'
import {
  checkoutProviderQueryFingerprint,
  checkoutProviderQueryRequiresReset,
  isCheckoutProviderQuerySynchronized,
  isCheckoutProviderSubmissionCurrent,
} from '../../src/lib/checkout-provider-query-sync'

const fingerprint = (query: string) =>
  checkoutProviderQueryFingerprint(new URLSearchParams(query))

describe('checkout provider query synchronization', () => {
  it('requires resynchronization for live -> live and live -> blocked transitions', () => {
    const volumetrica = fingerprint('accountProvider=volumetrica')
    const wealthcharts = fingerprint('accountProvider=wealthcharts')
    const tradesea = fingerprint('accountProvider=tradesea')

    expect(isCheckoutProviderQuerySynchronized(volumetrica, volumetrica)).toBe(true)
    expect(isCheckoutProviderQuerySynchronized(volumetrica, wealthcharts)).toBe(false)
    expect(isCheckoutProviderQuerySynchronized(volumetrica, tradesea)).toBe(false)
    expect(checkoutProviderQueryRequiresReset(volumetrica, volumetrica)).toBe(false)
    expect(checkoutProviderQueryRequiresReset(volumetrica, wealthcharts)).toBe(true)
    expect(checkoutProviderQueryRequiresReset(volumetrica, tradesea)).toBe(true)
  })

  it('requires resynchronization for any provider-key change even at canonical parity', () => {
    expect(fingerprint('accountProvider=volumetrica')).not.toBe(
      fingerprint('platformProvider=deepcharts'),
    )
    expect(fingerprint('provider=deepcharts')).not.toBe(
      fingerprint('provider=volumetrica'),
    )
    expect(fingerprint('provider=volumetrica')).not.toBe(
      fingerprint('provider=volumetrica&provider=volumetrica'),
    )
  })

  it('ignores query changes that cannot alter provider admission', () => {
    expect(fingerprint('size=25k&ref=ONE')).toBe(
      fingerprint('size=150k&ref=TWO'),
    )
  })

  it('preserves blank values and the legacy tradesea key', () => {
    expect(fingerprint('')).not.toBe(fingerprint('provider='))
    expect(fingerprint('tradesea=50k')).not.toBe(fingerprint(''))
  })

  it('invalidates an in-flight submission after live -> live or live -> blocked navigation', () => {
    const submission = {}
    const volumetrica = fingerprint('accountProvider=volumetrica')
    const wealthcharts = fingerprint('accountProvider=wealthcharts')
    const tradesea = fingerprint('accountProvider=tradesea')

    expect(
      isCheckoutProviderSubmissionCurrent(
        submission,
        submission,
        volumetrica,
        volumetrica,
      ),
    ).toBe(true)
    expect(
      isCheckoutProviderSubmissionCurrent(
        submission,
        submission,
        wealthcharts,
        volumetrica,
      ),
    ).toBe(false)
    expect(
      isCheckoutProviderSubmissionCurrent(
        submission,
        submission,
        tradesea,
        volumetrica,
      ),
    ).toBe(false)
    expect(
      isCheckoutProviderSubmissionCurrent(
        {},
        submission,
        volumetrica,
        volumetrica,
      ),
    ).toBe(false)
  })
})
