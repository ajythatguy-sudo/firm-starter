import { describe, expect, it, vi } from 'vitest'
import {
  CHECKOUT_WAITLIST_ENDPOINT,
  CHECKOUT_WAITLIST_RETRY_ERROR,
  joinCheckoutAvailabilityWaitlist,
} from '../../src/lib/checkout-waitlist-client'

describe('checkout availability waitlist client', () => {
  it('claims success only after HTTP success with an explicit ok body', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    })

    await expect(
      joinCheckoutAvailabilityWaitlist(' trader@example.com ', fetcher),
    ).resolves.toEqual({ ok: true })
    expect(fetcher).toHaveBeenCalledWith(
      CHECKOUT_WAITLIST_ENDPOINT,
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          email: 'trader@example.com',
          category: 'checkout',
        }),
      }),
    )
  })

  it.each([
    {
      name: 'HTTP 503',
      response: { ok: false, json: async () => ({ ok: false }) },
    },
    {
      name: 'HTTP 200 with a rejected body',
      response: { ok: true, json: async () => ({ ok: false }) },
    },
    {
      name: 'HTTP 200 with malformed JSON',
      response: { ok: true, json: async () => { throw new Error('bad json') } },
    },
  ])('keeps $name visibly retryable', async ({ response }) => {
    await expect(
      joinCheckoutAvailabilityWaitlist(
        'trader@example.com',
        vi.fn().mockResolvedValue(response),
      ),
    ).resolves.toEqual({ ok: false, error: CHECKOUT_WAITLIST_RETRY_ERROR })
  })

  it('keeps a network failure visibly retryable', async () => {
    await expect(
      joinCheckoutAvailabilityWaitlist(
        'trader@example.com',
        vi.fn().mockRejectedValue(new Error('offline')),
      ),
    ).resolves.toEqual({ ok: false, error: CHECKOUT_WAITLIST_RETRY_ERROR })
  })
})
