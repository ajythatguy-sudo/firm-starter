import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseTradeseaLaunchEvent,
  TRADESEA_LAUNCH_EVENT_TYPES,
} from '../../src/lib/tradesea-launch-funnel'
import {
  resetTradeseaLaunchClientForTests,
  trackTradeseaComingSoonClick,
  trackTradeseaLaunchEvent,
  trackTradeseaLaunchImpression,
  TRADESEA_LAUNCH_EVENT_ENDPOINT,
} from '../../src/lib/tradesea-launch-funnel-client'
import {
  joinTradeseaWaitlist,
  TRADESEA_WAITLIST_ENDPOINT,
} from '../../src/lib/tradesea-waitlist-client'

const SESSION_ID = '12345678-1234-4234-9234-123456789012'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value)
    }),
  }
}

beforeEach(() => {
  resetTradeseaLaunchClientForTests()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('closed TradeSea launch-funnel contract', () => {
  it('defines exactly the three pre-launch funnel events', () => {
    expect(TRADESEA_LAUNCH_EVENT_TYPES).toEqual([
      'impression',
      'coming_soon_click',
      'waitlist_conversion',
    ])
  })

  it('accepts a valid event and retains only fixed, non-personal metadata', () => {
    expect(parseTradeseaLaunchEvent({
      eventType: 'waitlist_conversion',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
      email: 'must-not-survive@example.com',
      path: '/accounts/tradesea?email=must-not-survive@example.com',
      referrer: 'https://example.com/private',
      metadata: {
        placement: 'waitlist_form',
        accountSize: '50k',
        email: 'must-not-survive@example.com',
        arbitrary: { nested: 'value' },
      },
    })).toEqual({
      eventType: 'waitlist_conversion',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
      metadata: {
        placement: 'waitlist_form',
        accountSize: '50k',
      },
    })
  })

  it.each([
    [{ eventType: 'purchase', surface: 'tradesea_landing', sessionId: SESSION_ID }],
    [{ eventType: 'impression', surface: '/private/path', sessionId: SESSION_ID }],
    [{ eventType: 'impression', surface: 'tradesea_landing', sessionId: 'email@example.com' }],
    [{ eventType: 'impression', surface: 'tradesea_landing', sessionId: 'dHJhZGVyQGV4YW1wbGUuY29t' }],
    [{ eventType: 'impression', surface: 'tradesea_landing', sessionId: 'ts_traderexamplecom0000000000000000' }],
    [{ eventType: 'impression', surface: 'tradesea_landing', sessionId: 'ts_15551234567000000000000000000000' }],
    [null],
    [[]],
  ])('rejects invalid event envelopes: %j', (input) => {
    expect(parseTradeseaLaunchEvent(input)).toBeNull()
  })
})

describe('browser emitter', () => {
  it('posts a privacy-minimized event and never waits for analytics success', () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('telemetry offline'))
    const storage = memoryStorage()

    expect(() => trackTradeseaComingSoonClick(
      'accounts_catalog',
      { placement: 'info_link', accountSize: '25k' },
      {
        fetch: fetcher,
        storage,
        randomUUID: () => SESSION_ID,
      },
    )).not.toThrow()

    expect(fetcher).toHaveBeenCalledTimes(1)
    const [endpoint, init] = fetcher.mock.calls[0]
    expect(endpoint).toBe(TRADESEA_LAUNCH_EVENT_ENDPOINT)
    expect(init).toMatchObject({
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
    expect(JSON.parse(String(init.body))).toEqual({
      eventType: 'coming_soon_click',
      surface: 'accounts_catalog',
      sessionId: SESSION_ID,
      metadata: { placement: 'info_link', accountSize: '25k' },
    })
  })

  it('deduplicates impressions per surface and placement, not clicks', () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true })
    const storage = memoryStorage()
    const dependencies = {
      fetch: fetcher,
      storage,
      randomUUID: () => SESSION_ID,
    }

    trackTradeseaLaunchImpression(
      'home_pricing',
      { placement: 'pricing_card' },
      dependencies,
    )
    trackTradeseaLaunchImpression(
      'home_pricing',
      { placement: 'pricing_card' },
      dependencies,
    )
    trackTradeseaComingSoonClick(
      'home_pricing',
      { placement: 'pricing_card' },
      dependencies,
    )
    trackTradeseaComingSoonClick(
      'home_pricing',
      { placement: 'pricing_card' },
      dependencies,
    )

    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init.body)).eventType)).toEqual([
      'impression',
      'coming_soon_click',
      'coming_soon_click',
    ])
  })

  it('deduplicates while in flight even when storage throws, then retries a failed response', async () => {
    let resolveFirst!: (response: { ok: boolean }) => void
    const firstResponse = new Promise<{ ok: boolean }>((resolve) => {
      resolveFirst = resolve
    })
    const fetcher = vi.fn()
      .mockImplementationOnce(() => firstResponse)
      .mockResolvedValueOnce({ ok: true })
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error('storage blocked')
      }),
      setItem: vi.fn(() => {
        throw new Error('storage blocked')
      }),
    }
    const dependencies = {
      fetch: fetcher,
      storage: throwingStorage,
      randomUUID: () => SESSION_ID,
    }

    trackTradeseaLaunchImpression(
      'home_platforms',
      { placement: 'platform_card' },
      dependencies,
    )
    trackTradeseaLaunchImpression(
      'home_platforms',
      { placement: 'platform_card' },
      dependencies,
    )
    expect(fetcher).toHaveBeenCalledTimes(1)

    resolveFirst({ ok: false })
    await firstResponse
    await new Promise((resolve) => setTimeout(resolve, 0))

    trackTradeseaLaunchImpression(
      'home_platforms',
      { placement: 'platform_card' },
      dependencies,
    )
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('drops invalid typed-at-runtime inputs before fetch', () => {
    const fetcher = vi.fn()
    trackTradeseaLaunchEvent(
      {
        eventType: 'purchase' as any,
        surface: 'tradesea_landing',
      },
      {
        fetch: fetcher,
        storage: memoryStorage(),
        randomUUID: () => SESSION_ID,
      },
    )
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not fetch or write the impression marker when analytics consent is denied', () => {
    const fetcher = vi.fn()
    const storage = memoryStorage()
    const consentWindow = {
      __pilotConsent: { analytics: 'denied' },
    }
    vi.stubGlobal('window', consentWindow)

    trackTradeseaLaunchImpression(
      'tradesea_landing',
      { placement: 'hero_cta' },
      {
        fetch: fetcher,
        storage,
        randomUUID: () => SESSION_ID,
      },
    )

    expect(fetcher).not.toHaveBeenCalled()
    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()

    consentWindow.__pilotConsent.analytics = 'granted'
    trackTradeseaLaunchImpression(
      'tradesea_landing',
      { placement: 'hero_cta' },
      {
        fetch: fetcher,
        storage,
        randomUUID: () => SESSION_ID,
      },
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('shared waitlist submission', () => {
  it('posts the email only to notify-me, then emits a conversion without it', async () => {
    const waitlistFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    })
    const analyticsFetch = vi.fn().mockResolvedValue({ ok: true })

    const result = await joinTradeseaWaitlist(
      {
        email: '  Trader@Example.com ',
        surface: 'tradesea_landing',
        metadata: { placement: 'waitlist_form', accountSize: '50k' },
      },
      {
        waitlistFetch,
        fetch: analyticsFetch,
        storage: memoryStorage(),
        randomUUID: () => SESSION_ID,
      },
    )

    expect(result).toEqual({ ok: true })
    expect(waitlistFetch).toHaveBeenCalledWith(
      TRADESEA_WAITLIST_ENDPOINT,
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          email: 'Trader@Example.com',
          category: 'tradesea',
        }),
      }),
    )

    const analyticsBody = JSON.parse(String(analyticsFetch.mock.calls[0][1].body))
    expect(analyticsBody).toEqual({
      eventType: 'waitlist_conversion',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
      metadata: { placement: 'waitlist_form', accountSize: '50k' },
    })
    expect(JSON.stringify(analyticsBody).toLowerCase()).not.toContain('trader@example.com')
  })

  it('keeps a successful waitlist result successful when analytics throws', async () => {
    const result = await joinTradeseaWaitlist(
      {
        email: 'trader@example.com',
        surface: 'accounts_catalog',
        metadata: { placement: 'waitlist_form' },
      },
      {
        waitlistFetch: vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ ok: true }),
        }),
        trackEvent: vi.fn(() => {
          throw new Error('analytics unavailable')
        }),
      },
    )

    expect(result).toEqual({ ok: true })
  })

  it('does not claim a conversion when notify-me rejects the signup', async () => {
    const trackEvent = vi.fn()
    const result = await joinTradeseaWaitlist(
      {
        email: 'not-an-email',
        surface: 'tradesea_landing',
        metadata: { placement: 'waitlist_form' },
      },
      {
        waitlistFetch: vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'Valid email required' }),
        }),
        trackEvent,
      },
    )

    expect(result).toEqual({ ok: false, error: 'Valid email required' })
    expect(trackEvent).not.toHaveBeenCalled()
  })
})
