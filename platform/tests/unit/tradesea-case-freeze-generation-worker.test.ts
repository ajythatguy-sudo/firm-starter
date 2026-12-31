import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  ensureSchema: vi.fn(),
  listPending: vi.fn(),
  clearPending: vi.fn(),
  applyPauses: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({
  verifyCronAuth: mocks.verifyCronAuth,
}))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  listUsersWithPendingVendorPause: mocks.listPending,
  clearCaseFreezeVendorPending: mocks.clearPending,
}))
vi.mock('@/lib/case-freeze', () => ({
  applyVendorPausesForCase: mocks.applyPauses,
}))

import { GET } from '@/app/api/cron/apply-fraud-locks/route'

describe('generation-fenced deferred case-freeze worker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyCronAuth.mockReturnValue(true)
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.listPending.mockResolvedValue([{
      id: 'user-1',
      email: 'trader@example.test',
      caseFreezeReason: 'review',
      caseVendorGeneration: 17,
    }])
    mocks.applyPauses.mockResolvedValue({
      actions: [{ accountId: 'account-1' }],
      failures: [],
      notes: [],
      skipped: [],
    })
  })

  it('clears only the exact generation returned by the pending-work claim', async () => {
    mocks.clearPending.mockResolvedValue(true)

    const response = await GET(new Request('http://localhost/api/cron/apply-fraud-locks') as any)
    const body = await response.json()

    expect(mocks.clearPending).toHaveBeenCalledWith('user-1', 17)
    expect(body).toMatchObject({
      ok: true,
      processed: 1,
      cleared: 1,
      retained: 0,
      results: [{ userId: 'user-1', cleared: true }],
    })
  })

  it('keeps a newer relock marker when an old worker finishes late', async () => {
    mocks.clearPending.mockResolvedValue(false)

    const response = await GET(new Request('http://localhost/api/cron/apply-fraud-locks') as any)
    const body = await response.json()

    expect(mocks.clearPending).toHaveBeenCalledWith('user-1', 17)
    expect(body).toMatchObject({
      ok: true,
      processed: 1,
      cleared: 0,
      retained: 1,
      results: [{ userId: 'user-1', cleared: false }],
    })
  })

  it('retains the marker when any vendor pause reports a failure', async () => {
    mocks.applyPauses.mockResolvedValue({
      actions: [],
      failures: [{ accountId: 'account-1', vendorError: 'vendor unavailable' }],
      notes: [],
      skipped: [],
    })

    const response = await GET(new Request('http://localhost/api/cron/apply-fraud-locks') as any)
    const body = await response.json()

    expect(mocks.clearPending).not.toHaveBeenCalled()
    expect(body).toMatchObject({
      ok: true,
      processed: 1,
      cleared: 0,
      retained: 1,
      results: [{ userId: 'user-1', failures: 1, cleared: false }],
    })
  })

  it('retains the marker when the vendor pause loop throws', async () => {
    mocks.applyPauses.mockRejectedValue(new Error('unexpected transport error'))

    const response = await GET(new Request('http://localhost/api/cron/apply-fraud-locks') as any)
    const body = await response.json()

    expect(mocks.clearPending).not.toHaveBeenCalled()
    expect(body).toMatchObject({
      ok: true,
      processed: 1,
      cleared: 0,
      retained: 1,
      results: [{ userId: 'user-1', failures: -1, cleared: false }],
    })
  })

  it('rejects an unauthenticated cron request before touching the database', async () => {
    mocks.verifyCronAuth.mockReturnValue(false)

    const response = await GET(new Request('http://localhost/api/cron/apply-fraud-locks') as any)

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' })
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.listPending).not.toHaveBeenCalled()
    expect(mocks.applyPauses).not.toHaveBeenCalled()
  })
})
