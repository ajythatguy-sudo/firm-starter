import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(() => true),
  listStrandedIdenfyKycSessions: vi.fn(),
  applyIdenfyKycWebhookForCurrentSession: vi.fn(),
  bindUserIdenfyClientIdForCurrentSession: vi.fn(),
  releaseIdenfyKycSessionOnRetirement: vi.fn(),
  createKycLog: vi.fn(async () => {}),
  ensureSchema: vi.fn(async () => {}),
  withKycSessionSideEffectLease: vi.fn(async (_id: string, fn: any) => fn()),
  fetchIdenfySessionStatus: vi.fn(),
  deliverSideEffects: vi.fn(async () => ({ failed: 0 })),
  sendOpsAlert: vi.fn(async () => {}),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.verifyCronAuth }))
vi.mock('@/lib/db', () => ({
  applyIdenfyKycWebhookForCurrentSession: mocks.applyIdenfyKycWebhookForCurrentSession,
  bindUserIdenfyClientIdForCurrentSession: mocks.bindUserIdenfyClientIdForCurrentSession,
  createKycLog: mocks.createKycLog,
  ensureSchema: mocks.ensureSchema,
  listStrandedIdenfyKycSessions: mocks.listStrandedIdenfyKycSessions,
  releaseIdenfyKycSessionOnRetirement: mocks.releaseIdenfyKycSessionOnRetirement,
  withKycSessionSideEffectLease: mocks.withKycSessionSideEffectLease,
}))
vi.mock('@/lib/kyc', () => ({
  fetchIdenfySessionStatus: mocks.fetchIdenfySessionStatus,
  isIdenfyClientIdForUser: (clientId: string, userId: string) =>
    clientId === userId || clientId.startsWith(`${userId}_`),
  isIdenfyConfigured: () => true,

  mapIdenfyStatus: (overall: string | undefined, final: boolean) => {
    switch ((overall || '').toUpperCase()) {
      case 'APPROVED': return 'approved'
      case 'DENIED': return 'rejected'
      case 'SUSPECTED': return 'in_review'
      case 'REVIEWING': return 'in_review'
      case 'ACTIVE': return 'pending'
      default: return 'in_review'
    }
  },
  summarizeIdenfyRejection: (s: any) =>
    (s?.mismatchTags ?? [])
      .concat(s?.suspicionReasons ?? [], s?.fraudTags ?? [])
      .join(', ') || null,
}))
vi.mock('@/lib/kyc-terminal-side-effects', () => ({
  deliverKycTerminalSideEffectsForSessionUnderLease: mocks.deliverSideEffects,
}))
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: mocks.sendOpsAlert }))

import { GET as reconcile } from '@/app/api/cron/kyc-reconcile-stranded/route'

const req = () => new NextRequest('https://x.test/api/cron/kyc-reconcile-stranded')

function session(over: Partial<any> = {}) {
  return {
    userId: 'user-1',
    email: 't@example.test',
    scanRef: 'scan-1',
    kycStatus: 'pending',
    submittedAt: '2026-08-14T20:33:43.000Z',
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.withKycSessionSideEffectLease.mockImplementation(async (_id: string, fn: any) => fn())
  mocks.applyIdenfyKycWebhookForCurrentSession.mockResolvedValue(true)
  mocks.bindUserIdenfyClientIdForCurrentSession.mockResolvedValue(true)
  mocks.releaseIdenfyKycSessionOnRetirement.mockResolvedValue(true)
  mocks.deliverSideEffects.mockResolvedValue({ failed: 0 })
  mocks.listStrandedIdenfyKycSessions.mockResolvedValue([])
})

describe('auth', () => {
  it('refuses an unauthenticated call', async () => {
    mocks.verifyCronAuth.mockReturnValue(false)
    const res = await reconcile(req())
    expect(res.status).toBe(401)
    expect(mocks.listStrandedIdenfyKycSessions).not.toHaveBeenCalled()
  })
})

describe('pulling a verdict the webhook never delivered', () => {
  it('applies APPROVED and fires the durable side-effect outbox', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'APPROVED', clientId: 'user-1_mtbrsw68', autoDocument: 'DOC_VALIDATED', autoFace: 'FACE_MATCH',
      manualDocument: null, manualFace: null,
      suspicionReasons: [], mismatchTags: [], fraudTags: [],
    })

    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ ok: true, approved: 1 })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', scanRef: 'scan-1', status: 'approved' }),
    )
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).toHaveBeenCalledWith({
      userId: 'user-1',
      scanRef: 'scan-1',
      clientId: 'user-1_mtbrsw68',
    })

    expect(mocks.deliverSideEffects).toHaveBeenCalledWith('user-1', 'scan-1')
  })

  it('applies DENIED with the vendor reason', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'DENIED', clientId: 'user-1_mtbrsw68', autoDocument: 'DOC_NOT_FOUND', autoFace: null,
      manualDocument: null, manualFace: null,
      suspicionReasons: ['FACE_NOT_FOUND'], mismatchTags: [], fraudTags: [],
    })
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ rejected: 1 })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'rejected', rejectedReason: 'FACE_NOT_FOUND' }),
    )
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).toHaveBeenCalledWith({
      userId: 'user-1',
      scanRef: 'scan-1',
      clientId: 'user-1_mtbrsw68',
    })
  })

  it('releases a retired session so the trader can restart unaided', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'EXPIRED', autoDocument: null, autoFace: null,
      manualDocument: null, manualFace: null,
      suspicionReasons: [], mismatchTags: [], fraudTags: [],
      clientId: 'user-1_mtbrsw68',
    })
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ released: 1 })
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).toHaveBeenCalledWith({
      userId: 'user-1',
      scanRef: 'scan-1',
      clientId: 'user-1_mtbrsw68',
    })
    expect(mocks.releaseIdenfyKycSessionOnRetirement).toHaveBeenCalledWith('user-1', 'scan-1')

    expect(mocks.deliverSideEffects).not.toHaveBeenCalled()
  })

  it('does not erase a retired scanRef when its vendor identity is missing or mismatched', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'EXPIRED-DELETED', clientId: 'different-user_mtbrsw68',
      suspicionReasons: [], mismatchTags: [], fraudTags: [],
    })
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ released: 0, lookupFailed: 1 })
    expect(mocks.bindUserIdenfyClientIdForCurrentSession).not.toHaveBeenCalled()
    expect(mocks.releaseIdenfyKycSessionOnRetirement).not.toHaveBeenCalled()
  })
})

