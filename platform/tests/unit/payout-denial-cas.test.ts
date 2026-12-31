import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  logClaudeEvent: vi.fn().mockResolvedValue(undefined),
  recordPayoutTransition: vi.fn().mockResolvedValue(undefined),
  claimStageEmail: vi.fn().mockResolvedValue(true),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/payout-write-db', () => ({
  payoutReadWriteQuery: mocks.query,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/payoutEvents', () => ({
  recordPayoutTransition: mocks.recordPayoutTransition,
  claimStageEmail: mocks.claimStageEmail,
}))

import { applyDeny } from '@/lib/payout-ai-pipeline'
import { PAYOUT_EVALUATOR_REVISION } from '@/lib/payout-evaluator-revision'
import { buildPayoutVerdictBinding } from '@/lib/payout-verdict-binding'

const requestCreatedAt = '2026-07-31T18:00:00.000Z'
const bindingRow = {
  account_id: 'account-1',
  user_id: 'user-1',
  created_at: requestCreatedAt,
  payout_provider: 'volumetrica',
  trade_data_snapshot: {
    provider: 'volumetrica',
    databaseAccountId: 'account-1',
  },
  account_provider: 'volumetrica',
  external_account_id: null,
  volumetrica_account_id: 'vol-1',
}

function denialEvidence(reasonCode = 'payout_cap_exceeded') {
  const fraud = reasonCode === 'fraud_confirmed'

  return buildPayoutVerdictBinding({
    payoutId: 'payout-1',
    userId: 'user-1',
    accountId: 'account-1',
    requestCreatedAt,
    evalGeneration: 7,
    evaluatorRevision: PAYOUT_EVALUATOR_REVISION,
    provider: 'volumetrica',
    decision: 'DENY',
    reasonCode,
    failedRules: fraud ? ['fraud_confirmed'] : ['payout_cap'],
  })
}

describe('payout denial compare-and-set', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.logClaudeEvent.mockClear()
    mocks.recordPayoutTransition.mockClear()
  })

  it('returns true and emits side-effect hooks only for the caller that changed the row', async () => {
    const evidence = denialEvidence()
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [bindingRow] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'payout-1' }] })

    await expect(applyDeny('payout-1', 'confirmed reason', {
      evalGeneration: 7,
      expectedDecisions: ['DENY'],
      reasonCode: 'payout_cap_exceeded',
      customerMessage: 'UNPROVEN extra rule accusation',
      denialEvidence: evidence,
    })).resolves.toBe(true)
    const [, params] = mocks.query.mock.calls[1]
    expect(params[7]).toContain('account-size payout cap')
    expect(params[7]).not.toContain('UNPROVEN')
    expect(mocks.recordPayoutTransition).toHaveBeenCalledTimes(1)
    expect(mocks.logClaudeEvent).toHaveBeenCalledTimes(1)
  })

  it('returns false and emits no transition/log when another caller already finalized it', async () => {
    const evidence = denialEvidence()
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [bindingRow] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })

    await expect(applyDeny('payout-1', 'confirmed reason', {
      evalGeneration: 7,
      expectedDecisions: ['DENY'],
      reasonCode: 'payout_cap_exceeded',
      denialEvidence: evidence,
    })).resolves.toBe(false)
    expect(mocks.recordPayoutTransition).not.toHaveBeenCalled()
    expect(mocks.logClaudeEvent).not.toHaveBeenCalled()
  })

  it('atomically queues the durable fraud email and distinguishes handoff from provider execution', async () => {
    const evidence = denialEvidence('fraud_confirmed')
    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [bindingRow] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'payout-1' }] })

    await expect(applyDeny('payout-1', 'server-owned fraud reason', {
      confirmedFraud: true,
      evalGeneration: 7,
      expectedDecisions: ['APPROVE', 'DENY'],
      reasonCode: 'fraud_confirmed',
      denialEvidence: evidence,
    })).resolves.toBe(true)

    const [statement, params] = mocks.query.mock.calls[1]
    expect(statement).toContain("ai_eval_reason_code = CASE WHEN $4::boolean THEN 'fraud_confirmed'")
    expect(statement).toContain("ai_eval_decision = 'DENY'")
    expect(statement).toContain("fraud_denial_email_status = CASE WHEN $4::boolean THEN 'pending'")
    expect(statement).toContain('COALESCE(fraud_denial_email_generation, 0) + 1')
    expect(statement).toContain("status IN ('pending', 'pending_review', 'awaiting_kyc', 'approved')")
    expect(statement).toContain("ai_eval_status = 'complete'")
    expect(statement).toContain('ai_eval_generation = $5')
    expect(statement).toContain("UPPER(COALESCE(pr.ai_eval_decision, '')) = ANY($6::text[])")
    expect(statement).toContain('pr.ai_eval_evidence = $9::jsonb')
    expect(statement).toContain('mercury_transaction_id IS NULL')
    expect(statement).toContain("mercury_send_status = 'failed'")
    expect(statement).toContain('mercury_request_id IS NULL')
    expect(statement).toContain('mercury_execution_attempt_id IS NULL')
    expect(statement).toContain("mercury_send_status IN ('rejected', 'cancelled')")
    expect(statement).toContain("wise_send_status = 'failed'")
    expect(statement).toContain('wise_transfer_id IS NULL')
    expect(statement).toContain('wise_execution_attempt_id IS NULL')
    expect(statement).toContain("wise_send_status IN ('cancelled', 'funds_refunded')")
    expect(statement).not.toContain('bounced_back')
    expect(statement).toContain("WHEN mercury_send_status = 'proposing_v2' THEN NULL")
    expect(statement).toContain("WHEN wise_send_status = 'proposing_v2' THEN NULL")
    expect(statement).not.toContain("WHEN mercury_send_status IN ('proposing_v2', 'failed') THEN NULL")
    expect(statement).not.toContain("WHEN wise_send_status IN ('proposing_v2', 'failed') THEN NULL")
    expect(statement).not.toContain("mercury_send_status = 'proposing'")
    expect(statement).not.toContain("wise_send_status = 'proposing'")
    expect(params[3]).toBe(true)
    expect(params[4]).toBe(7)
    expect(params[5]).toEqual(['APPROVE', 'DENY'])
  })
})
