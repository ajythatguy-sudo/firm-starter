import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireSupportAccess: vi.fn(),
  rateLimit: vi.fn(),
  logSupportAudit: vi.fn(),
  requeuePayoutAiEval: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock('@/lib/support-auth', () => ({
  requireSupportAccess: mocks.requireSupportAccess,
  supportJson: (body: unknown, init?: ResponseInit) => new Response(
    JSON.stringify(body),
    {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    },
  ),
}))

vi.mock('@/lib/support-audit', () => ({
  logSupportAudit: mocks.logSupportAudit,
}))

vi.mock('@/lib/support-dto', () => ({
  toSupportEvalReportDto: (value: unknown) => value,
  toSupportEvalMetaDto: (value: unknown) => value,
  redactSupportFreeText: (value: unknown) => typeof value === 'string' ? value : '',
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
}))

vi.mock('@/lib/db', () => ({
  requeuePayoutAiEval: mocks.requeuePayoutAiEval,
}))

import { POST } from '@/app/api/support/payouts/[payoutId]/evaluate/route'

const request = () => new NextRequest(
  'https://pilot.test/api/support/payouts/payout-1/evaluate',
  { method: 'POST' },
)

describe('support payout diagnostic liveness', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CRON_SECRET = 'test-cron-secret'
    process.env.NEXT_PUBLIC_APP_URL = 'https://pilot.test'
    mocks.requireSupportAccess.mockResolvedValue({
      actor: {
        user: { id: 'support-1', email: 'support@example.com' },
        role: 'support',
      },
    })
    mocks.rateLimit.mockResolvedValue(null)
    mocks.logSupportAudit.mockResolvedValue(undefined)
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
      success: true,
      report: { decision: 'APPROVE', checks: [] },
      meta: { evalGeneration: 12 },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', mocks.fetch)
  })

  it('clears the persist-only diagnostic and queues authoritative adjudication before success', async () => {
    mocks.requeuePayoutAiEval.mockResolvedValue({
      requeued: true,
      previousStatus: 'pending',
      previousReasonCode: null,
      userId: 'trader-1',
      amount: 1500,
    })

    const response = await POST(request(), { params: { payoutId: 'payout-1' } })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://pilot.test/api/admin/payouts/evaluate/payout-1?persist=1&caller=support-portal',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(mocks.requeuePayoutAiEval).toHaveBeenCalledWith('payout-1', {
      allowPersistOnlyDiagnostic: true,
    })
    expect(mocks.fetch.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.requeuePayoutAiEval.mock.invocationCallOrder[0])
    expect(body).toMatchObject({
      ok: true,
      payoutId: 'payout-1',
      diagnosticOnly: true,
      automaticAdjudicationQueued: true,
      report: { decision: 'APPROVE' },
    })
  })

  it('never presents a diagnostic verdict as complete when requeue loses its CAS', async () => {
    mocks.requeuePayoutAiEval.mockResolvedValue({
      requeued: false,
      reason: 'state_changed',
    })

    const response = await POST(request(), { params: { payoutId: 'payout-1' } })
    const body = await response.json()

    expect(response.status).toBe(409)
    expect(body.ok).not.toBe(true)
    expect(body.automaticAdjudicationQueued).toBe(false)
    expect(body.error).toContain('automatic adjudication could not be queued')
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'support.payout_eval_run',
      result: 'failure',
      failureReason: expect.stringContaining('automatic_requeue=state_changed'),
    }))
  })

  it('does not requeue when the diagnostic itself was not persisted', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({
      error: 'Compliance Eval could not claim this payout',
    }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    }))

    const response = await POST(request(), { params: { payoutId: 'payout-1' } })

    expect(response.status).toBe(409)
    expect(mocks.requeuePayoutAiEval).not.toHaveBeenCalled()
  })
})
