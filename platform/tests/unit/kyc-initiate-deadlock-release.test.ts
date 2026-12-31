import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
  getPayoutRequestsByUserId: vi.fn(),
  claimUserKycInitiation: vi.fn(),
  completeUserKycInitiation: vi.fn(),
  releaseUserKycInitiation: vi.fn(),
  assignUserIdenfyClientIdForInitiation: vi.fn(),
  bindUserIdenfyClientIdForCurrentSession: vi.fn(),
  getLatestIdenfyScanRefForUser: vi.fn(),
  releaseIdenfyKycSessionOnRetirement: vi.fn(),
  createKycLog: vi.fn(),
  rateLimit: vi.fn(),
  getUserPayoutEligibility: vi.fn(),
  startKycSession: vi.fn(),
  isIdenfyVerified: vi.fn(),
  isIdenfyConfigured: vi.fn(),
  fetchIdenfySessionStatus: vi.fn(),
  recoverIdenfyClientIdForUser: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserById: mocks.getUserById,
  getPayoutRequestsByUserId: mocks.getPayoutRequestsByUserId,
  claimUserKycInitiation: mocks.claimUserKycInitiation,
  completeUserKycInitiation: mocks.completeUserKycInitiation,
  releaseUserKycInitiation: mocks.releaseUserKycInitiation,
  assignUserIdenfyClientIdForInitiation: mocks.assignUserIdenfyClientIdForInitiation,
  bindUserIdenfyClientIdForCurrentSession: mocks.bindUserIdenfyClientIdForCurrentSession,
  getLatestIdenfyScanRefForUser: mocks.getLatestIdenfyScanRefForUser,
  releaseIdenfyKycSessionOnRetirement: mocks.releaseIdenfyKycSessionOnRetirement,
  createKycLog: mocks.createKycLog,
  withKycSessionSideEffectLease: async (_userId: string, work: () => Promise<unknown>) => work(),
}))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }))
vi.mock('@/lib/payout-eligibility', () => ({
  getUserPayoutEligibility: mocks.getUserPayoutEligibility,
}))
vi.mock('@/lib/kyc', async (importOriginal) => ({
  startKycSession: mocks.startKycSession,
  isIdenfyVerified: mocks.isIdenfyVerified,
  isIdenfyConfigured: mocks.isIdenfyConfigured,
  fetchIdenfySessionStatus: mocks.fetchIdenfySessionStatus,
  recoverIdenfyClientIdForUser: mocks.recoverIdenfyClientIdForUser,
  stableIdenfyClientIdForUser: (userId: string) => userId,
  isIdenfyClientIdForUser: (clientId: string, userId: string) =>
    clientId === userId || clientId.startsWith(`${userId}_`),
  KYC_MANUAL_EMAIL_INSTRUCTIONS: 'manual instructions',

  canonicalCallbackOrigin: (await importOriginal()).canonicalCallbackOrigin,
}))

import { POST as initiateKyc } from '@/app/api/kyc/initiate/route'

const USER = {
  id: 'trader-1',
  email: 'trader@example.test',
  name: 'Test',
  surname: 'Trader',
  country: 'US',
  emailVerified: true,
  professionalTraderHistory: 'never',
  kycStatus: null as string | null,
  kycProvider: null as string | null,
  kycProviderId: null as string | null,
  kycReverificationRequestedAt: null as string | null,
}

const ELIGIBLE = {
  eligible: true,
  reason: null,
  minTradingDays: 8,
  minWinningDays: 6,
  bestTradingDays: 9,
  bestWinningDays: 7,
}

