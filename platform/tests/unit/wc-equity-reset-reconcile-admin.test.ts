import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  admin: vi.fn(),
  preview: vi.fn(),
  reconcile: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.auth }))
vi.mock('@/lib/admin-auth', () => ({ requireAdmin: mocks.admin }))
vi.mock('@/lib/wealthcharts-equity-reset-reconcile', async (importOriginal) => ({
  ...(await importOriginal() as Record<string, unknown>),
  previewWealthchartsEquityResetReconciliation: mocks.preview,
  reconcileWealthchartsEquityResetMarkers: mocks.reconcile,
}))

import {
  WC_EQUITY_RESET_ADMIN_COMMIT_ACK,
} from '@/lib/wealthcharts-equity-reset-reconcile'
import { POST } from '@/app/api/admin/wealthcharts/equity-reset-reconcile/route'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.auth.mockReturnValue(true)
  mocks.admin.mockResolvedValue({ user: { id: 'admin-1', email: 'Admin@Example.com' } })
  mocks.preview.mockResolvedValue({
    scannedSending: 1,
    proven: [{
      payoutId: 'payout-1',
      accountId: 'account-1',
      riskContractVersion: 2,
      riskGeneration: 1,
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
    localMarkerRepairs: [],
  })
  mocks.reconcile.mockResolvedValue({
    preview: {
      scannedSending: 1,
      proven: [{
        payoutId: 'payout-1',
        accountId: 'account-1',
        riskContractVersion: 2,
        riskGeneration: 1,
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
      localMarkerRepairs: [],
    },
    results: [{ payoutId: 'payout-1', outcome: 'submitted' }],
  })
})

describe('WC equity-reset reconcile admin commit boundary', () => {
  it('requires authentication before reads or writes', async () => {
    mocks.auth.mockReturnValue(false)

    const response = await POST(new NextRequest(
      'https://pilot.test/api/admin/wealthcharts/equity-reset-reconcile?commit=1'
      + `&payout=payout-1&ack=${WC_EQUITY_RESET_ADMIN_COMMIT_ACK}`,
      { method: 'POST' },
    ))

    expect(response.status).toBe(401)
    expect(mocks.preview).not.toHaveBeenCalled()
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  it('allows a broad dry-run without any commit acknowledgement', async () => {
    const response = await POST(new NextRequest(
      'https://pilot.test/api/admin/wealthcharts/equity-reset-reconcile',
      { method: 'POST' },
    ))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      ok: true,
      mode: 'dry_run',
    })
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain('trader@example.com')
    expect(serialized).not.toContain('WC-SECRET-1')
    expect(serialized).not.toContain('52122.5')
    expect(mocks.preview).toHaveBeenCalledWith({ payoutId: null })
    expect(mocks.reconcile).not.toHaveBeenCalled()
    expect(mocks.admin).not.toHaveBeenCalled()
  })

  it('refuses a cron bearer alone on the commit path', async () => {
    mocks.admin.mockResolvedValue({ response: new Response('{}', { status: 401 }) })
    const response = await POST(new NextRequest(
      'https://pilot.test/api/admin/wealthcharts/equity-reset-reconcile?commit=1'
      + `&payout=payout-1&ack=${WC_EQUITY_RESET_ADMIN_COMMIT_ACK}`,
      { method: 'POST', headers: { authorization: 'Bearer cron-secret' } },
    ))
    expect(response.status).toBe(401)
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  it.each([
    {
      name: 'broad commit-all',
      query: `commit=1&ack=${WC_EQUITY_RESET_ADMIN_COMMIT_ACK}`,
    },
    {
      name: 'missing acknowledgement',
      query: 'commit=1&payout=payout-1',
    },
    {
      name: 'wrong acknowledgement',
      query: 'commit=1&payout=payout-1&ack=reviewed',
    },
    {
      name: 'blank payout id',
      query: `commit=1&payout=%20%20&ack=${WC_EQUITY_RESET_ADMIN_COMMIT_ACK}`,
    },
  ])('rejects $name without evaluating or writing candidates', async ({ query }) => {
    const response = await POST(new NextRequest(
      `https://pilot.test/api/admin/wealthcharts/equity-reset-reconcile?${query}`,
      { method: 'POST' },
    ))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      requiredAck: WC_EQUITY_RESET_ADMIN_COMMIT_ACK,
    })
    expect(mocks.preview).not.toHaveBeenCalled()
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  it('commits only one exact payout after the evidence-review acknowledgement', async () => {
    const response = await POST(new NextRequest(
      'https://pilot.test/api/admin/wealthcharts/equity-reset-reconcile?commit=1'
      + `&payout=payout-1&ack=${WC_EQUITY_RESET_ADMIN_COMMIT_ACK}`,
      { method: 'POST' },
    ))

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      ok: true,
      mode: 'commit',
      results: [{ payoutId: 'payout-1', outcome: 'submitted' }],
    })
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain('trader@example.com')
    expect(serialized).not.toContain('WC-SECRET-1')
    expect(serialized).not.toContain('52122.5')
    expect(serialized).not.toContain('Admin@Example.com')
    expect(mocks.reconcile).toHaveBeenCalledTimes(1)
    expect(mocks.reconcile).toHaveBeenCalledWith({
      payoutId: 'payout-1',
      actor: { id: 'admin-1', email: 'Admin@Example.com' },
    })
  })

  it('an acknowledgement cannot turn an unresolved quarantine candidate into a marker commit', async () => {
    mocks.reconcile.mockResolvedValue({
      preview: {
        scannedSending: 1,
        proven: [],
        unproven: [{
          payoutId: 'payout-1',
          quarantineGapCount: 1,
          reason: '1 unresolved provider stream quarantine gap overlaps the transition',
        }],
        localMarkerRepairs: [],
      },
      results: [],
    })

    const response = await POST(new NextRequest(
      'https://pilot.test/api/admin/wealthcharts/equity-reset-reconcile?commit=1'
      + `&payout=payout-1&ack=${WC_EQUITY_RESET_ADMIN_COMMIT_ACK}`,
      { method: 'POST' },
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.results).toEqual([])
    expect(body.preview.unproven[0]).toMatchObject({ quarantineGapCount: 1 })
  })
})
