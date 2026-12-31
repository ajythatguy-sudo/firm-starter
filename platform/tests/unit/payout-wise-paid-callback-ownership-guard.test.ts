import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
  return {
    sqlQuery: vi.fn(),
    ensureSchema: vi.fn(),
    assertPayoutMoneyAuthoritySchemaReady: vi.fn(),
    getPayoutRequestById: vi.fn(),
    getDispatchPaymentAmounts: vi.fn(),
    recordPayoutEvent: vi.fn(),
    logClaudeEvent: vi.fn(),
    sendPayoutPaidEmail: vi.fn(),
    sendPayoutProcessingEmail: vi.fn(),
    syncDiscordRoleForUser: vi.fn(),
    isDiscordConfigured: vi.fn(),
    recordPayoutTransition: vi.fn(),
    claimStageEmail: vi.fn(),
    waitUntil: vi.fn(),
    ensureTradeseaPaidCycleAnchorReset: vi.fn(),
    initializeWealthchartsRequestRiskReset: vi.fn(),
    ensureWealthchartsPaidRiskReset: vi.fn(),
  }
})

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady: mocks.assertPayoutMoneyAuthoritySchemaReady,
  getPayoutRequestById: mocks.getPayoutRequestById,
  getPayoutDispatchPaymentAmounts: mocks.getDispatchPaymentAmounts,
  recordPayoutEvent: mocks.recordPayoutEvent,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/email', () => ({
  sendPayoutPaidEmail: mocks.sendPayoutPaidEmail,
  sendPayoutProcessingEmail: mocks.sendPayoutProcessingEmail,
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
vi.mock('@/lib/tradesea-payout-cycle-reset', () => ({
  ensureTradeseaPaidCycleAnchorReset: mocks.ensureTradeseaPaidCycleAnchorReset,
}))
vi.mock('@/lib/wealthcharts-payout-risk-reset', () => ({
  initializeWealthchartsRequestRiskReset: mocks.initializeWealthchartsRequestRiskReset,
  ensureWealthchartsPaidRiskReset: mocks.ensureWealthchartsPaidRiskReset,
}))

import { POST } from '@/app/api/admin/payouts/wise-callback/route'

function callbackRequest(): any {
  return {
    headers: new Headers({ authorization: 'Bearer bot-secret' }),
    json: async () => ({
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-1',
      stage: 'paid',
      wiseTransferId: 'transfer-1',
      wiseSendStatus: 'outgoing_payment_sent',
    }),
  }
}

function paidResult(paidGuardPassed: boolean) {
  return {
    rows: [{
      previous_status: 'approved',
      ai_eval_reason_code: null,
      user_id: 'user-1',
      amount: 500,
      account_id: 'account-1',
      paid_guard_passed: paidGuardPassed,
    }],
    rowCount: 1,
  }
}

describe('trader Wise paid callback projection guard', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.assertPayoutMoneyAuthoritySchemaReady.mockResolvedValue(undefined)
    mocks.getPayoutRequestById.mockResolvedValue(null)
    mocks.getDispatchPaymentAmounts.mockResolvedValue(null)
    mocks.claimStageEmail.mockResolvedValue(false)
    mocks.ensureTradeseaPaidCycleAnchorReset.mockResolvedValue(undefined)
    mocks.initializeWealthchartsRequestRiskReset.mockResolvedValue(false)
    mocks.ensureWealthchartsPaidRiskReset.mockResolvedValue(undefined)
    mocks.logClaudeEvent.mockResolvedValue(undefined)
  })

  it('keeps the paid write guarded by the Wise rail, every Mercury artifact, and the flat raw owner email', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/payouts/wise-callback/route.ts'),
      'utf8',
    )

    expect(source).toContain("payout.payment_method = 'wise'")
    for (const column of [
      'mercury_recipient_id',
      'mercury_transaction_id',
      'mercury_status',
      'mercury_request_id',
      'mercury_execution_attempt_id',
      'mercury_send_status',
      'mercury_send_proposed_at',
      'mercury_last_polled_at',
      'mercury_send_terminal_at',
      'mercury_send_failure_reason',
    ]) {
      expect(source).toContain(`payout.${column} IS NULL`)
    }
    expect(source).toContain("jsonb_typeof(payout.payment_details->'email') = 'string'")
    expect(source).toContain("LOWER(BTRIM(payout.payment_details->>'email'))")
    expect(source).toContain('= LOWER(BTRIM(payout_owner.email))')
    expect(source).toContain('payout_owner.email_verified IS TRUE')
    expect(source).toContain('FOR UPDATE OF payout, payout_owner')
    expect(source).toContain("WHEN owned.paid_guard_passed THEN 'paid'")
    expect(source).toContain('WHEN owned.paid_guard_passed THEN COALESCE(pr.paid_at, NOW())')
  })

  it('records terminal provider evidence but returns a stable refusal without paid side effects when the guard fails', async () => {
    mocks.sqlQuery.mockResolvedValue(paidResult(false))

    const response = await POST(callbackRequest())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'wise_paid_projection_guard_refused',
    })
    const [statement, params] = mocks.sqlQuery.mock.calls[0]
    const query = String(statement)
    expect(query).toContain("wise_send_status = 'outgoing_payment_sent'")
    expect(query).toContain("WHEN owned.paid_guard_passed THEN 'paid'")
    expect(query).toContain('ELSE pr.status')
    expect(params).toEqual(['payout-1', 'transfer-1', 'attempt-1'])
    expect(mocks.claimStageEmail).not.toHaveBeenCalled()
    expect(mocks.ensureTradeseaPaidCycleAnchorReset).not.toHaveBeenCalled()
    expect(mocks.ensureWealthchartsPaidRiskReset).not.toHaveBeenCalled()
    expect(mocks.sendPayoutPaidEmail).not.toHaveBeenCalled()
    expect(mocks.recordPayoutTransition).not.toHaveBeenCalled()
    expect(mocks.logClaudeEvent).not.toHaveBeenCalled()
  })

  it('continues the normal paid path only when the SQL guard passes', async () => {
    mocks.sqlQuery.mockResolvedValue(paidResult(true))

    const response = await POST(callbackRequest())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: true })
    expect(mocks.ensureTradeseaPaidCycleAnchorReset).toHaveBeenCalledWith('payout-1')
    expect(mocks.initializeWealthchartsRequestRiskReset).toHaveBeenCalledWith('payout-1')
    expect(mocks.ensureWealthchartsPaidRiskReset).toHaveBeenCalledWith('payout-1')
    expect(mocks.claimStageEmail).toHaveBeenCalledWith('payout-1', 'paid')
    expect(mocks.logClaudeEvent).toHaveBeenCalledWith(expect.objectContaining({
      surface: 'wise_callback',
      data: expect.objectContaining({ stage: 'paid', payoutRequestId: 'payout-1' }),
    }))
  })
})