describe('never invents an outcome', () => {
  it('leaves the row untouched when the lookup throws', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockRejectedValue(new Error('vendor down'))
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ lookupFailed: 1, approved: 0, rejected: 0, released: 0 })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
  })

  it('leaves the row untouched when the vendor returns no status', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue(null)
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ lookupFailed: 1 })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
  })

  it('moves SUSPECTED to in_review without rejection or terminal side effects', async () => {

    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'SUSPECTED', autoDocument: 'DOC_VALIDATED', autoFace: 'FACE_MATCH',
      clientId: 'user-1_mtbrsw68',
      manualDocument: null, manualFace: null,
      suspicionReasons: [], mismatchTags: [], fraudTags: ['DUPLICATE_PERSONAL_DATA'],
    })
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ inReview: 1, stillPending: 0, rejected: 0, approved: 0 })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'in_review',
        rejectedReason: 'DUPLICATE_PERSONAL_DATA',
      }),
    )
    expect(mocks.deliverSideEffects).not.toHaveBeenCalled()
  })

  it('does not re-apply or count an already in-review SUSPECTED scan as healed', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([
      session({ kycStatus: 'in_review' }),
    ])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'SUSPECTED',
      clientId: 'user-1_mtbrsw68',
      autoDocument: 'DOC_VALIDATED',
      autoFace: 'FACE_MATCH',
      suspicionReasons: [], mismatchTags: [],
      fraudTags: ['DUPLICATE_PERSONAL_DATA'],
    })

    const body = await (await reconcile(req())).json()

    expect(body).toMatchObject({ inReview: 0, stillPending: 1 })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
    expect(mocks.deliverSideEffects).not.toHaveBeenCalled()
  })

  it('leaves any unrecognised vendor status alone rather than guessing', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'SOME_NEW_VENDOR_STATE', clientId: 'user-1_mtbrsw68', autoDocument: null, autoFace: null,
      manualDocument: null, manualFace: null,
      suspicionReasons: [], mismatchTags: [], fraudTags: [],
    })
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ stillPending: 1, rejected: 0, approved: 0 })
    expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
  })

  it('does not touch a session still in flight at the vendor', async () => {
    for (const overall of ['ACTIVE', 'REVIEWING']) {
      vi.clearAllMocks()
      mocks.verifyCronAuth.mockReturnValue(true)
      mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
      mocks.fetchIdenfySessionStatus.mockResolvedValue({
        overall, clientId: 'user-1_mtbrsw68', autoDocument: null, autoFace: null, manualDocument: null,
        manualFace: null, suspicionReasons: [], mismatchTags: [], fraudTags: [],
      })
      const body = await (await reconcile(req())).json()
      expect(body).toMatchObject({ stillPending: 1 })
      expect(mocks.applyIdenfyKycWebhookForCurrentSession).not.toHaveBeenCalled()
    }
  })
})

describe('loses every race to the webhook', () => {
  it('counts a lost CAS as raced and fires no side effects', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([session()])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'APPROVED', clientId: 'user-1_mtbrsw68', autoDocument: 'DOC_VALIDATED', autoFace: 'FACE_MATCH',
      manualDocument: null, manualFace: null,
      suspicionReasons: [], mismatchTags: [], fraudTags: [],
    })

    mocks.applyIdenfyKycWebhookForCurrentSession.mockResolvedValue(false)

    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ raced: 1, approved: 0 })
    expect(mocks.deliverSideEffects).not.toHaveBeenCalled()
  })
})

describe('surfaces a delivery outage instead of silently papering over it', () => {
  it('pages ops when it heals a session that has been stranded for hours', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([
      session({ submittedAt: new Date(Date.now() - 30 * 3_600_000).toISOString() }),
    ])
    mocks.fetchIdenfySessionStatus.mockResolvedValue({
      overall: 'APPROVED', clientId: 'user-1_mtbrsw68', autoDocument: 'DOC_VALIDATED', autoFace: 'FACE_MATCH',
      manualDocument: null, manualFace: null,
      suspicionReasons: [], mismatchTags: [], fraudTags: [],
    })
    await reconcile(req())
    expect(mocks.sendOpsAlert).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'idenfy-webhook-delivery-degraded' }),
    )
  })

  it('stays quiet when there is nothing stranded', async () => {
    mocks.listStrandedIdenfyKycSessions.mockResolvedValue([])
    const body = await (await reconcile(req())).json()
    expect(body).toMatchObject({ ok: true, scanned: 0 })
    expect(mocks.sendOpsAlert).not.toHaveBeenCalled()
  })
})