function request() {
  return new NextRequest('https://pilot.test/api/kyc/initiate', {
    method: 'POST',
    headers: {
      cookie: 'token=valid-user-token',
      'content-type': 'application/json',
    },
    body: '{}',
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyToken.mockReturnValue({ userId: USER.id })
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.getUserById.mockResolvedValue({ ...USER })
  mocks.getPayoutRequestsByUserId.mockResolvedValue([])
  mocks.claimUserKycInitiation.mockResolvedValue(true)
  mocks.completeUserKycInitiation.mockResolvedValue(true)
  mocks.releaseUserKycInitiation.mockResolvedValue(undefined)
  mocks.assignUserIdenfyClientIdForInitiation.mockImplementation(
    async ({ candidateClientId }: { candidateClientId: string }) => candidateClientId,
  )
  mocks.bindUserIdenfyClientIdForCurrentSession.mockResolvedValue(true)
  mocks.getLatestIdenfyScanRefForUser.mockResolvedValue(null)
  mocks.releaseIdenfyKycSessionOnRetirement.mockResolvedValue(true)
  mocks.createKycLog.mockResolvedValue(undefined)
  mocks.fetchIdenfySessionStatus.mockResolvedValue(null)
  mocks.recoverIdenfyClientIdForUser.mockResolvedValue(null)
  mocks.rateLimit.mockResolvedValue(null)
  mocks.getUserPayoutEligibility.mockResolvedValue({ ...ELIGIBLE })
  mocks.isIdenfyVerified.mockReturnValue(false)
  mocks.isIdenfyConfigured.mockReturnValue(true)
  mocks.startKycSession.mockResolvedValue({
    mode: 'idenfy',
    redirectUrl: 'https://verify.example.test/session',
    scanRef: 'scan-fresh-1',
  })
})

describe('the attempt-active gate only refuses live iDenfy attempts', () => {
  it('lets a vendor-down fallback row (pending + provider manual) restart into a real session', async () => {
    mocks.getUserById.mockResolvedValue({
      ...USER,
      kycStatus: 'pending',
      kycProvider: 'manual',
      kycProviderId: 'manual_trader-1_abcdef123456',
    })

    const response = await initiateKyc(request())
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload).toMatchObject({ mode: 'idenfy', redirectUrl: 'https://verify.example.test/session' })

    expect(mocks.claimUserKycInitiation).toHaveBeenCalledWith(
      USER.id,
      expect.any(String),
      {
        status: 'pending',
        provider: 'manual',
        providerId: 'manual_trader-1_abcdef123456',
        reverificationRequestedAt: null,
      },
    )
    expect(mocks.completeUserKycInitiation).toHaveBeenCalledTimes(1)
  })

  it('lets a legacy NULL-provider pending row restart', async () => {
    mocks.getUserById.mockResolvedValue({
      ...USER,
      kycStatus: 'pending',
      kycProvider: null,
      kycProviderId: null,
    })

    const response = await initiateKyc(request())

    expect(response.status).toBe(200)
    expect(mocks.claimUserKycInitiation).toHaveBeenCalledTimes(1)
  })

  it('still refuses while an iDenfy session is pending', async () => {
    mocks.getUserById.mockResolvedValue({
      ...USER,
      kycStatus: 'pending',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-live-1',
    })

    const response = await initiateKyc(request())
    const payload = await response.json()

    expect(response.status).toBe(409)
    expect(payload.gate).toBe('kyc_attempt_active')
    expect(mocks.claimUserKycInitiation).not.toHaveBeenCalled()
    expect(mocks.startKycSession).not.toHaveBeenCalled()
  })

  it('still refuses while an iDenfy review is in progress', async () => {
    mocks.getUserById.mockResolvedValue({
      ...USER,
      kycStatus: 'in_review',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-live-2',
    })

    const response = await initiateKyc(request())
    const payload = await response.json()

    expect(response.status).toBe(409)
    expect(payload.gate).toBe('kyc_attempt_active')
    expect(mocks.claimUserKycInitiation).not.toHaveBeenCalled()
  })
})

describe('a manual startKycSession result never publishes pending', () => {
  it('releases the claim and leaves kyc_status untouched on vendor_unavailable', async () => {
    mocks.startKycSession.mockResolvedValue({ mode: 'manual', reason: 'vendor_unavailable' })

    const response = await initiateKyc(request())
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.mode).toBe('manual')
    expect(payload.status).toBe('action_required')
    expect(payload.message).toContain('temporarily unavailable')
    expect(payload.message).not.toContain('submitted')
    expect(payload.instructions).toBe('manual instructions')

    expect(mocks.completeUserKycInitiation).not.toHaveBeenCalled()

    const claimToken = mocks.claimUserKycInitiation.mock.calls[0][1]
    expect(mocks.releaseUserKycInitiation).toHaveBeenCalledWith(USER.id, claimToken)
  })

  it('does the same when iDenfy is simply not configured', async () => {
    mocks.startKycSession.mockResolvedValue({ mode: 'manual' })

    const response = await initiateKyc(request())
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.mode).toBe('manual')
    expect(payload.status).toBe('action_required')
    expect(mocks.completeUserKycInitiation).not.toHaveBeenCalled()
    expect(mocks.releaseUserKycInitiation).toHaveBeenCalledTimes(1)
  })

  it('still publishes the session for a real iDenfy result', async () => {
    const response = await initiateKyc(request())

    expect(response.status).toBe(200)
    expect(mocks.completeUserKycInitiation).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER.id,
        provider: 'idenfy',
        providerId: 'scan-fresh-1',
      }),
    )
    expect(mocks.releaseUserKycInitiation).not.toHaveBeenCalled()
  })
})

