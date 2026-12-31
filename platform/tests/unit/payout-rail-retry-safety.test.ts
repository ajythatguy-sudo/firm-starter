import { describe, expect, it, vi } from 'vitest'

import { POST as retryMercury } from '@/app/api/admin/payouts/[payoutId]/mercury-retry/route'
import { POST as retryWise } from '@/app/api/admin/payouts/[payoutId]/wise-retry/route'

describe('payout rail retry retirement', () => {
  it.each([
    ['Mercury', retryMercury],
    ['Wise', retryWise],
  ])('returns a permanent 410 tombstone for every %s retry invocation', async (
    _rail,
    handler,
  ) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const response = await handler()

    expect(response.status).toBe(410)
    await expect(response.json()).resolves.toMatchObject({
      code: 'manual_payout_retry_retired',
      error: expect.stringContaining('permanently retired'),
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it.each([
    ['Mercury', retryMercury],
    ['Wise', retryWise],
  ])('does not reopen %s retry authority for an admin cookie or cron bearer', async (
    _rail,
    handler,
  ) => {
    for (const request of [
      {
        headers: new Headers({ cookie: 'token=signed-admin-token' }),
        cookies: { get: () => ({ value: 'signed-admin-token' }) },
      },
      {
        headers: new Headers({
          authorization: 'Bearer cron-secret',
          'x-payout-dispatch-command-id': '41',
          'x-payout-dispatch-attempt-id': '11111111-1111-4111-8111-111111111111',
        }),
        cookies: { get: () => undefined },
      },
    ]) {
      const response = await (handler as any)(request, {
        params: { payoutId: 'payout-1' },
      })
      expect(response.status).toBe(410)
      await expect(response.json()).resolves.toMatchObject({
        code: 'manual_payout_retry_retired',
      })
    }
  })
})
