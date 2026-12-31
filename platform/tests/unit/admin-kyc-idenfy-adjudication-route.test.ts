import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getKycSubmissions: vi.fn(),
  updateUser: vi.fn(),
  createKycLog: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  withLease: vi.fn(),
  bindCurrentIdentity: vi.fn(),
  applyCurrentSession: vi.fn(),
  fetchStatus: vi.fn(),
  deliverSideEffects: vi.fn(),
  sendApproved: vi.fn(),
  sendRejected: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  applyIdenfyKycWebhookForCurrentSession: mocks.applyCurrentSession,
  bindUserIdenfyClientIdForCurrentSession: mocks.bindCurrentIdentity,
  getUserById: mocks.getUserById,
  getKycSubmissions: mocks.getKycSubmissions,
  updateUser: mocks.updateUser,
  createKycLog: mocks.createKycLog,
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  withKycSessionSideEffectLease: mocks.withLease,
}))
vi.mock('@/lib/kyc', () => ({
  fetchIdenfySessionStatus: mocks.fetchStatus,
  isIdenfyClientIdForUser: (clientId: string, userId: string) =>
    clientId === userId || clientId.startsWith(`${userId}_`),
}))
vi.mock('@/lib/kyc-terminal-side-effects', () => ({
  deliverKycTerminalSideEffectsForSessionUnderLease: mocks.deliverSideEffects,
}))
vi.mock('@/lib/email', () => ({
  sendKycApprovedEmail: mocks.sendApproved,
  sendKycRejectedEmail: mocks.sendRejected,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: {} },
}))

import { POST } from '@/app/api/admin/kyc/route'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@example.test',
  isAdmin: true,
}

const TARGET = {
  id: 'user-1',
  email: 'trader@example.test',
  name: 'Trader',
  kycStatus: 'in_review',
  kycProvider: 'idenfy',
  kycProviderId: 'scan-1',
}

function vendor(overrides: Record<string, unknown> = {}) {
  return {
    scanRef: 'scan-1',
    clientId: 'user-1_mtbrsw68',
    overall: 'APPROVED',
    autoDocument: 'DOC_VALIDATED',
    autoFace: 'FACE_MATCH',
    manualDocument: null,
    manualFace: null,
    suspicionReasons: [],
    mismatchTags: [],
    fraudTags: [],
    ...overrides,
  }
}

function request(action = 'adjudicate_idenfy', reason = 'Synchronized live iDenfy approval') {
  return new NextRequest('https://pilot.test/api/admin/kyc', {
    method: 'POST',
    headers: {
      cookie: 'token=admin-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ userId: TARGET.id, action, reason }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockImplementation(async (id: string) => (
    id === ADMIN.id ? { ...ADMIN } : { ...TARGET }
  ))
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.withLease.mockImplementation(async (_id: string, work: () => Promise<any>) => work())
  mocks.bindCurrentIdentity.mockResolvedValue(true)
  mocks.applyCurrentSession.mockResolvedValue(true)
  mocks.fetchStatus.mockResolvedValue(vendor())
  mocks.deliverSideEffects.mockResolvedValue({ failed: 0 })
  mocks.createKycLog.mockResolvedValue(undefined)
  mocks.updateUser.mockResolvedValue({ ...TARGET })
  mocks.sendApproved.mockResolvedValue({ success: true })
  mocks.sendRejected.mockResolvedValue({ success: true })
  mocks.rateLimit.mockResolvedValue(null)
})

