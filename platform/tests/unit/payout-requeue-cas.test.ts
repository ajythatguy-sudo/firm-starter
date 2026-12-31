import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ query: vi.fn() }))

vi.mock('@vercel/postgres', () => ({
  sql: Object.assign(vi.fn(), { query: mocks.query }),
}))
vi.mock('@/lib/payout-write-db', () => ({
  payoutReadWriteQuery: mocks.query,
}))

import {
  MANUAL_PAYOUT_EVAL_CLAIM_AVAILABILITY_SQL,
  PAYOUT_AI_EVAL_RESULT_WRITE_GUARD_SQL,
  requeuePayoutAiEval,
  STUCK_CONFIRMED_FRAUD_EVALS_SQL,
} from '@/lib/db'

describe('manual evaluator claim recovery', () => {
  it('reclaims only a running evaluator old enough to be dead', () => {
    expect(MANUAL_PAYOUT_EVAL_CLAIM_AVAILABILITY_SQL)
      .toContain("ai_eval_status IS DISTINCT FROM 'running'")
    expect(MANUAL_PAYOUT_EVAL_CLAIM_AVAILABILITY_SQL)
      .toContain("updated_at < NOW() - INTERVAL '8 minutes'")
  })
})

describe('payout evaluator requeue compare-and-set', () => {
  beforeEach(() => mocks.query.mockReset())

  it('guards fraud and both payout rails in the same update', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{
        previous_status: 'rejected',
        previous_reason_code: 'fraud_confirmed',
        user_id: 'user-1',
        amount: '1000',
      }],
    })

    await expect(requeuePayoutAiEval('payout-1', {
      allowConfirmedFraudAppeal: true,
    })).resolves.toMatchObject({
      requeued: true,
      previousStatus: 'rejected',
      previousReasonCode: 'fraud_confirmed',
      amount: 1000,
    })

    const [statement, params] = mocks.query.mock.calls[0]
    expect(statement).toContain("ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(statement).toContain('mercury_transaction_id IS NULL')
    expect(statement).toContain('mercury_request_id IS NULL')
    expect(statement).toContain('mercury_execution_attempt_id IS NULL')
    expect(statement).toContain("mercury_send_status = 'failed'")
    expect(statement).toContain('mercury_execution_attempt_id IS NOT NULL')
    expect(statement).toContain("mercury_send_status IN ('rejected', 'cancelled')")
    expect(statement).toContain('wise_transfer_id IS NULL')
    expect(statement).toContain('wise_execution_attempt_id IS NULL')
    expect(statement).toContain("wise_send_status = 'failed'")
    expect(statement).toContain('wise_execution_attempt_id IS NOT NULL')
    expect(statement).toContain("wise_send_status IN ('cancelled', 'funds_refunded')")
    expect(statement).toContain('FOR UPDATE')
    expect(statement).toContain("fraud_denial_email_status IS DISTINCT FROM 'sending'")
    expect(statement).toContain('fraud_denial_email_status = CASE')
    expect(statement).not.toMatch(/fraud_denial_email_generation\s*=/)

    expect(params).toEqual(['payout-1', true, false])
    expect(statement).toContain("COALESCE(ai_eval_evidence->'run'->>'mode', '') = 'persist_only'")
  })

  it('fails closed when a concurrent v2 handoff owns the rail', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [{
          ai_eval_reason_code: null,
          mercury_transaction_id: null,
          mercury_request_id: null,
          mercury_send_status: 'proposing_v2',
          wise_transfer_id: null,
          wise_send_status: null,
        }],
      })

    await expect(requeuePayoutAiEval('payout-2', {
      allowConfirmedFraudAppeal: true,
    })).resolves.toEqual({ requeued: false, reason: 'payment_rail_in_flight' })
  })

  it('does not let a machine credential clear confirmed fraud', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [{
          ai_eval_reason_code: 'fraud_confirmed',
          mercury_transaction_id: null,
          mercury_request_id: null,
          mercury_send_status: null,
          wise_transfer_id: null,
          wise_send_status: null,
        }],
      })

    await expect(requeuePayoutAiEval('payout-3')).resolves.toEqual({
      requeued: false,
      reason: 'confirmed_fraud_admin_required',
    })
  })

  it('refuses an appeal while a fraud-denial email worker owns the active lease', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [{
          ai_eval_reason_code: 'fraud_confirmed',
          fraud_denial_email_status: 'sending',
          mercury_transaction_id: null,
          mercury_request_id: null,
          mercury_execution_attempt_id: null,
          mercury_send_status: null,
          wise_transfer_id: null,
          wise_execution_attempt_id: null,
          wise_send_status: null,
        }],
      })

    await expect(requeuePayoutAiEval('payout-lease', {
      allowConfirmedFraudAppeal: true,
    })).resolves.toEqual({
      requeued: false,
      reason: 'fraud_denial_email_in_flight',
    })
  })
})

describe('confirmed-fraud crash recovery query', () => {
  it('repairs rejected typed rows whose denial-email outbox was never created', () => {
    expect(STUCK_CONFIRMED_FRAUD_EVALS_SQL).toContain("status = 'rejected'")
    expect(STUCK_CONFIRMED_FRAUD_EVALS_SQL).toContain('fraud_denial_email_status')
    expect(STUCK_CONFIRMED_FRAUD_EVALS_SQL).toContain("NOT IN ('pending', 'sending', 'failed', 'sent')")
  })

  it('never selects live (unrejected) payouts off a bare typed verdict', () => {
    expect(STUCK_CONFIRMED_FRAUD_EVALS_SQL).not.toContain("'pending', 'pending_review', 'awaiting_kyc', 'approved'")
    expect(STUCK_CONFIRMED_FRAUD_EVALS_SQL).not.toContain('mercury_send_status')
    expect(STUCK_CONFIRMED_FRAUD_EVALS_SQL).not.toContain('proposing_v2')
  })
})

describe('sticky confirmed-fraud evaluator write guard', () => {
  it('uses NULL-safe PostgreSQL semantics for an ordinary first result', () => {
    expect(PAYOUT_AI_EVAL_RESULT_WRITE_GUARD_SQL)
      .toContain("ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(PAYOUT_AI_EVAL_RESULT_WRITE_GUARD_SQL)
      .toContain("COALESCE($3::varchar, '') = 'fraud_confirmed'")
    expect(PAYOUT_AI_EVAL_RESULT_WRITE_GUARD_SQL).not.toContain('NOT (')
  })
})
