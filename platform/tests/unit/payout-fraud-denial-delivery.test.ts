import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  sendPayoutFraudDeniedEmail: vi.fn(),
  sendAdminPayoutAutoActionEmail: vi.fn(),
  postEscalationAlert: vi.fn(),
  postPayoutAutoDenyAlert: vi.fn(),
  postPayoutAutoApproveAlert: vi.fn(),
  logClaudeEvent: vi.fn(),
  recordPayoutTransition: vi.fn(),
  claimStageEmail: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/payout-write-db', () => ({
  payoutReadWriteQuery: mocks.query,
}))
vi.mock('@/lib/db', () => ({
  setPayoutAiEvalResult: vi.fn(),
  setPayoutAiEvalFailure: vi.fn(),
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  getAccountsByUserId: vi.fn(),
  getComplianceStrikeStats: vi.fn(),
  recordComplianceWarning: vi.fn(),
  userHasChargebackOrFraudFlag: vi.fn(),
  parkPayoutForReview: vi.fn(),

  mintConfirmedFraudActionCommand: vi.fn().mockResolvedValue(true),
  markPendingFraudCommandAppliedForPayout: vi.fn().mockResolvedValue(undefined),
  markPayoutActionCommandApplied: vi.fn().mockResolvedValue(undefined),
  markPayoutActionCommandSuperseded: vi.fn().mockResolvedValue(undefined),
  recordPayoutActionCommandError: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/email', () => ({
  sendAdminPayoutAutoActionEmail: mocks.sendAdminPayoutAutoActionEmail,
  sendPayoutApprovedEmail: vi.fn(),
  sendPayoutFraudDeniedEmail: mocks.sendPayoutFraudDeniedEmail,
  sendPayoutRejectedEmail: vi.fn(),
}))
vi.mock('@/lib/discord-bot-client', () => ({
  postEscalationAlert: mocks.postEscalationAlert,
  postPayoutAutoDenyAlert: mocks.postPayoutAutoDenyAlert,
  postPayoutAutoApproveAlert: mocks.postPayoutAutoApproveAlert,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/payoutEvents', () => ({
  recordPayoutTransition: mocks.recordPayoutTransition,
  claimStageEmail: mocks.claimStageEmail,
}))

import {
  applyStoredVerdict,
  deliverConfirmedFraudDenialEmail,
  escalateConfirmedFraudRailConflict,
  finalizeConfirmedFraudDenial,
  recoverConfirmedFraudRailConflictEscalations,
  repairRejectedConfirmedFraudOutbox,
  retryPendingConfirmedFraudDenialEmails,
} from '@/lib/payout-ai-pipeline'
import { buildPayoutVerdictBinding } from '@/lib/payout-verdict-binding'
import { PAYOUT_EVALUATOR_REVISION } from '@/lib/payout-evaluator-revision'

const REQUEST_CREATED_AT = '2026-07-20T00:00:00.000Z'
const EVAL_GENERATION = 2

function fraudDenialEvidence(evalGeneration: number) {
  const binding = buildPayoutVerdictBinding({
    payoutId: 'payout-fraud-1',
    userId: 'user-1',
    accountId: 'account-1',
    requestCreatedAt: REQUEST_CREATED_AT,
    evalGeneration,
    evaluatorRevision: PAYOUT_EVALUATOR_REVISION,
    provider: 'wealthcharts',
    decision: 'DENY',
    reasonCode: 'fraud_confirmed',
    failedRules: ['fraud_confirmed'],
  })

  expect(binding).not.toBeNull()
  return binding
}

const payout = {
  id: 'payout-fraud-1',
  userId: 'user-1',
  accountId: 'account-1',
  provider: 'wealthcharts',
  amount: 1_250,
  status: 'rejected',
  createdAt: REQUEST_CREATED_AT,
  aiEvalGeneration: EVAL_GENERATION,
  aiEvalReasonCode: 'fraud_confirmed',
  aiEvalEvidence: fraudDenialEvidence(EVAL_GENERATION),
  tradeDataSnapshot: {
    provider: 'wealthcharts',
    accountId: 'WC-123',
  },
} as any

