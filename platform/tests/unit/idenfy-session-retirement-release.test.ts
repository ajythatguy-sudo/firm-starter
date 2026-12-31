import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyIdenfyWebhook: vi.fn(),
  applyIdenfyKycWebhookForCurrentSession: vi.fn(),
  releaseIdenfyKycSessionOnRetirement: vi.fn(),
  updateUser: vi.fn(),
  createKycLog: vi.fn(),
  getUserById: vi.fn(),
  getUserByIdenfyClientId: vi.fn(),
  bindUserIdenfyClientIdForCurrentSession: vi.fn(),
  isKycEventDuplicate: vi.fn(),
  ensureSchema: vi.fn(),
  deliverKycTerminalSideEffectsForSession: vi.fn(),
  deliverKycTerminalSideEffectsForSessionUnderLease: vi.fn(),
}))

vi.mock('@/lib/kyc', () => ({
  verifyIdenfyWebhook: mocks.verifyIdenfyWebhook,
  isIdenfyClientIdForUser: (clientId: string, userId: string) =>
    clientId === userId || clientId.startsWith(`${userId}_`),

  mapIdenfyStatus: (overall: string | undefined, final: boolean) => {
    switch ((overall || '').toUpperCase()) {
      case 'APPROVED': return 'approved'
      case 'DENIED': return 'rejected'
      case 'SUSPECTED': return 'in_review'
      case 'REVIEWING': return 'in_review'
      case 'ACTIVE':
      case 'EXPIRED-DELETED':
      case 'DELETED':
      case 'ARCHIVED':
        return 'pending'
      default: return 'in_review'
    }
  },
  summarizeIdenfyRejection: (status: { fraudTags?: string[] }) =>
    status?.fraudTags?.join(', ') || 'Verification denied',
  extractIdenfyDocNumber: () => null,
  hashKycDocNumber: () => ({ hash: 'h', last4: '1234' }),
}))

vi.mock('@/lib/db', () => ({
  applyIdenfyKycWebhookForCurrentSession: mocks.applyIdenfyKycWebhookForCurrentSession,
  releaseIdenfyKycSessionOnRetirement: mocks.releaseIdenfyKycSessionOnRetirement,
  updateUser: mocks.updateUser,
  createKycLog: mocks.createKycLog,
  getUserById: mocks.getUserById,
  getUserByIdenfyClientId: mocks.getUserByIdenfyClientId,
  bindUserIdenfyClientIdForCurrentSession: mocks.bindUserIdenfyClientIdForCurrentSession,
  isKycEventDuplicate: mocks.isKycEventDuplicate,
  ensureSchema: mocks.ensureSchema,
  withKycSessionSideEffectLease: async (_userId: string, fn: () => Promise<unknown>) => fn(),
}))

vi.mock('@/lib/kyc-terminal-side-effects', () => ({
  deliverKycTerminalSideEffectsForSession: mocks.deliverKycTerminalSideEffectsForSession,
  deliverKycTerminalSideEffectsForSessionUnderLease: mocks.deliverKycTerminalSideEffectsForSessionUnderLease,
}))

import { POST } from '@/app/api/webhooks/idenfy/route'

const USER = {
  id: 'trader-1',
  email: 'trader@example.test',
  kycStatus: 'pending',
  kycProvider: 'idenfy',
  kycProviderId: 'scan-1',
  kycSubmittedAt: '2026-08-14T00:00:00.000Z',
}

