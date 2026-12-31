import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
  return {
    sqlQuery: vi.fn(),
    sqlConnect: vi.fn(),
    clientQuery: vi.fn(),
    clientRelease: vi.fn(),
    ensureSchema: vi.fn(),
    assertReady: vi.fn(),
    getPayoutRequestById: vi.fn(),
    getUserById: vi.fn(),
    getDispatchPaymentAmounts: vi.fn(),
    recordPayoutEvent: vi.fn(),
    markCommissionsAsPaidForPayout: vi.fn(),
    recordAffiliateProviderPayment: vi.fn(),
    logClaudeEvent: vi.fn(),
    sendPayoutPaidEmail: vi.fn(),
    sendPayoutProcessingEmail: vi.fn(),
    sendAffiliateAutoPayoutSentEmail: vi.fn(),
    syncDiscordRoleForUser: vi.fn(),
    isDiscordConfigured: vi.fn(),
    recordPayoutTransition: vi.fn(),
    claimStageEmail: vi.fn(),
    waitUntil: vi.fn(),
  }
})

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery, connect: mocks.sqlConnect },
}))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady: mocks.assertReady,
  getPayoutRequestById: mocks.getPayoutRequestById,
  getUserById: mocks.getUserById,
  getPayoutDispatchPaymentAmounts: mocks.getDispatchPaymentAmounts,
  recordPayoutEvent: mocks.recordPayoutEvent,
  markCommissionsAsPaidForPayout: mocks.markCommissionsAsPaidForPayout,
  recordAffiliateProviderPayment: mocks.recordAffiliateProviderPayment,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/email', () => ({
  sendPayoutPaidEmail: mocks.sendPayoutPaidEmail,
  sendPayoutProcessingEmail: mocks.sendPayoutProcessingEmail,
  sendAffiliateAutoPayoutSentEmail: mocks.sendAffiliateAutoPayoutSentEmail,
}))
vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: mocks.syncDiscordRoleForUser,
  isDiscordConfigured: mocks.isDiscordConfigured,
}))
vi.mock('@/lib/payoutEvents', () => ({
  recordPayoutTransition: mocks.recordPayoutTransition,
  claimStageEmail: mocks.claimStageEmail,
}))
vi.mock('@vercel/functions', () => ({ waitUntil: mocks.waitUntil }))

import { POST as traderWiseCallback } from '@/app/api/admin/payouts/wise-callback/route'
import { POST as affiliateWiseCallback } from '@/app/api/admin/affiliate-payouts/wise-callback/route'
import { POST as affiliateMercuryCallback } from '@/app/api/admin/affiliate-payouts/mercury-callback/route'

function callbackRequest(body: Record<string, unknown>): any {
  return {
    headers: new Headers({ authorization: 'Bearer bot-secret' }),
    json: async () => body,
  }
}