function denialBindingRead(statement: string): { rowCount: number; rows: any[] } | null {
  if (!statement.includes('LEFT JOIN accounts a ON a.id = pr.account_id')) return null
  return {
    rowCount: 1,
    rows: [{
      account_id: 'account-1',
      user_id: 'user-1',
      created_at: REQUEST_CREATED_AT,
      payout_provider: 'wealthcharts',
      trade_data_snapshot: { provider: 'wealthcharts', accountId: 'WC-123' },
      account_provider: 'wealthcharts',
      external_account_id: 'WC-123',
      volumetrica_account_id: null,
    }],
  }
}

type QueueState = 'pending' | 'sending' | 'failed' | 'sent'

function installQueueDatabase(initialState: QueueState) {
  let state = initialState
  const claims: string[] = []

  mocks.query.mockImplementation(async (statement: string) => {
    const binding = denialBindingRead(statement)
    if (binding) return binding
    if (statement.includes("SET fraud_denial_email_status = 'sending'")) {
      claims.push(state)
      if (state !== 'pending' && state !== 'failed') {
        return { rowCount: 0, rows: [] }
      }
      state = 'sending'
      return { rowCount: 1, rows: [{ id: payout.id, fraud_denial_email_generation: 2 }] }
    }
    if (statement.includes("SET fraud_denial_email_status = 'sent'")) {
      if (state === 'sending') state = 'sent'
      return { rowCount: 1, rows: [] }
    }
    if (statement.includes("SET fraud_denial_email_status = 'failed'")) {
      if (state === 'sending') state = 'failed'
      return { rowCount: 1, rows: [] }
    }
    throw new Error(`Unexpected query in fraud-email delivery test: ${statement}`)
  })

  return {
    claims,
    state: () => state,
  }
}