function webhookRequest(overall: string, opts: {
  final?: boolean
  scanRef?: string
  clientId?: string
  externalRef?: string
  fraudTags?: string[]
  data?: Record<string, unknown>
} = {}) {
  const body = JSON.stringify({
    clientId: opts.clientId ?? 'trader-1_x1',
    ...(opts.externalRef ? { externalRef: opts.externalRef } : {}),
    scanRef: opts.scanRef ?? 'scan-1',
    final: opts.final ?? true,
    status: { overall, fraudTags: opts.fraudTags ?? [] },
    data: opts.data ?? {},
  })
  return new NextRequest('https://pilot.test/api/webhooks/idenfy', {
    method: 'POST',
    headers: { 'idenfy-signature': 'sig', 'content-type': 'application/json' },
    body,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.IDENFY_WEBHOOK_SIGNING_KEY = 'test-signing-key'
  mocks.verifyIdenfyWebhook.mockReturnValue(true)
  mocks.getUserById.mockResolvedValue({ ...USER })
  mocks.getUserByIdenfyClientId.mockResolvedValue(null)
  mocks.bindUserIdenfyClientIdForCurrentSession.mockResolvedValue(true)
  mocks.isKycEventDuplicate.mockResolvedValue(false)
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.createKycLog.mockResolvedValue(undefined)
  mocks.updateUser.mockResolvedValue(undefined)
  mocks.releaseIdenfyKycSessionOnRetirement.mockResolvedValue(true)
  mocks.applyIdenfyKycWebhookForCurrentSession.mockResolvedValue(true)
  mocks.deliverKycTerminalSideEffectsForSession.mockResolvedValue({
    claimed: 0, completed: 0, failed: 0, superseded: 0,
  })
  mocks.deliverKycTerminalSideEffectsForSessionUnderLease.mockResolvedValue({
    claimed: 0, completed: 0, failed: 0, superseded: 0,
  })
})

describe('iDenfy session retirement releases the attempt', () => {
  it('EXPIRED-DELETED for the current session clears the attempt instead of re-stamping pending', async () => {
    const response = await POST(webhookRequest('EXPIRED-DELETED'))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload).toEqual({ received: true, status: 'session_released' })
    expect(mocks.releaseIdenfyKycSessionOnRetirement).toHaveBeenCalledWith(USER.id, 'scan-1')

    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
    expect(mocks.createKycLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER.id,
        providerId: 'scan-1',
        eventType: 'EXPIRED-DELETED.final',
        status: 'released',
      }),
    )
  })

  it('EXPIRED, DELETED and ARCHIVED release an in_review session the same way', async () => {

    mocks.getUserById.mockResolvedValue({ ...USER, kycStatus: 'in_review' })

    for (const overall of ['EXPIRED', 'DELETED', 'ARCHIVED']) {
      mocks.releaseIdenfyKycSessionOnRetirement.mockClear()
      const response = await POST(webhookRequest(overall, { final: false }))
      const payload = await response.json()

      expect(payload.status).toBe('session_released')
      expect(mocks.releaseIdenfyKycSessionOnRetirement).toHaveBeenCalledWith(USER.id, 'scan-1')
    }
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
  })

  it('a retirement callback for a replaced scanRef stays ignored', async () => {
    mocks.getUserById.mockResolvedValue({ ...USER, kycProviderId: 'scan-newer-2' })

    const response = await POST(webhookRequest('EXPIRED-DELETED', { scanRef: 'scan-1' }))
    const payload = await response.json()

    expect(payload.status).toBe('stale_session_ignored')
    expect(mocks.releaseIdenfyKycSessionOnRetirement).not.toHaveBeenCalled()
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
  })

  it('acknowledges without clearing when the payout-rail guard refuses the release', async () => {
    const railError = Object.assign(new Error('violates check constraint'), {
      constraint: 'ck_kyc_reset_payout_rail_guard',
    })
    mocks.releaseIdenfyKycSessionOnRetirement.mockRejectedValue(railError)

    const response = await POST(webhookRequest('EXPIRED-DELETED'))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload).toEqual({ received: true, status: 'retirement_blocked_payout_on_rail' })
    expect(mocks.createKycLog).not.toHaveBeenCalled()
  })

  it('ACTIVE mid-flow callbacks still update the session through the verdict CAS', async () => {
    const response = await POST(webhookRequest('ACTIVE', { final: false }))
    const payload = await response.json()

    expect(payload).toEqual({ received: true })
    expect(mocks.releaseIdenfyKycSessionOnRetirement).not.toHaveBeenCalled()
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER.id, scanRef: 'scan-1', status: 'pending' }),
    )
    expect(mocks.createKycLog).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ACTIVE.partial', status: 'pending' }),
    )
  })

  it('ignores a delayed ACTIVE callback after the same scan reached in_review', async () => {
    mocks.getUserById.mockResolvedValue({ ...USER, kycStatus: 'in_review' })

    const response = await POST(webhookRequest('ACTIVE', { final: false }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      status: 'out_of_order_state_ignored',
    })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
    expect(mocks.createKycLog).not.toHaveBeenCalled()
  })

  it('resolves a migrated legacy callback through the persisted clientId', async () => {
    mocks.getUserById.mockResolvedValue(null)
    mocks.getUserByIdenfyClientId.mockResolvedValue({ ...USER })

    const response = await POST(webhookRequest('ACTIVE', {
      final: false,
      clientId: 'trader-1_legacy',
    }))

    expect(response.status).toBe(200)
    expect(mocks.getUserByIdenfyClientId).toHaveBeenCalledWith('trader-1_legacy')
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER.id, scanRef: 'scan-1' }),
    )
  })

  it('acknowledges but ignores a current scan whose client identity is invalid', async () => {
    const response = await POST(webhookRequest('APPROVED', {
      clientId: 'someone-elses-customer',
      externalRef: USER.id,
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      status: 'identity_mismatch_ignored',
    })
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).not.toHaveBeenCalled()
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
  })

  it('applies an exact signed rejected-to-APPROVED re-adjudication as a new verdict', async () => {
    mocks.getUserById.mockResolvedValue({ ...USER, kycStatus: 'rejected' })
    mocks.deliverKycTerminalSideEffectsForSessionUnderLease.mockResolvedValue({
      claimed: 1,
      completed: 1,
      failed: 0,
      superseded: 0,
    })

    const response = await POST(webhookRequest('APPROVED'))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ received: true })
    expect(mocks.deliverKycTerminalSideEffectsForSession).not.toHaveBeenCalled()
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER.id,
        scanRef: 'scan-1',
        status: 'approved',
        auditPayload: expect.objectContaining({ exactScanReassessment: true }),
      }),
    )
    expect(mocks.deliverKycTerminalSideEffectsForSessionUnderLease)
      .toHaveBeenCalledWith(USER.id, 'scan-1')
  })

  it('still treats a repeated rejected verdict as a terminal replay', async () => {
    mocks.getUserById.mockResolvedValue({ ...USER, kycStatus: 'rejected' })

    const response = await POST(webhookRequest('DENIED'))

    await expect(response.json()).resolves.toMatchObject({
      status: 'terminal_session_replayed',
    })
    expect(mocks.deliverKycTerminalSideEffectsForSession).toHaveBeenCalledWith(
      USER.id,
      'scan-1',
    )
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
  })

  it('keeps final SUSPECTED in review and persists the tag without rejection effects', async () => {
    const response = await POST(webhookRequest('SUSPECTED', {
      fraudTags: ['DUPLICATE_PERSONAL_DATA'],
      data: {
        docNumber: 'PLAINTEXT-PASSPORT-NUMBER',
        docFirstName: 'Trader',
      },
    }))

    expect(response.status).toBe(200)
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'in_review',
        rejectedReason: 'DUPLICATE_PERSONAL_DATA',
      }),
    )
    expect(mocks.deliverKycTerminalSideEffectsForSession).not.toHaveBeenCalled()
    expect(mocks.deliverKycTerminalSideEffectsForSessionUnderLease).not.toHaveBeenCalled()
    const logPayload = JSON.stringify(mocks.createKycLog.mock.calls)
    expect(logPayload).not.toContain('PLAINTEXT-PASSPORT-NUMBER')
    expect(logPayload).not.toContain('docNumber')
  })
})
