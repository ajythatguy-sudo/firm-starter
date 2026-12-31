import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import fs from 'node:fs'
import path from 'node:path'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
  getBatch: vi.fn(),
  markCompleted: vi.fn(),
  markFailed: vi.fn(),
  markOutgoingAck: vi.fn(),
  claim: vi.fn(),
  parkGrantClaim: vi.fn(),
  quarantine: vi.fn(),
  scrubPendingSecret: vi.fn(),
  resolveHandler: vi.fn(),
  applyNonGrant: vi.fn(),
  applyWholeFileFailure: vi.fn(),
  completeGrant: vi.fn(),
  getCaseOperationByBatchId: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getRithmicBatchById: mocks.getBatch,
  getUserById: mocks.getUserById,
  markRithmicBatchCompleted: mocks.markCompleted,
  markRithmicBatchFailed: mocks.markFailed,
  markRithmicOutgoingAck: mocks.markOutgoingAck,
  claimRithmicBatchForCompletion: mocks.claim,
  parkRithmicGrantBatchClaim: mocks.parkGrantClaim,
  quarantineRithmicBatchClaim: mocks.quarantine,
  scrubRithmicBatchPendingSecret: mocks.scrubPendingSecret,
}))

vi.mock('@/lib/rithmic/acknowledgement', () => ({
  resolveRithmicAcknowledgementHandler: mocks.resolveHandler,
  applyRithmicNonGrantAcknowledgement: mocks.applyNonGrant,
  applyRithmicWholeFileFailureProjection: mocks.applyWholeFileFailure,
}))

vi.mock('@/lib/rithmic/poll', () => ({
  completeGrant: mocks.completeGrant,
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorHoldOperationByBatchId: mocks.getCaseOperationByBatchId,
}))

import { POST } from '@/app/api/admin/tradesea/mark-status/route'

function batch(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rab-manual-1',
    opType: 'set_liq_only',
    accountId: 'account-1',
    userId: 'user-1',
    status: 'submitted',
    submittedFilename: 'PFM.manual.csv',
    payloadJson: { externalAccountId: 'red00000147' },
    ...overrides,
  } as any
}

function request(
  status: 'completed' | 'failed',
  reason = 'Verified every row in R Manager',
) {
  return new NextRequest(
    'https://example.test/api/admin/tradesea/mark-status',
    {
      method: 'POST',
      headers: {
        cookie: 'token=valid-admin-session',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        batchId: 'rab-manual-1',
        status,
        reason,
      }),
    },
  )
}