describe('confirmed-fraud denial email durable delivery', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.getUserById.mockReset().mockResolvedValue({
      id: 'user-1',
      name: 'Trader',
      email: 'trader@example.com',
    })
    mocks.getAccountById.mockReset().mockResolvedValue({
      id: 'account-1',
      provider: 'wealthcharts',
      externalAccountId: 'WC-123',
    })
    mocks.sendPayoutFraudDeniedEmail.mockReset().mockResolvedValue({ success: true })
    mocks.sendAdminPayoutAutoActionEmail.mockReset().mockResolvedValue({ success: true })
    mocks.postEscalationAlert.mockReset().mockResolvedValue({ ok: true })
    mocks.postPayoutAutoDenyAlert.mockReset().mockResolvedValue({ ok: true })
    mocks.postPayoutAutoApproveAlert.mockReset().mockResolvedValue({ ok: true })
    mocks.logClaudeEvent.mockReset().mockResolvedValue(undefined)
    mocks.recordPayoutTransition.mockReset().mockResolvedValue(undefined)
    mocks.claimStageEmail.mockReset().mockResolvedValue(true)
  })

  it('allows only one concurrent worker to claim and send the queued email', async () => {
    const queue = installQueueDatabase('pending')

    const results = await Promise.all([
      deliverConfirmedFraudDenialEmail(payout),
      deliverConfirmedFraudDenialEmail(payout),
    ])

    expect(results.sort()).toEqual(['sent', 'skipped'])
    expect(mocks.sendPayoutFraudDeniedEmail).toHaveBeenCalledTimes(1)
    expect(mocks.sendPayoutFraudDeniedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ generation: 2 }),
    )
    expect(queue.claims).toEqual(['pending', 'sending'])
    expect(queue.state()).toBe('sent')
    const sentWrite = mocks.query.mock.calls.find(([statement]) =>
      String(statement).includes("SET fraud_denial_email_status = 'sent'"),
    )
    expect(sentWrite?.[0]).toContain('fraud_denial_email_generation = $2')
    expect(sentWrite?.[1]).toEqual([payout.id, 2])
  })

  it('marks a failed delivery retryable and succeeds on the next claim', async () => {
    const queue = installQueueDatabase('pending')
    mocks.sendPayoutFraudDeniedEmail
      .mockResolvedValueOnce({ success: false, error: 'temporary provider failure' })
      .mockResolvedValueOnce({ success: true })

    await expect(deliverConfirmedFraudDenialEmail(payout)).resolves.toBe('failed')
    expect(queue.state()).toBe('failed')

    await expect(deliverConfirmedFraudDenialEmail(payout)).resolves.toBe('sent')
    expect(queue.state()).toBe('sent')
    expect(queue.claims).toEqual(['pending', 'failed'])
    expect(mocks.sendPayoutFraudDeniedEmail).toHaveBeenCalledTimes(2)

    const failedWrite = mocks.query.mock.calls.find(([statement]) =>
      String(statement).includes("SET fraud_denial_email_status = 'failed'"),
    )
    expect(failedWrite?.[1]).toEqual([payout.id, 'temporary provider failure', 2])
  })

  it('finds a legacy generation-zero row and promotes it atomically when claiming', async () => {
    let retryRead = ''
    let claimWrite = ''
    mocks.query.mockImplementation(async (statement: string, params?: unknown[]) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes('SELECT *') && statement.includes("fraud_denial_email_status IN ('pending', 'failed')")) {
        retryRead = statement
        expect(params).toEqual([20])
        return {
          rowCount: 1,
          rows: [{
            id: payout.id,
            user_id: payout.userId,
            account_id: payout.accountId,
            user_id: payout.userId,
            provider: payout.provider,
            amount: String(payout.amount),
            status: 'rejected',
            payment_method: null,
            trade_data_snapshot: payout.tradeDataSnapshot,
            created_at: REQUEST_CREATED_AT,
            ai_eval_reason_code: 'fraud_confirmed',
            ai_eval_generation: EVAL_GENERATION,
            ai_eval_evidence: payout.aiEvalEvidence,
            fraud_denial_email_status: 'pending',
            fraud_denial_email_generation: 0,
          }],
        }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sending'")) {
        claimWrite = statement
        expect(params).toEqual([payout.id])
        return {
          rowCount: 1,
          rows: [{ id: payout.id, fraud_denial_email_generation: 1 }],
        }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sent'")) {
        expect(params).toEqual([payout.id, 1])
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected query in legacy generation retry test: ${statement}`)
    })

    await expect(retryPendingConfirmedFraudDenialEmails()).resolves.toEqual({
      attempted: 1,
      sent: 1,
      failed: 0,
      skipped: 0,
    })
    expect(retryRead).not.toContain('fraud_denial_email_generation')
    expect(claimWrite).toContain('WHEN COALESCE(fraud_denial_email_generation, 0) <= 0 THEN 1')
    expect(mocks.sendPayoutFraudDeniedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ generation: 1 }),
    )
  })
})

describe('confirmed-fraud denial finalization races', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.getUserById.mockReset().mockResolvedValue({
      id: 'user-1',
      name: 'Trader',
      email: 'trader@example.com',
    })
    mocks.getAccountById.mockReset().mockResolvedValue({
      id: 'account-1',
      provider: 'wealthcharts',
      externalAccountId: 'WC-123',
    })
    mocks.sendPayoutFraudDeniedEmail.mockReset().mockResolvedValue({ success: true })
    mocks.sendAdminPayoutAutoActionEmail.mockReset().mockResolvedValue({ success: true })
    mocks.postEscalationAlert.mockReset().mockResolvedValue({ ok: true })
    mocks.postPayoutAutoDenyAlert.mockReset().mockResolvedValue({ ok: true })
    mocks.logClaudeEvent.mockReset().mockResolvedValue(undefined)
    mocks.recordPayoutTransition.mockReset().mockResolvedValue(undefined)
    mocks.claimStageEmail.mockReset().mockResolvedValue(true)
  })

  const finalize = (payoutInput = payout) => finalizeConfirmedFraudDenial({
    payout: payoutInput,
    internalReason: 'Confirmed shared payout destination.',
    customerMessage: 'Server-owned customer message.',
  })

  it('does not relabel an unrelated generic rejection as confirmed fraud', async () => {
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes("SET status = 'rejected'")) return { rowCount: 0, rows: [] }
      if (statement.includes('SELECT status, ai_eval_reason_code, fraud_denial_email_status')) {
        return {
          rowCount: 1,
          rows: [{
            status: 'rejected',
            ai_eval_reason_code: null,
            fraud_denial_email_status: null,
          }],
        }
      }
      throw new Error(`Unexpected query in generic-rejection test: ${statement}`)
    })

    await expect(finalize()).resolves.toBe(false)
    expect(mocks.sendPayoutFraudDeniedEmail).not.toHaveBeenCalled()
    expect(mocks.query.mock.calls.some(([statement]) =>
      String(statement).includes("SET fraud_denial_email_status = 'pending'"),
    )).toBe(false)
  })

  it('safely enqueues and delivers an existing rejection with persisted confirmed-fraud typing', async () => {
    let outboxState: QueueState | null = null
    let generation = 0
    mocks.query.mockImplementation(async (statement: string, params?: unknown[]) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes("SET status = 'rejected'")) return { rowCount: 0, rows: [] }
      if (statement.includes('SELECT status, ai_eval_reason_code, fraud_denial_email_status')) {
        return {
          rowCount: 1,
          rows: [{
            status: 'rejected',
            ai_eval_reason_code: 'fraud_confirmed',
            fraud_denial_email_status: outboxState,
            fraud_denial_email_generation: generation,
          }],
        }
      }
      if (statement.includes("SET fraud_denial_email_status = 'pending'")) {
        expect(params).toEqual([payout.id, 'fraud_confirmed'])
        outboxState = 'pending'
        generation++
        return { rowCount: 1, rows: [{ id: payout.id }] }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sending'")) {
        expect(outboxState).toBe('pending')
        outboxState = 'sending'
        return {
          rowCount: 1,
          rows: [{ id: payout.id, fraud_denial_email_generation: generation }],
        }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sent'")) {
        outboxState = 'sent'
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected query in typed-rejection test: ${statement}`)
    })

    await expect(finalize()).resolves.toBe(true)
    expect(outboxState).toBe('sent')
    expect(mocks.sendPayoutFraudDeniedEmail).toHaveBeenCalledTimes(1)
  })

  it('refuses to apply a bare stored confirmed-fraud verdict (evidence, not authority)', async () => {
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      throw new Error(`applyStoredVerdict must not touch the DB for a typed fraud verdict: ${statement}`)
    })
    await expect(applyStoredVerdict({
      ...payout,
      status: 'pending',
      aiEvalDecision: 'DENY',
      aiEvalReasonCode: 'fraud_confirmed',
      aiEvalReasoning: 'Confirmed fraud evidence.',
    } as any, 'https://example.test')).resolves.toMatchObject({ outcome: 'skipped' })
    expect(mocks.sendPayoutFraudDeniedEmail).not.toHaveBeenCalled()
  })

  it('repairRejectedConfirmedFraudOutbox seeds the missing outbox and delivers', async () => {
    let outboxState: QueueState | null = null
    let generation = 0
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes("SET fraud_denial_email_status = 'pending'")) {
        outboxState = 'pending'
        generation++
        return { rowCount: 1, rows: [{ id: payout.id }] }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sending'")) {
        outboxState = 'sending'
        return {
          rowCount: 1,
          rows: [{ id: payout.id, fraud_denial_email_generation: generation }],
        }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sent'")) {
        outboxState = 'sent'
        return { rowCount: 1, rows: [] }
      }
      return { rowCount: 0, rows: [] }
    })

    await expect(repairRejectedConfirmedFraudOutbox({
      ...payout,
      status: 'rejected',
      aiEvalDecision: 'DENY',
      aiEvalReasonCode: 'fraud_confirmed',
      aiEvalReasoning: 'Confirmed fraud evidence.',
      fraudDenialEmailStatus: null,
      fraudDenialEmailGeneration: 0,
    } as any)).resolves.toBe(true)
    expect(outboxState).toBe('sent')
    expect(mocks.sendPayoutFraudDeniedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ generation: 1 }),
    )
  })

  it('durably escalates a claimed-rail conflict once across concurrent recovery attempts', async () => {
    const approvedPayout = { ...payout, status: 'approved' } as any
    let marked = false
    let adminClaimed = false
    let discordClaimed = false
    let adminSent = false
    let discordSent = false
    mocks.query.mockImplementation(async (statement: string, params?: unknown[]) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes("SET status = 'rejected'")) return { rowCount: 0, rows: [] }
      if (statement.includes('SELECT status, ai_eval_reason_code, fraud_denial_email_status')) {
        return {
          rowCount: 1,
          rows: [{
            status: 'approved',
            ai_eval_reason_code: 'fraud_confirmed',
            fraud_denial_email_status: null,
          }],
        }
      }
      if (statement.includes('SET admin_notes = CASE')) {
        marked = true
        expect(String(params?.[1])).toContain('[URGENT-CONFIRMED-FRAUD-RAIL-CONFLICT]')
        return {
          rowCount: 1,
          rows: [{
            status: 'approved',
            mercury_request_id: 'present-but-never-exposed',
            mercury_transaction_id: null,
            mercury_send_status: 'pendingApproval',
            wise_transfer_id: null,
            wise_send_status: null,
            fraud_rail_admin_notified_at: adminSent ? new Date() : null,
            fraud_rail_discord_notified_at: discordSent ? new Date() : null,
          }],
        }
      }
      if (statement.includes('SET fraud_rail_admin_claimed_at = NOW()')) {
        if (adminSent || adminClaimed) return { rowCount: 0, rows: [] }
        adminClaimed = true
        return { rowCount: 1, rows: [{ id: payout.id }] }
      }
      if (statement.includes('SET fraud_rail_discord_claimed_at = NOW()')) {
        if (discordSent || discordClaimed) return { rowCount: 0, rows: [] }
        discordClaimed = true
        return { rowCount: 1, rows: [{ id: payout.id }] }
      }
      if (statement.includes('SET fraud_rail_admin_notified_at = NOW()')) {
        adminSent = true
        adminClaimed = false
        return { rowCount: 1, rows: [] }
      }
      if (statement.includes('SET fraud_rail_discord_notified_at = NOW()')) {
        discordSent = true
        discordClaimed = false
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected query in rail-conflict test: ${statement}`)
    })

    await expect(finalize(approvedPayout)).resolves.toBe(false)
    await expect(finalize(approvedPayout)).resolves.toBe(false)

    expect(mocks.sendAdminPayoutAutoActionEmail).toHaveBeenCalledTimes(1)
    expect(mocks.postEscalationAlert).toHaveBeenCalledTimes(1)
    expect(mocks.logClaudeEvent).toHaveBeenCalledTimes(1)
    expect(mocks.postPayoutAutoDenyAlert).not.toHaveBeenCalled()
    const discordSummary = mocks.postEscalationAlert.mock.calls[0]?.[0]?.summary
    expect(discordSummary).toContain('Stop or recover the payment immediately')
    expect(discordSummary).not.toContain('present-but-never-exposed')
    expect(marked).toBe(true)
    expect(adminSent).toBe(true)
    expect(discordSent).toBe(true)
    expect(mocks.sendAdminPayoutAutoActionEmail.mock.calls[0]?.[0]?.idempotencyKey)
      .toBe(`payout-fraud-rail-conflict-admin/${payout.id}`)
  })

  it('retries only the failed rail-conflict notification channel', async () => {
    const approvedPayout = { ...payout, status: 'approved' } as any
    let adminClaimed = false
    let discordClaimed = false
    let adminSent = false
    let discordSent = false
    mocks.sendAdminPayoutAutoActionEmail
      .mockResolvedValueOnce({ success: false, error: 'temporary mail failure' })
      .mockResolvedValueOnce({ success: true })
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes('SET admin_notes = CASE')) {
        return {
          rowCount: 1,
          rows: [{
            status: 'approved',
            mercury_request_id: 'request-1',
            mercury_transaction_id: null,
            mercury_send_status: 'pendingApproval',
            wise_transfer_id: null,
            wise_send_status: null,
            fraud_rail_admin_notified_at: adminSent ? new Date() : null,
            fraud_rail_discord_notified_at: discordSent ? new Date() : null,
          }],
        }
      }
      if (statement.includes('SET fraud_rail_admin_claimed_at = NOW()')) {
        if (adminSent || adminClaimed) return { rowCount: 0, rows: [] }
        adminClaimed = true
        return { rowCount: 1, rows: [{ id: payout.id }] }
      }
      if (statement.includes('SET fraud_rail_discord_claimed_at = NOW()')) {
        if (discordSent || discordClaimed) return { rowCount: 0, rows: [] }
        discordClaimed = true
        return { rowCount: 1, rows: [{ id: payout.id }] }
      }
      if (statement.includes('SET fraud_rail_admin_notified_at = NOW()')) {
        adminSent = true
        adminClaimed = false
        return { rowCount: 1, rows: [] }
      }
      if (statement.includes('SET fraud_rail_discord_notified_at = NOW()')) {
        discordSent = true
        discordClaimed = false
        return { rowCount: 1, rows: [] }
      }
      if (statement.includes('SET fraud_rail_admin_claimed_at = NULL')) {
        adminClaimed = false
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected query in rail-conflict retry test: ${statement}`)
    })

    await expect(escalateConfirmedFraudRailConflict({
      payout: approvedPayout,
      internalReason: 'Confirmed fraud evidence.',
    })).resolves.toMatchObject({ outcome: 'escalated', adminNotified: false, discordNotified: true })
    await expect(escalateConfirmedFraudRailConflict({
      payout: approvedPayout,
      internalReason: 'Confirmed fraud evidence.',
    })).resolves.toMatchObject({ outcome: 'escalated', adminNotified: true, discordNotified: true })

    expect(mocks.sendAdminPayoutAutoActionEmail).toHaveBeenCalledTimes(2)
    expect(mocks.postEscalationAlert).toHaveBeenCalledTimes(1)
    expect(adminSent).toBe(true)
    expect(discordSent).toBe(true)
  })

  it('reports active rail conflicts and retries both channels for marker-only rows', async () => {
    let adminClaimed = false
    let discordClaimed = false
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes('SELECT COUNT(*)::int AS n')) {
        return { rowCount: 1, rows: [{ n: 2 }] }
      }
      if (statement.includes('SELECT *') && statement.includes("ai_eval_reason_code = 'fraud_confirmed'")) {
        return {
          rowCount: 1,
          rows: [{
            id: 'payout-cron-1',
            user_id: 'user-1',
            account_id: 'account-1',
            user_id: 'user-1',
            provider: 'wealthcharts',
            amount: '1250',
            status: 'approved',
            ai_eval_reason_code: null,
            admin_notes: '[URGENT-CONFIRMED-FRAUD-RAIL-CONFLICT] persisted marker',
            ai_eval_reasoning: null,
            mercury_request_id: 'request-1',
            mercury_send_status: 'pendingApproval',
          }],
        }
      }
      if (statement.includes('SET admin_notes = CASE')) {
        return {
          rowCount: 1,
          rows: [{
            status: 'approved',
            mercury_request_id: 'request-1',
            mercury_transaction_id: null,
            mercury_send_status: 'pendingApproval',
            wise_transfer_id: null,
            wise_send_status: null,
            fraud_rail_admin_notified_at: null,
            fraud_rail_discord_notified_at: null,
          }],
        }
      }
      if (statement.includes('SET fraud_rail_admin_claimed_at = NOW()')) {
        if (adminClaimed) return { rowCount: 0, rows: [] }
        adminClaimed = true
        return { rowCount: 1, rows: [{ id: 'payout-cron-1' }] }
      }
      if (statement.includes('SET fraud_rail_discord_claimed_at = NOW()')) {
        if (discordClaimed) return { rowCount: 0, rows: [] }
        discordClaimed = true
        return { rowCount: 1, rows: [{ id: 'payout-cron-1' }] }
      }
      if (statement.includes('SET fraud_rail_admin_notified_at = NOW()')
          || statement.includes('SET fraud_rail_discord_notified_at = NOW()')) {
        return { rowCount: 1, rows: [] }
      }
      throw new Error(`Unexpected query in cron rail-conflict test: ${statement}`)
    })

    await expect(recoverConfirmedFraudRailConflictEscalations(20)).resolves.toEqual({
      active: 2,
      attempted: 1,
      escalated: 1,
      adminNotificationFailures: 0,
      discordNotificationFailures: 0,
    })
    expect(mocks.sendAdminPayoutAutoActionEmail).toHaveBeenCalledTimes(1)
    expect(mocks.postEscalationAlert).toHaveBeenCalledTimes(1)
    const pendingRead = mocks.query.mock.calls.find(([statement]) =>
      String(statement).includes('SELECT *')
      && String(statement).includes("OR COALESCE(admin_notes, '') LIKE $1"),
    )
    expect(pendingRead?.[1]).toEqual(['%[URGENT-CONFIRMED-FRAUD-RAIL-CONFLICT]%', 20])
  })
})

