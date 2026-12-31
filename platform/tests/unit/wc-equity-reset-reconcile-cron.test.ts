import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  preview: vi.fn(),
  reconcile: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.auth }))
vi.mock('@/lib/wealthcharts-equity-reset-reconcile', async (importOriginal) => ({
  ...(await importOriginal() as Record<string, unknown>),
  previewWealthchartsEquityResetReconciliation: mocks.preview,
  reconcileWealthchartsEquityResetMarkers: mocks.reconcile,
}))

import { GET } from '@/app/api/cron/wc-equity-reset-reconcile/route'

const candidatePreview = {
  scannedSending: 1,
  proven: [{
    payoutId: 'payout-sending-1',
    accountId: 'account-1',
    riskContractVersion: 2,
    riskGeneration: 3,
    attemptAt: '2026-08-13T12:00:00.000Z',
    gapSeconds: 1,
    quarantineGapCount: 0,
    ingestPrefixVerified: true,
    email: 'trader@example.com',
    externalAccountId: 'WC-SECRET-1',
    beforeBalance: 52122.5,
    afterBalance: 50000,
  }],
  unproven: [],
  localMarkerRepairs: [{
    payoutId: 'payout-trailing-1',
    accountId: 'account-2',
    from: 'pending',
    to: 'skipped_trailing',
    reason: 'canonical trailing policy',
    email: 'other@example.com',
  }],
}

const publicPreview = {
  scannedSending: 1,
  proven: [{
    payoutId: 'payout-sending-1',
    accountId: 'account-1',
    riskContractVersion: 2,
    riskGeneration: 3,
    attemptAt: '2026-08-13T12:00:00.000Z',
    gapSeconds: 1,
    quarantineGapCount: 0,
    ingestPrefixVerified: true,
  }],
  unproven: [],
  localMarkerRepairs: [{
    payoutId: 'payout-trailing-1',
    accountId: 'account-2',
    from: 'pending',
    to: 'skipped_trailing',
    reason: 'canonical trailing policy',
  }],
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockReturnValue(true)
  mocks.preview.mockResolvedValue(candidatePreview)
})

afterEach(() => vi.restoreAllMocks())

describe('WC equity-reset reconcile cron', () => {
  it('requires cron authentication', async () => {
    mocks.auth.mockReturnValue(false)

    const response = await GET(new NextRequest(
      'https://pilot.test/api/cron/wc-equity-reset-reconcile',
    ))

    expect(response.status).toBe(401)
    expect(mocks.preview).not.toHaveBeenCalled()
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  it('reports write candidates but can never commit them', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const response = await GET(new NextRequest(
      'https://pilot.test/api/cron/wc-equity-reset-reconcile',
    ))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({
      ok: true,
      mode: 'report_only',
      writeEnabled: false,
      preview: publicPreview,
      results: [],
    })
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain('trader@example.com')
    expect(serialized).not.toContain('WC-SECRET-1')
    expect(serialized).not.toContain('52122.5')
    expect(mocks.preview).toHaveBeenCalledWith({ limit: 200 })
    expect(mocks.reconcile).not.toHaveBeenCalled()
    expect(errorLog).toHaveBeenCalledWith(
      '[wc-equity-reset-reconcile] report-only candidates require explicit admin review:',
      {
        equityCandidates: ['payout-sending-1'],
        localMarkerCandidates: ['payout-trailing-1'],
      },
    )
    errorLog.mockRestore()
  })

  it('fails visibly when the report query is unavailable without attempting a write', async () => {
    mocks.preview.mockRejectedValue(new Error('read failed'))
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const response = await GET(new NextRequest(
      'https://pilot.test/api/cron/wc-equity-reset-reconcile',
    ))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ ok: false, error: 'read failed' })
    expect(mocks.reconcile).not.toHaveBeenCalled()
    errorLog.mockRestore()
  })
})