describe('stable iDenfy customer identity migration', () => {
  it('recovers the legacy clientId from durable history after a pre-deploy reset', async () => {
    mocks.getUserById.mockResolvedValue({
      ...USER,
      kycReverificationRequestedAt: '2026-08-26T00:00:00.000Z',
    })
    mocks.getLatestIdenfyScanRefForUser.mockResolvedValue('scan-before-reset')
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
      clientId: 'trader-1_legacy1',
      status: { clientId: 'trader-1_legacy1', overall: 'DENIED' },
    })

    const response = await initiateKyc(request())

    expect(response.status).toBe(200)
    expect(mocks.assignUserIdenfyClientIdForInitiation).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER.id,
      candidateClientId: 'trader-1_legacy1',
    }))
    expect(mocks.startKycSession).toHaveBeenCalledWith(expect.objectContaining({
      externalUserId: USER.id,
      idenfyClientId: 'trader-1_legacy1',
    }))
  })

  it('allows a support-authorized pre-deploy reset to reuse a historical approved identity', async () => {
    mocks.getUserById.mockResolvedValue({
      ...USER,
      kycReverificationRequestedAt: '2026-08-26T00:00:00.000Z',
    })
    mocks.getLatestIdenfyScanRefForUser.mockResolvedValue('scan-approved-before-reset')
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
      clientId: 'trader-1_legacy1',
      status: {
        scanRef: 'scan-approved-before-reset',
        clientId: 'trader-1_legacy1',
        overall: 'APPROVED',
        fraudTags: [],
      },
    })

    const response = await initiateKyc(request())

    expect(response.status).toBe(200)
    expect(mocks.startKycSession).toHaveBeenCalledWith(expect.objectContaining({
      externalUserId: USER.id,
      idenfyClientId: 'trader-1_legacy1',
    }))
  })

  it('does not rotate identity when historical iDenfy status cannot be recovered', async () => {
    mocks.getLatestIdenfyScanRefForUser.mockResolvedValue('scan-before-reset')
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue(null)

    const response = await initiateKyc(request())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'idenfy_identity_recovery_required',
    })
    expect(mocks.assignUserIdenfyClientIdForInitiation).not.toHaveBeenCalled()
    expect(mocks.startKycSession).not.toHaveBeenCalled()
    expect(mocks.releaseUserKycInitiation).toHaveBeenCalled()
  })

  it('does not retry a denied historical scan that still carries the duplicate-person flag', async () => {
    mocks.getLatestIdenfyScanRefForUser.mockResolvedValue('scan-duplicate-denied')
    mocks.recoverIdenfyClientIdForUser.mockResolvedValue({
      clientId: 'trader-1_legacy1',
      status: {
        scanRef: 'scan-duplicate-denied',
        clientId: 'trader-1_legacy1',
        overall: 'DENIED',
        fraudTags: ['DUPLICATE_PERSONAL_DATA'],
      },
    })

    const response = await initiateKyc(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'idenfy_suspected_escalation_required',
    })
    expect(mocks.assignUserIdenfyClientIdForInitiation).not.toHaveBeenCalled()
    expect(mocks.startKycSession).not.toHaveBeenCalled()
  })

  it('binds a legacy clientId before releasing a retired current scan', async () => {
    const retired = {
      ...USER,
      kycStatus: 'pending',
      kycProvider: 'idenfy',
      kycProviderId: 'scan-retired',
      kycSubmittedAt: '2026-08-01T00:00:00.000Z',
    }
    const released = {
      ...USER,
      kycIdenfyClientId: 'trader-1_legacy2',
    }
    mocks.getUserById
      .mockResolvedValueOnce(retired)
      .mockResolvedValueOnce(released)
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      clientId: 'trader-1_legacy2',
      overall: 'EXPIRED-DELETED',
    })

    const response = await initiateKyc(request())

    expect(response.status).toBe(200)
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).toHaveBeenCalledWith({
      userId: USER.id,
      scanRef: 'scan-retired',
      clientId: 'trader-1_legacy2',
    })
    expect(mocks.bindUserIdenfyClientIdForCurrentSession.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.releaseIdenfyKycSessionOnRetirement.mock.invocationCallOrder[0])
    expect(mocks.startKycSession).toHaveBeenCalledWith(expect.objectContaining({
      idenfyClientId: 'trader-1_legacy2',
    }))
  })
})