import { applyConfirmedFraudActionCommand } from '@/lib/payout-ai-pipeline'
import * as dbMock from '@/lib/db'

describe('confirmed-fraud action-command consumer', () => {
  const command = {
    id: 7,
    payoutRequestId: payout.id,
    evalGeneration: 3,
    action: 'confirmed_fraud_finalize',
    status: 'pending',
    authorizedVia: 'admin_eval',
    authorizedBy: 'admin-1',
    internalReason: 'Confirmed fraud/integrity evidence.',
    customerMessage: 'Your payout was denied after a compliance review.',
    attempts: 1,
    createdAt: '2026-07-31T00:00:00Z',
  } as any

  const commandPayout = (overrides: Record<string, unknown> = {}) => ({
    ...payout,
    status: 'pending',
    aiEvalGeneration: 3,
    aiEvalStatus: 'complete',
    aiEvalDecision: 'DENY',
    aiEvalReasonCode: 'fraud_confirmed',
    aiEvalReasoning: 'Confirmed fraud/integrity evidence.',

    aiEvalEvidence: fraudDenialEvidence(3),
    ...overrides,
  }) as any

  beforeEach(() => {
    mocks.query.mockReset().mockResolvedValue({ rowCount: 0, rows: [] })
    mocks.getUserById.mockReset().mockResolvedValue({ id: 'user-1', name: 'Trader', email: 'trader@example.test' })
    mocks.getAccountById.mockReset().mockResolvedValue({ id: 'account-1' })
    mocks.sendPayoutFraudDeniedEmail.mockReset().mockResolvedValue({ success: true })
    mocks.sendAdminPayoutAutoActionEmail.mockReset().mockResolvedValue({ success: true })
    mocks.postPayoutAutoDenyAlert.mockReset().mockResolvedValue({ ok: true })
    mocks.postEscalationAlert.mockReset().mockResolvedValue({ ok: true })
    mocks.logClaudeEvent.mockReset().mockResolvedValue(undefined)
    mocks.recordPayoutTransition.mockReset().mockResolvedValue(undefined)
    mocks.claimStageEmail.mockReset().mockResolvedValue(true)
    vi.mocked(dbMock.markPayoutActionCommandSuperseded).mockClear()
    vi.mocked(dbMock.markPayoutActionCommandApplied).mockClear()
    vi.mocked(dbMock.recordPayoutActionCommandError).mockClear()
    vi.mocked(dbMock.markPendingFraudCommandAppliedForPayout).mockClear()
  })

  it('supersedes when the payout row is gone', async () => {
    await expect(applyConfirmedFraudActionCommand({ command, payout: null })).resolves.toBe('superseded')
    expect(dbMock.markPayoutActionCommandSuperseded).toHaveBeenCalledWith(7, expect.stringContaining('missing'))
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('supersedes when the eval generation advanced past the command', async () => {
    await expect(applyConfirmedFraudActionCommand({
      command, payout: commandPayout({ aiEvalGeneration: 4 }),
    })).resolves.toBe('superseded')
    expect(dbMock.markPayoutActionCommandSuperseded).toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('supersedes when the verdict was cleared by a requeue', async () => {
    await expect(applyConfirmedFraudActionCommand({
      command, payout: commandPayout({ aiEvalStatus: 'pending' }),
    })).resolves.toBe('superseded')
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('executes a command on a stored-APPROVE row (pre-pay-gate mint class)', async () => {
    let emailState: string | null = null
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes("SET status = 'rejected'")) {
        return { rowCount: 1, rows: [{ id: payout.id, user_id: 'user-1' }] }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sending'")) {
        emailState = 'sending'
        return { rowCount: 1, rows: [{ id: payout.id, fraud_denial_email_generation: 1 }] }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sent'")) {
        emailState = 'sent'
        return { rowCount: 1, rows: [] }
      }
      return { rowCount: 0, rows: [] }
    })
    await expect(applyConfirmedFraudActionCommand({
      command, payout: commandPayout({ aiEvalDecision: 'APPROVE', aiEvalReasonCode: null }),
    })).resolves.toBe('applied')
    expect(emailState).toBe('sent')
    expect(dbMock.markPayoutActionCommandApplied).toHaveBeenCalledWith(7)
  })

  it('supersedes an already-paid payout instead of retrying forever', async () => {
    await expect(applyConfirmedFraudActionCommand({
      command, payout: commandPayout({ status: 'paid' }),
    })).resolves.toBe('superseded')
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('applies a matching command through the guarded finalize', async () => {
    let emailState: string | null = null
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes("SET status = 'rejected'")) {
        return { rowCount: 1, rows: [{ id: payout.id, user_id: 'user-1' }] }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sending'")) {
        emailState = 'sending'
        return { rowCount: 1, rows: [{ id: payout.id, fraud_denial_email_generation: 1 }] }
      }
      if (statement.includes("SET fraud_denial_email_status = 'sent'")) {
        emailState = 'sent'
        return { rowCount: 1, rows: [] }
      }
      return { rowCount: 0, rows: [] }
    })
    await expect(applyConfirmedFraudActionCommand({
      command, payout: commandPayout(),
    })).resolves.toBe('applied')
    expect(emailState).toBe('sent')
    expect(dbMock.markPayoutActionCommandApplied).toHaveBeenCalledWith(7)
    expect(dbMock.markPendingFraudCommandAppliedForPayout).toHaveBeenCalledWith(payout.id)
    expect(mocks.sendPayoutFraudDeniedEmail).toHaveBeenCalledTimes(1)
  })

  it('leaves the command pending (retry) when the rejection CAS cannot land', async () => {
    mocks.query.mockImplementation(async (statement: string) => {
      const binding = denialBindingRead(statement)
      if (binding) return binding
      if (statement.includes("SET status = 'rejected'")) return { rowCount: 0, rows: [] }
      if (statement.includes('SELECT status, ai_eval_reason_code, fraud_denial_email_status')) {
        return { rowCount: 1, rows: [{ status: 'approved', ai_eval_reason_code: 'fraud_confirmed', fraud_denial_email_status: null, fraud_denial_email_generation: 0 }] }
      }
      return { rowCount: 0, rows: [] }
    })
    await expect(applyConfirmedFraudActionCommand({
      command, payout: commandPayout({ status: 'approved' }),
    })).resolves.toBe('retry')
    expect(dbMock.recordPayoutActionCommandError).toHaveBeenCalledWith(7, expect.any(String))
    expect(dbMock.markPayoutActionCommandApplied).not.toHaveBeenCalled()
    expect(mocks.sendPayoutFraudDeniedEmail).not.toHaveBeenCalled()
  })
})
