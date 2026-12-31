import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  listPayoutCertificatesByUserId: vi.fn(),
  useLiveCertificates: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  listPayoutCertificatesByUserId: mocks.listPayoutCertificatesByUserId,
}))
vi.mock('@/lib/issue-payout-cert', () => ({
  formatPayoutDisplayId: (id: string) => `RFP-${id}`,
}))
vi.mock('@/components/dashboard-v4/live/hooks', () => ({
  useLiveCertificates: mocks.useLiveCertificates,
}))

import { GET } from '@/app/api/payout-certificates/route'
import Certificates from '@/components/dashboard-v4/Certificates'
import { V4ModeProvider } from '@/components/dashboard-v4/live/V4Mode'

function authenticatedRequest(): any {
  return {
    cookies: { get: () => ({ value: 'signed-trader-token' }) },
  }
}

const lifetimeCertificate = {
  id: 'cert-lifetime',
  verificationToken: 'verify-lifetime',
  userId: 'user-carl',
  traderName: 'Carl Fox',
  lifetimeAmount: 20_000,
  isTest: false,
  issuedBy: null,
  issuedAt: '2026-07-30T00:00:00.000Z',
  revokedAt: null,
  payoutRequestId: null,
  localAmount: null,
  localCurrency: null,
}

describe('dashboard certificate trader identity', () => {
  beforeEach(() => {
    mocks.verifyToken.mockReset().mockReturnValue({ userId: 'user-carl' })
    mocks.listPayoutCertificatesByUserId.mockReset()
    mocks.useLiveCertificates.mockReset()
  })

  it('returns the stored lifetime-certificate name to the authenticated dashboard', async () => {
    mocks.listPayoutCertificatesByUserId.mockResolvedValue([
      {
        ...lifetimeCertificate,
        id: 'cert-payout',
        traderName: 'Newer Payout Name',
        payoutRequestId: 'payout-123',
      },
      lifetimeCertificate,
    ])

    const response = await GET(authenticatedRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      traderName: 'Carl Fox',
      certs: [
        { id: 'cert-payout', payoutId: 'RFP-payout-123' },
        { id: 'cert-lifetime', payoutId: null },
      ],
    })
  })

  it('uses the newest payout-certificate name when no lifetime artifact exists', async () => {
    mocks.listPayoutCertificatesByUserId.mockResolvedValue([
      {
        ...lifetimeCertificate,
        id: 'cert-newest',
        traderName: 'Carl Fox',
        payoutRequestId: 'payout-newest',
      },
      {
        ...lifetimeCertificate,
        id: 'cert-older',
        traderName: 'Old Profile Name',
        payoutRequestId: 'payout-older',
      },
    ])

    const response = await GET(authenticatedRequest())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ traderName: 'Carl Fox' })
  })

  it('renders the real trader name and never the demo identity in live mode', () => {
    mocks.useLiveCertificates.mockReturnValue({
      data: {
        traderName: 'Carl Fox',
        certs: [
          {
            id: lifetimeCertificate.id,
            verificationToken: lifetimeCertificate.verificationToken,
            amount: lifetimeCertificate.lifetimeAmount,
            payoutId: null,
            issuedAt: lifetimeCertificate.issuedAt,
          },
        ],
      },
      loading: false,
      error: null,
      reload: () => {},
    })

    const html = renderToStaticMarkup(
      React.createElement(
        V4ModeProvider,
        { mode: 'live' },
        React.createElement(Certificates, { accounts: [] }),
      ),
    )

    expect(html).toContain('Carl Fox')
    expect(html).not.toContain('Jordan Doe')
    expect(html).not.toContain('@jordandoe')
  })
})
