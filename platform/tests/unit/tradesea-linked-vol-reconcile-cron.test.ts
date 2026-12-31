import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  selectAccounts: vi.fn(),
  reconcile: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({
  verifyCronAuth: mocks.verifyCronAuth,
}))
vi.mock('@/lib/db', () => ({
  getLinkedAccountsForVolReconcile: mocks.selectAccounts,
}))
vi.mock('@/lib/vol-account-reconcile', () => ({
  reconcileLinkedAccount: mocks.reconcile,
}))

import { GET } from '@/app/api/cron/vol-account-reconcile/route'

const request = new Request(
  'http://localhost/api/cron/vol-account-reconcile',
) as any

function selected(id: string) {
  return {
    id,
    volumetricaAccountId: `vol-${id}`,
    accountType: 'evaluation',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.selectAccounts.mockResolvedValue([])
})

describe('linked Vol reconcile cron', () => {
  it('rejects unauthenticated requests before the strict selector', async () => {
    mocks.verifyCronAuth.mockReturnValue(false)

    const response = await GET(request)

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Unauthorized',
    })
    expect(mocks.selectAccounts).not.toHaveBeenCalled()
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  it('distinguishes a selector outage from an empty successful scan', async () => {
    mocks.selectAccounts.mockRejectedValue(
      new Error('account inventory unreadable'),
    )

    const response = await GET(request)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: 'account inventory unreadable',
    })
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  it('reports an actual empty scan as successful', async () => {
    const response = await GET(request)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      scanned: 0,
      corrected: 0,
      driftReported: 0,
      failedSynced: 0,
    })
  })

  it('continues after an unexpected row error and tallies new outcomes', async () => {
    const first = selected('first')
    const second = selected('second')
    const third = selected('third')
    mocks.selectAccounts.mockResolvedValue([first, second, third])
    mocks.reconcile
      .mockRejectedValueOnce(new Error('unexpected row failure'))
      .mockResolvedValueOnce({
        accountId: second.id,
        volumetricaAccountId: second.volumetricaAccountId,
        localType: 'evaluation',
        newType: 'funded',
        volType: 'funded',
        outcome: 'drift_reported',
        message: 'report only',
      })
      .mockResolvedValueOnce({
        accountId: third.id,
        volumetricaAccountId: third.volumetricaAccountId,
        localType: 'funded',
        outcome: 'failed_synced',
        inFlightPayoutCount: 1,
        billingStatus: 'expired',
        message: 'failed with payout',
      })

    const response = await GET(request)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.reconcile).toHaveBeenCalledTimes(3)
    expect(body).toMatchObject({
      ok: true,
      scanned: 3,
      corrected: 0,
      driftReported: 1,
      failedSynced: 1,
      tally: {
        corrected: 0,
        drift_reported: 1,
        failed_synced: 1,
        skipped_error: 1,
      },
      corrections: [],
      driftReports: [{
        accountId: second.id,
        from: 'evaluation',
        to: 'funded',
      }],
      failureSyncs: [{
        accountId: third.id,
        inFlightPayoutCount: 1,
        billingStatus: 'expired',
      }],
    })
  })

  it('exposes provider and identity quarantines separately', async () => {
    const provider = selected('provider')
    const identity = selected('identity')
    mocks.selectAccounts.mockResolvedValue([provider, identity])
    mocks.reconcile
      .mockResolvedValueOnce({
        accountId: provider.id,
        volumetricaAccountId: provider.volumetricaAccountId,
        localType: 'evaluation',
        outcome: 'skipped_provider',
      })
      .mockResolvedValueOnce({
        accountId: identity.id,
        volumetricaAccountId: identity.volumetricaAccountId,
        localType: 'evaluation',
        outcome: 'skipped_identity',
      })

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      tally: {
        skipped_provider: 1,
        skipped_identity: 1,
      },
    })
  })
})
