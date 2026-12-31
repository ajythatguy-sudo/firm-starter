import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  runWorker: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({
  verifyCronAuth: mocks.verifyCronAuth,
}))
vi.mock('@/lib/tradesea-case-control-worker', () => ({
  runTradeseaCaseControlWorker: mocks.runWorker,
}))

import { GET } from '@/app/api/cron/tradesea-case-controls/route'

describe('TradeSea case-control cron', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyCronAuth.mockReturnValue(true)
    mocks.runWorker.mockResolvedValue({
      ready: false,
      quarantinedBatchReservations: 0,
      preDispatch: { claimed: 0 },
      postAck: { candidates: 0 },
      errors: [{
        phase: 'configuration',
        operationId: null,
        message: 'control probe is not configured',
      }],
    })
  })

  it('rejects unauthenticated calls before the worker runs', async () => {
    mocks.verifyCronAuth.mockReturnValue(false)

    const response = await GET(
      new Request(
        'http://localhost/api/cron/tradesea-case-controls',
      ) as any,
    )

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Unauthorized',
    })
    expect(mocks.runWorker).not.toHaveBeenCalled()
  })

  it('returns HTTP 200 while an intentionally inert probe is unready', async () => {
    const response = await GET(
      new Request(
        'http://localhost/api/cron/tradesea-case-controls',
      ) as any,
    )
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      ok: false,
      ready: false,
      errors: [{
        phase: 'configuration',
      }],
    })
  })

  it('does not turn an unexpected vendor failure into a cron 500', async () => {
    mocks.runWorker.mockRejectedValue(new Error('vendor unavailable'))

    const response = await GET(
      new Request(
        'http://localhost/api/cron/tradesea-case-controls',
      ) as any,
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      ready: false,
      error: 'vendor unavailable',
    })
  })
})