describe('admin iDenfy adjudication', () => {
  it('syncs an exact vendor-approved session through the durable worker', async () => {
    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      sideEffectsDeferred: false,
    })
    expect(mocks.applyCurrentSession).toHaveBeenCalledWith(expect.objectContaining({
      userId: TARGET.id,
      scanRef: TARGET.kycProviderId,
      status: 'approved',
      rejectedReason: null,
    }))
    expect(mocks.bindCurrentIdentity).toHaveBeenCalledWith({
      userId: TARGET.id,
      scanRef: TARGET.kycProviderId,
      clientId: 'user-1_mtbrsw68',
    })
    expect(mocks.deliverSideEffects).toHaveBeenCalledWith(TARGET.id, TARGET.kycProviderId)
    expect(mocks.createKycLog).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'idenfy',
      eventType: 'admin_idenfy_approved_sync',
      performedBy: ADMIN.email,
    }))
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.sendApproved).not.toHaveBeenCalled()
  })

  it('accepts an exact vendor APPROVED re-adjudication for a legacy rejected row', async () => {
    mocks.getUserById.mockImplementation(async (id: string) => (
      id === ADMIN.id ? { ...ADMIN } : { ...TARGET, kycStatus: 'rejected' }
    ))
    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(mocks.applyCurrentSession).toHaveBeenCalledWith(expect.objectContaining({
      scanRef: 'scan-1',
      status: 'approved',
      auditPayload: expect.objectContaining({ adjudicationSource: 'vendor_approved_sync' }),
    }))
  })

  it('syncs a live approval when the missed webhook left the exact scan pending', async () => {
    mocks.getUserById.mockImplementation(async (id: string) => (
      id === ADMIN.id ? { ...ADMIN } : { ...TARGET, kycStatus: 'pending' }
    ))

    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(mocks.applyCurrentSession).toHaveBeenCalledWith(expect.objectContaining({
      scanRef: 'scan-1',
      status: 'approved',
    }))
  })

  it('reports durable side effects as deferred without undoing the committed verdict', async () => {
    mocks.deliverSideEffects.mockRejectedValue(new Error('email provider unavailable'))

    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      sideEffectsDeferred: true,
    })
    expect(mocks.applyCurrentSession).toHaveBeenCalledOnce()
  })

  it('refuses even a clean duplicate-only SUSPECTED result until iDenfy approves it', async () => {
    mocks.fetchStatus.mockResolvedValue(vendor({
      overall: 'SUSPECTED',
      fraudTags: ['DUPLICATE_PERSONAL_DATA'],
    }))

    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(mocks.applyCurrentSession).not.toHaveBeenCalled()
    expect(mocks.createKycLog).not.toHaveBeenCalled()
  })

  it('refuses a vendor-approved scan whose customer identity belongs elsewhere', async () => {
    mocks.fetchStatus.mockResolvedValue(vendor({ clientId: 'different-user_mtbrsw68' }))

    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(mocks.bindCurrentIdentity).not.toHaveBeenCalled()
    expect(mocks.applyCurrentSession).not.toHaveBeenCalled()
  })

  it('loses when the stored canonical identity cannot be bound to the exact scan', async () => {
    mocks.bindCurrentIdentity.mockResolvedValue(false)

    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(mocks.applyCurrentSession).not.toHaveBeenCalled()
  })

  it('loses to a reset or replacement scan before the exact-session write', async () => {
    let targetReads = 0
    mocks.getUserById.mockImplementation(async (id: string) => {
      if (id === ADMIN.id) return { ...ADMIN }
      targetReads++
      return targetReads === 1
        ? { ...TARGET }
        : { ...TARGET, kycProviderId: 'scan-2' }
    })

    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(mocks.applyCurrentSession).not.toHaveBeenCalled()
  })

  it('blocks the generic manual-approval trap for any provider-backed scan', async () => {
    const response = await POST(request('approve'))

    expect(response.status).toBe(409)
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.applyCurrentSession).not.toHaveBeenCalled()
    expect(mocks.sendApproved).not.toHaveBeenCalled()
  })

  it('blocks a direct generic manual rejection of an active iDenfy generation', async () => {
    const response = await POST(request('reject', 'Do not retire this vendor scan'))

    expect(response.status).toBe(409)
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.sendRejected).not.toHaveBeenCalled()
  })

  it('blocks manual approval after a reset cleared provider fields but retained vendor identity', async () => {
    mocks.getUserById.mockImplementation(async (id: string) => (
      id === ADMIN.id
        ? { ...ADMIN }
        : {
            ...TARGET,
            kycProvider: null,
            kycProviderId: null,
            kycIdenfyClientId: 'user-1_mtbrsw68',
          }
    ))

    const response = await POST(request('approve'))

    expect(response.status).toBe(409)
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })
})
