import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
  return {
    sqlQuery: vi.fn(),
    ensureSchema: vi.fn(),
    getPayoutRequestById: vi.fn(),
    getUserById: vi.fn(),
    getDispatchPaymentAmounts: vi.fn(),
    recordPayoutEvent: vi.fn(),
    logClaudeEvent: vi.fn(),
    sendPayoutProcessingEmail: vi.fn(),
    recordPayoutTransition: vi.fn(),
    claimStageEmail: vi.fn(),
    waitUntil: vi.fn(),
  }
})

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady: mocks.ensureSchema,
  getPayoutRequestById: mocks.getPayoutRequestById,
  getUserById: mocks.getUserById,
  getPayoutDispatchPaymentAmounts: mocks.getDispatchPaymentAmounts,
  recordPayoutEvent: mocks.recordPayoutEvent,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/email', () => ({ sendPayoutProcessingEmail: mocks.sendPayoutProcessingEmail }))
vi.mock('@/lib/payoutEvents', () => ({
  recordPayoutTransition: mocks.recordPayoutTransition,
  claimStageEmail: mocks.claimStageEmail,
}))
vi.mock('@vercel/functions', () => ({ waitUntil: mocks.waitUntil }))

import { POST } from '@/app/api/admin/payouts/mercury-callback/route'

function callbackRequest(body: Record<string, unknown>): any {
  return {
    headers: new Headers({ authorization: 'Bearer bot-secret' }),
    json: async () => body,
  }
}

describe('Mercury filed callback terminal-state safety', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.getDispatchPaymentAmounts.mockResolvedValue({
      grossAmountCents: 100_000,
      netAmountCents: 90_000,
      traderShareBps: 9_000,
    })
    mocks.sqlQuery.mockResolvedValue({ rows: [{ id: 'payout-1' }] })
    mocks.logClaudeEvent.mockResolvedValue(undefined)
  })

  it.each(['rejected', 'cancelled'] as const)(
    'accepts an idempotent %s callback, preserves terminal state, and skips processing notices',
    async mercurySendStatus => {
      const response = await POST(callbackRequest({
        payoutRequestId: 'payout-1',
        executionAttemptId: 'attempt-mercury',
        stage: 'filed',
        mercuryRequestId: 'request-1',
        mercuryRecipientId: 'recipient-1',
        mercurySendStatus,
      }))

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ ok: true })

      const [statement, params] = mocks.sqlQuery.mock.calls[0]
      const sql = String(statement)
      expect(sql).toContain('THEN COALESCE(mercury_send_terminal_at, NOW())')
      expect(sql).toContain('THEN COALESCE(mercury_send_failure_reason, $6)')
      expect(sql).toContain("$2 IN ('rejected', 'cancelled')")
      expect(sql).toContain('AND mercury_send_status = $2')
      expect(params).toEqual([
        'request-1', mercurySendStatus, 'recipient-1', 'payout-1',
        'attempt-mercury', `Mercury status: ${mercurySendStatus}`,
      ])
      expect(mocks.waitUntil).not.toHaveBeenCalled()
      expect(mocks.sendPayoutProcessingEmail).not.toHaveBeenCalled()
    },
  )

  it('suppresses processing timeline and email when the fresh notice CAS is refused', async () => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1', userId: 'user-1', accountId: 'account-1', status: 'approved', amount: 500,
    })
    mocks.claimStageEmail.mockResolvedValue(false)

    const response = await POST(callbackRequest({
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-mercury',
      stage: 'filed',
      mercuryRequestId: 'request-1',
      mercuryRecipientId: 'recipient-1',
      mercurySendStatus: 'pending',
    }))
    expect(response.status).toBe(200)
    await Promise.resolve()
    expect(mocks.claimStageEmail).toHaveBeenCalledWith('payout-1', 'processing')
    expect(mocks.recordPayoutTransition).not.toHaveBeenCalled()
    expect(mocks.sendPayoutProcessingEmail).not.toHaveBeenCalled()
  })

  it('preserves v2 provenance after a definitive pre-execution failure', async () => {
    const response = await POST(callbackRequest({
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-mercury',
      stage: 'failed',
      error: 'recipient validation failed',
    }))

    expect(response.status).toBe(200)
    const [statement, params] = mocks.sqlQuery.mock.calls[0]
    const query = String(statement)
    expect(query).toContain("mercury_send_status      = 'failed'")
    expect(query).toContain("mercury_send_status = 'proposing_v2'")
    expect(query).toContain('mercury_execution_attempt_id = $3')
    expect(query).not.toContain('mercury_execution_attempt_id = NULL')
    expect(params).toEqual(['recipient validation failed', 'payout-1', 'attempt-mercury'])
  })
})