describe('Wise inconclusive callback safety', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.assertReady.mockResolvedValue(undefined)
    mocks.getDispatchPaymentAmounts.mockResolvedValue({
      grossAmountCents: 100_000,
      netAmountCents: 90_000,
      traderShareBps: 9_000,
    })
    mocks.sqlQuery.mockResolvedValue({ rows: [{ id: 'payout-1' }], rowCount: 1 })
    mocks.sqlConnect.mockResolvedValue({
      query: mocks.clientQuery,
      release: mocks.clientRelease,
    })
    mocks.clientQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    mocks.logClaudeEvent.mockResolvedValue(undefined)
  })

  it.each([
    'bounced_back',
    'incoming_payment_initiated',
    'unknown',
  ] as const)('routes legacy trader terminal_other/%s callbacks through the live path', async wiseSendStatus => {
    const response = await traderWiseCallback(callbackRequest({
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-1',
      stage: 'terminal_other',
      wiseTransferId: 'transfer-1',
      wiseSendStatus,
    }))

    expect(response.status).toBe(200)
    const [statement, params] = mocks.sqlQuery.mock.calls[0]
    const query = String(statement)
    expect(query).toContain("wise_send_status IN ('bounced_back', 'failed')")
    expect(query).not.toContain('wise_send_terminal_at = NOW()')
    expect(params).toEqual([wiseSendStatus, 'payout-1', 'transfer-1', 'attempt-1'])
  })

  it('routes a legacy affiliate bounce through the live path and clears old terminal metadata', async () => {
    const response = await affiliateWiseCallback(callbackRequest({
      affiliatePayoutId: 'affiliate-payout-1',
      stage: 'terminal_other',
      wiseTransferId: 'transfer-2',
      wiseSendStatus: 'bounced_back',
    }))

    expect(response.status).toBe(200)
    const [statement, params] = mocks.sqlQuery.mock.calls[0]
    const query = String(statement)
    expect(query).toContain("wise_send_status IN ('bounced_back', 'failed')")
    expect(query).toContain("OR $1 = 'bounced_back' THEN NULL")
    expect(query).not.toContain('wise_send_terminal_at = NOW()')
    expect(params).toEqual(['bounced_back', 'affiliate-payout-1', 'transfer-2'])
  })

  it('still terminalizes a conclusive cancelled trader transfer', async () => {
    const response = await traderWiseCallback(callbackRequest({
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-1',
      stage: 'terminal_other',
      wiseTransferId: 'transfer-1',
      wiseSendStatus: 'cancelled',
    }))

    expect(response.status).toBe(200)
    const [statement] = mocks.sqlQuery.mock.calls[0]
    expect(String(statement)).toContain('wise_send_terminal_at = NOW()')
  })

  it('suppresses funded processing notices when the fresh notice CAS is refused', async () => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1', userId: 'user-1', accountId: 'account-1', status: 'approved', amount: 500,
    })
    mocks.claimStageEmail.mockResolvedValue(false)

    const response = await traderWiseCallback(callbackRequest({
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-1',
      stage: 'funded',
      wiseTransferId: 'transfer-1',
      wiseSendStatus: 'processing',
    }))
    expect(response.status).toBe(200)
    await Promise.resolve()
    expect(mocks.claimStageEmail).toHaveBeenCalledWith('payout-1', 'processing')
    expect(mocks.recordPayoutTransition).not.toHaveBeenCalled()
    expect(mocks.sendPayoutProcessingEmail).not.toHaveBeenCalled()
  })

  it('preserves v2 provenance after a definitive pre-execution failure', async () => {
    const response = await traderWiseCallback(callbackRequest({
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-1',
      stage: 'failed',
      error: 'recipient validation failed',
    }))

    expect(response.status).toBe(200)
    const [statement, params] = mocks.sqlQuery.mock.calls[0]
    const query = String(statement)
    expect(query).toContain("wise_send_status      = 'failed'")
    expect(query).toContain("wise_send_status = 'proposing_v2'")
    expect(query).toContain('wise_execution_attempt_id = $3')
    expect(query).not.toContain('wise_execution_attempt_id = NULL')
    expect(params).toEqual(['recipient validation failed', 'payout-1', 'attempt-1'])
  })

  it('refuses a stale affiliate Wise failure after a transfer was filed', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 })

    const response = await affiliateWiseCallback(callbackRequest({
      affiliatePayoutId: 'affiliate-payout-1',
      stage: 'failed',
      error: 'late sibling failure',
    }))

    expect(response.status).toBe(409)
    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain('wise_transfer_id IS NULL')
    expect(query).toContain("wise_send_status = 'proposing'")
    expect(query).toContain("LOWER(BTRIM(payout_method)) = 'wise'")
  })

  it('requires and acknowledges the exact affiliate Wise transfer attempt binding', async () => {
    const missingAttempt = await affiliateWiseCallback(callbackRequest({
      affiliatePayoutId: 'affiliate-payout-1',
      stage: 'transfer_created',
      wiseTransferId: 'transfer-1',
      wiseSendStatus: 'incoming_payment_waiting',
    }))
    expect(missingAttempt.status).toBe(409)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()

    const response = await affiliateWiseCallback(callbackRequest({
      affiliatePayoutId: 'affiliate-payout-1',
      executionAttemptId: 'affiliate-payout-1',
      stage: 'transfer_created',
      wiseTransferId: 'transfer-1',
      wiseSendStatus: 'incoming_payment_waiting',
    }))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      binding: {
        affiliatePayoutId: 'affiliate-payout-1',
        wiseTransferId: 'transfer-1',
        executionAttemptId: 'affiliate-payout-1',
      },
    })
  })

  it('refuses a stale affiliate Mercury failure after a request was filed', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 })

    const response = await affiliateMercuryCallback(callbackRequest({
      affiliatePayoutId: 'affiliate-payout-1',
      stage: 'failed',
      error: 'late sibling failure',
    }))

    expect(response.status).toBe(409)
    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain('mercury_request_id IS NULL')
    expect(query).toContain("mercury_send_status = 'proposing'")
    expect(query).toContain("'ach', 'mercury', 'international_wire'")
  })

  it.each([
    ['rejected', 'failed'],
    ['cancelled', 'cancelled'],
  ] as const)(
    'atomically releases an affiliate Mercury %s terminal result only with raw %s audit truth',
    async (normalizedStatus, rawStatus) => {
      mocks.clientQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [{ id: 'affiliate-payout-1' }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ id: 'affiliate-payout-1' }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })

      const response = await affiliateMercuryCallback(callbackRequest({
        affiliatePayoutId: 'affiliate-payout-1',
        stage: 'filed',
        mercuryRequestId: 'mercury-request-1',
        mercurySendStatus: normalizedStatus,
        mercuryRecipientId: 'recipient-1',
      }))

      expect(response.status).toBe(200)
      const [bindingSql, bindingParams] = mocks.clientQuery.mock.calls[1]
      expect(String(bindingSql)).toContain("audit.endpoint LIKE 'POST /account/%/transactions'")
      expect(String(bindingSql)).toContain("audit.response_body->>'status'")
      expect(bindingParams[5]).toBe(rawStatus)
      const [releaseSql, releaseParams] = mocks.clientQuery.mock.calls[2]
      expect(String(releaseSql)).toContain("SET status = 'rejected'")
      expect(releaseParams).toEqual([
        'affiliate-payout-1',
        'mercury-request-1',
        normalizedStatus,
      ])
      expect(mocks.clientQuery.mock.calls[3][0]).toBe('COMMIT')
      expect(mocks.clientRelease).toHaveBeenCalledTimes(1)
    },
  )

  it('keeps the reservation when a terminal Mercury callback lacks exact raw audit proof', async () => {
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })

    const response = await affiliateMercuryCallback(callbackRequest({
      affiliatePayoutId: 'affiliate-payout-1',
      stage: 'filed',
      mercuryRequestId: 'mercury-request-1',
      mercurySendStatus: 'rejected',
    }))

    expect(response.status).toBe(409)
    expect(mocks.clientQuery).toHaveBeenCalledTimes(3)
    expect(mocks.clientQuery.mock.calls[2][0]).toBe('ROLLBACK')
    expect(mocks.clientRelease).toHaveBeenCalledTimes(1)
  })
})
