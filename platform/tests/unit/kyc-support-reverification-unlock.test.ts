import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
  getPayoutRequestsByUserId: vi.fn(),
  claimUserKycInitiation: vi.fn(),
  completeUserKycInitiation: vi.fn(),
  releaseUserKycInitiation: vi.fn(),
  assignUserIdenfyClientIdForInitiation: vi.fn(),
  getLatestIdenfyScanRefForUser: vi.fn(),
  rateLimit: vi.fn(),
  getUserPayoutEligibility: vi.fn(),
  startKycSession: vi.fn(),
  isIdenfyVerified: vi.fn(),
  getKycMode: vi.fn(),
  isIdenfyConfigured: vi.fn(),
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
  getLatestIdenfyScanRefForUser: mocks.getLatestIdenfyScanRefForUser,
}))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }))
vi.mock('@/lib/payout-eligibility', () => ({
  getUserPayoutEligibility: mocks.getUserPayoutEligibility,
}))
vi.mock('@/lib/kyc', async (importOriginal) => ({
  startKycSession: mocks.startKycSession,
  isIdenfyVerified: mocks.isIdenfyVerified,
  getKycMode: mocks.getKycMode,
  isIdenfyConfigured: mocks.isIdenfyConfigured,
  recoverIdenfyClientIdForUser: vi.fn(),
  stableIdenfyClientIdForUser: (userId: string) => userId,
  isIdenfyClientIdForUser: (clientId: string, userId: string) =>
    clientId === userId || clientId.startsWith(`${userId}_`),
  KYC_MANUAL_EMAIL_INSTRUCTIONS: 'manual instructions',

  canonicalCallbackOrigin: (await importOriginal()).canonicalCallbackOrigin,
}))

import { GET as getEligibility } from '@/app/api/kyc/eligibility/route'
import { POST as initiateKyc } from '@/app/api/kyc/initiate/route'

const USER = {
  id: 'trader-1',
  email: 'trader@example.test',
  name: 'Test',
  surname: 'Trader',
  country: 'US',
  emailVerified: true,
  professionalTraderHistory: 'never',
  kycStatus: null,
  kycProvider: null,
  kycReverificationRequestedAt: '2026-08-13T12:00:00.000Z',
}

const INELIGIBLE = {
  eligible: false,
  reason: 'no_funded_account',
  minTradingDays: 8,
  minWinningDays: 6,
  bestTradingDays: 0,
  bestWinningDays: 0,
}

function request(path: string, method: 'GET' | 'POST' = 'GET') {
  return new NextRequest(`https://pilot.test${path}`, {
    method,
    headers: {
      cookie: 'token=valid-user-token',
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { body: '{}' } : {}),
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
  mocks.getLatestIdenfyScanRefForUser.mockResolvedValue(null)
  mocks.rateLimit.mockResolvedValue(null)
  mocks.getUserPayoutEligibility.mockResolvedValue({ ...INELIGIBLE })
  mocks.isIdenfyVerified.mockReturnValue(false)
  mocks.getKycMode.mockReturnValue('idenfy')
  mocks.isIdenfyConfigured.mockReturnValue(true)
  mocks.startKycSession.mockResolvedValue({
    mode: 'idenfy',
    redirectUrl: 'https://verify.example.test/session',
    scanRef: 'scan-1',
  })
})

describe('support-requested KYC re-verification unlock', () => {
  it('surfaces the durable request as an eligibility unlock', async () => {
    const response = await getEligibility(request('/api/kyc/eligibility'))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      eligible: true,
      kycUnlockReason: 'reverification',
    })
  })

  it('allows one replacement session and consumes the unlock in the pending-state write', async () => {
    const response = await initiateKyc(request('/api/kyc/initiate', 'POST'))

    expect(response.status).toBe(200)
    expect(mocks.startKycSession).toHaveBeenCalledOnce()
    expect(mocks.claimUserKycInitiation).toHaveBeenCalledWith(
      USER.id,
      expect.any(String),
      expect.objectContaining({ reverificationRequestedAt: USER.kycReverificationRequestedAt }),
    )
    expect(mocks.completeUserKycInitiation).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER.id,
      provider: 'idenfy',
      providerId: 'scan-1',
    }))
  })

  it('keeps the ordinary cost-control gate when support did not request a replacement', async () => {
    mocks.getUserById.mockResolvedValue({
      ...USER,
      kycReverificationRequestedAt: null,
    })

    const response = await initiateKyc(request('/api/kyc/initiate', 'POST'))

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({ gate: 'no_funded_account' })
    expect(mocks.startKycSession).not.toHaveBeenCalled()
  })

  it('does not report a replacement session as started when its pending state was not persisted', async () => {
    mocks.completeUserKycInitiation.mockResolvedValue(false)

    const response = await initiateKyc(request('/api/kyc/initiate', 'POST'))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'kyc_attempt_changed',
    })
  })

  it('serializes concurrent initiation before creating a second vendor session', async () => {
    mocks.claimUserKycInitiation.mockResolvedValue(false)

    const response = await initiateKyc(request('/api/kyc/initiate', 'POST'))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ gate: 'kyc_attempt_changed' })
    expect(mocks.startKycSession).not.toHaveBeenCalled()
  })

  it('implements an exact, expiring claim and millisecond-safe support permit CAS', () => {
    const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
    const claimStart = db.indexOf('export async function claimUserKycInitiation')
    const resetEnd = db.indexOf('/**\n * KYC-event dedup', claimStart)
    const lifecycle = db.slice(claimStart, resetEnd)

    expect(claimStart).toBeGreaterThan(-1)
    expect(resetEnd).toBeGreaterThan(claimStart)
    expect(lifecycle).toContain("kyc_initiation_claimed_at < NOW() - INTERVAL '15 minutes'")
    expect(lifecycle).toContain("date_trunc('milliseconds', kyc_reverification_requested_at)")
    expect(lifecycle).toContain('kyc_status IS NOT DISTINCT FROM')
    expect(lifecycle).toContain('kyc_provider_id IS NOT DISTINCT FROM')
    expect(lifecycle).toContain('kyc_initiation_claim_token = NULL')
  })
})