describe('Tradesea evidence-backed manual resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getCaseOperationByBatchId.mockResolvedValue(null)
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.verifyToken.mockReturnValue({ userId: 'admin-1' })
    mocks.getUserById.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      isAdmin: true,
    })
    mocks.getBatch.mockResolvedValue(batch())
    mocks.markCompleted.mockResolvedValue(true)
    mocks.markFailed.mockResolvedValue(true)
    mocks.markOutgoingAck.mockResolvedValue(undefined)
    mocks.claim.mockResolvedValue(true)
    mocks.parkGrantClaim.mockResolvedValue(true)
    mocks.quarantine.mockResolvedValue(true)
    mocks.scrubPendingSecret.mockResolvedValue(undefined)
    mocks.resolveHandler.mockReturnValue('non_grant')
    mocks.applyNonGrant.mockResolvedValue(undefined)
    mocks.applyWholeFileFailure.mockResolvedValue(undefined)
    mocks.completeGrant.mockResolvedValue(undefined)
  })

  it('requires a substantive evidence reason before reading or mutating a batch', async () => {
    const response = await POST(request('completed', 'too short'))

    expect(response.status).toBe(400)
    expect(mocks.getBatch).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.markFailed).not.toHaveBeenCalled()
  })

  it.each(['completed', 'failed'] as const)(
    'refuses manual %s for a case-owned batch before generic claim or projection',
    async (status) => {
      mocks.getCaseOperationByBatchId.mockResolvedValue({
        id: 'cvho-manual-1',
        rithmicBatchId: 'rab-manual-1',
      })

      const response = await POST(request(status))
      const body = await response.json()

      expect(response.status).toBe(409)
      expect(body.error).toContain('case-control transport reconciliation')
      expect(mocks.getCaseOperationByBatchId)
        .toHaveBeenCalledWith('rab-manual-1')
      expect(mocks.resolveHandler).not.toHaveBeenCalled()
      expect(mocks.claim).not.toHaveBeenCalled()
      expect(mocks.applyNonGrant).not.toHaveBeenCalled()
      expect(mocks.applyWholeFileFailure).not.toHaveBeenCalled()
      expect(mocks.completeGrant).not.toHaveBeenCalled()
      expect(mocks.markCompleted).not.toHaveBeenCalled()
      expect(mocks.markFailed).not.toHaveBeenCalled()
      expect(mocks.markOutgoingAck).not.toHaveBeenCalled()
    },
  )

  it.each(['completed', 'failed'] as const)(
    'refuses manual %s for a paid reset before generic claim or projection',
    async (status) => {
      mocks.getBatch.mockResolvedValue(batch({ opType: 'paid_reset' }))

      const response = await POST(request(status))
      const body = await response.json()

      expect(response.status).toBe(409)
      expect(body.error).toContain('exact persisted Rithmic file evidence')
      expect(mocks.resolveHandler).not.toHaveBeenCalled()
      expect(mocks.claim).not.toHaveBeenCalled()
      expect(mocks.applyNonGrant).not.toHaveBeenCalled()
      expect(mocks.applyWholeFileFailure).not.toHaveBeenCalled()
      expect(mocks.markCompleted).not.toHaveBeenCalled()
      expect(mocks.markFailed).not.toHaveBeenCalled()
      expect(mocks.markOutgoingAck).not.toHaveBeenCalled()
    },
  )

  it('routes non-grant completion through the acknowledgement projection and CAS', async () => {
    const current = batch()
    mocks.getBatch.mockResolvedValue(current)

    const response = await POST(request('completed'))

    expect(response.status).toBe(200)
    expect(mocks.claim).toHaveBeenCalledWith('rab-manual-1', [
      'submitted',
      'unknown_outcome',
      'needs_review',
    ])
    expect(mocks.applyNonGrant).toHaveBeenCalledWith(current)
    expect(mocks.markCompleted)
      .toHaveBeenCalledWith('rab-manual-1', 'account-1')
    expect(mocks.scrubPendingSecret).toHaveBeenCalledWith('rab-manual-1')
    expect(mocks.completeGrant).not.toHaveBeenCalled()
  })

  it('routes grant completion only through completeGrant', async () => {
    const current = batch({ opType: 'grant_account' })
    mocks.getBatch.mockResolvedValue(current)
    mocks.resolveHandler.mockReturnValue('grant')

    const response = await POST(request('completed'))

    expect(response.status).toBe(200)
    expect(mocks.completeGrant).toHaveBeenCalledWith(current)
    expect(mocks.applyNonGrant).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })

  it('parks a grant acknowledgement that loses case authority so it can resume', async () => {
    const current = batch({ opType: 'grant_account' })
    mocks.getBatch.mockResolvedValue(current)
    mocks.resolveHandler.mockReturnValue('grant')
    mocks.completeGrant.mockRejectedValue(
      Object.assign(
        new Error('case authority became active before grant completion'),
        {
          name: 'TradeseaGrantAuthorityParkedError',
          accountId: 'account-parked-1',
        },
      ),
    )

    const response = await POST(request('completed'))
    const body = await response.json()

    expect(response.status).toBe(409)
    expect(body).toMatchObject({
      batchId: 'rab-manual-1',
      parked: true,
    })
    expect(mocks.parkGrantClaim).toHaveBeenCalledWith(
      'rab-manual-1',
      'account-parked-1',
      'case authority became active before grant completion',
    )
    expect(mocks.quarantine).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.markOutgoingAck).not.toHaveBeenCalled()
  })

  it('returns conflict when a manual failure loses its state CAS', async () => {
    mocks.claim.mockResolvedValue(false)

    const response = await POST(request('failed'))

    expect(response.status).toBe(409)
    expect(mocks.claim).toHaveBeenCalledWith(
      'rab-manual-1',
      [
        'submitted',
        'unknown_outcome',
        'needs_review',
      ],
    )
    expect(mocks.applyWholeFileFailure).not.toHaveBeenCalled()
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(mocks.markOutgoingAck).not.toHaveBeenCalled()
  })

  it('quarantines a claimed manual failure when its domain projection fails', async () => {
    mocks.applyWholeFileFailure.mockRejectedValue(
      new Error('projection refused'),
    )

    const response = await POST(request('failed'))

    expect(response.status).toBe(500)
    expect(mocks.applyWholeFileFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rab-manual-1' }),
      expect.stringContaining('Verified every row'),
    )
    expect(mocks.quarantine).toHaveBeenCalledWith(
      'rab-manual-1',
      expect.stringContaining('projection refused'),
    )
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(mocks.markOutgoingAck).not.toHaveBeenCalled()
  })

  it('refuses unknown operation types before claiming completion', async () => {
    mocks.getBatch.mockResolvedValue(batch({ opType: 'invented_operation' }))
    mocks.resolveHandler.mockReturnValue(null)

    const response = await POST(request('completed'))

    expect(response.status).toBe(400)
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.applyNonGrant).not.toHaveBeenCalled()
    expect(mocks.completeGrant).not.toHaveBeenCalled()
  })

  it('keeps reviewed cycle-reset domain state manually resolvable', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/db.ts'),
      'utf8',
    )
    const start = source.indexOf(
      'export async function markTradeseaCycleResetBatchCompleted',
    )
    const end = source.indexOf(
      'export async function getRithmicBatchById',
      start,
    )
    const transitions = source.slice(start, end)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    expect(
      transitions.match(
        /tradesea_cycle_reset_status IN \('submitted', 'needs_review'\)/g,
      ),
    ).toHaveLength(3)
  })
})
