import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.BOT_DATABASE_URL = 'postgres://bot:test@localhost/test'
  return {
    query: vi.fn(),
    clientQuery: vi.fn(),
    release: vi.fn(),
  }
})

vi.mock('pg', () => ({
  Pool: class {
    query(statement: string, params?: unknown[]) {
      return mocks.query(statement, params)
    }
    connect() {
      return Promise.resolve({
        query: mocks.clientQuery,
        release: mocks.release,
      })
    }
  },
}))

import {
  claimApprovedMercuryPayoutExecution,
  claimApprovedWisePayoutExecution,
  ensurePayoutExecutionColumns,
  getRecoverableMercuryPayoutExecutions,
  getRecoverableWisePayoutExecutions,
  getPayoutsToPoll,
  getWisePayoutsToPoll,
  insertMercuryAudit,
  insertWiseAudit,
  markMercuryPreExecutionFailed,
  markMercuryExecutionUncertain,
  markWisePreExecutionFailed,
  markWiseExecutionUncertain,
  persistMercuryPayoutAcceptance,
  persistWiseTransferAcceptance,
  redactProviderAuditPayload,
  withPayoutExecutionLease,
} from '../../services/discord-bot/src/db'

const TERMS_HASH = 'a'.repeat(64)
const EVIDENCE_HASH = 'b'.repeat(64)
const MERCURY_ARTIFACT_COLUMNS = [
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
] as const

describe('bot payout execution claims', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.clientQuery.mockReset()
    mocks.release.mockReset()
  })

  it('atomically requires approved + versioned proposing before Mercury execution', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 'payout-1' }] })

    await expect(claimApprovedMercuryPayoutExecution(
      'payout-1',
      'attempt-mercury',
      TERMS_HASH,
      EVIDENCE_HASH,
    )).resolves.toBe(true)

    const [statement, params] = mocks.query.mock.calls[0]
    expect(statement).toContain("mercury_send_status = 'executing'")
    expect(statement).toContain("status = 'approved'")
    expect(statement).toContain("ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(statement).toContain("mercury_send_status = 'proposing_v2'")
    expect(statement).toContain('mercury_execution_attempt_id = $2')
    expect(statement).toContain('mercury_request_id IS NULL')
    expect(statement).toContain('mercury_transaction_id IS NULL')
    for (const wiseArtifact of [
      'wise_recipient_id',
      'wise_quote_id',
      'wise_transfer_id',
      'wise_execution_attempt_id',
      'wise_send_status',
      'wise_send_proposed_at',
      'wise_last_polled_at',
      'wise_send_terminal_at',
      'wise_send_failure_reason',
    ]) {
      expect(statement).toContain(`payout.${wiseArtifact} IS NULL`)
    }
    expect(statement).toContain("command.action = 'dispatch_payment'")
    expect(statement).toContain("command.status = 'pending'")
    expect(statement).toContain("payout.mercury_send_status = 'executing'")
    expect(statement).toContain("NOW() - ($5::int * INTERVAL '1 second')")
    expect(params).toEqual([
      'payout-1', 'attempt-mercury', TERMS_HASH, EVIDENCE_HASH, 180,
    ])
  })

  it('atomically requires approved + Wise versioned proposing and reports a lost race', async () => {
    mocks.query.mockResolvedValue({ rows: [] })

    await expect(claimApprovedWisePayoutExecution(
      'payout-2',
      'attempt-wise',
      TERMS_HASH,
      EVIDENCE_HASH,
    )).resolves.toBe(false)

    const [statement, params] = mocks.query.mock.calls[0]
    expect(statement).toContain("wise_send_status = 'executing'")
    expect(statement).toContain("status = 'approved'")
    expect(statement).toContain("ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(statement).toContain("payment_method = 'wise'")
    expect(statement).toContain("FROM users owner_user")
    expect(statement).toContain('owner_user.email_verified IS TRUE')
    for (const column of MERCURY_ARTIFACT_COLUMNS) {
      expect(statement).toContain(`payout.${column} IS NULL`)
    }
    expect(statement).toContain("payout.payment_details::jsonb ->> 'email'")
    expect(statement).toContain('LOWER(BTRIM')
    expect(statement).toContain("wise_send_status = 'proposing_v2'")
    expect(statement).toContain('wise_execution_attempt_id = $2')
    expect(statement).toContain('wise_transfer_id IS NULL')
    expect(statement).toContain("command.status = 'applied'")
    expect(statement).toContain("NOW() - ($5::int * INTERVAL '1 second')")
    expect(params).toEqual([
      'payout-2', 'attempt-wise', TERMS_HASH, EVIDENCE_HASH, 180,
    ])
  })

  it('excludes Wise email-owner mismatches from stale execution recovery', async () => {
    mocks.query.mockResolvedValue({ rows: [] })

    await getRecoverableWisePayoutExecutions(5)

    const [statement, params] = mocks.query.mock.calls[0]
    expect(statement).toContain('FROM users owner_user')
    expect(statement).toContain('owner_user.email_verified IS TRUE')
    for (const column of MERCURY_ARTIFACT_COLUMNS) {
      expect(statement).toContain(`pr.${column} IS NULL`)
    }
    expect(statement).toContain("pr.payment_details::jsonb ->> 'email'")
    expect(statement).toContain('LOWER(BTRIM')
    expect(params).toEqual([5, 180])
  })

  it('keeps executing sends eligible for provider reconciliation polling', async () => {
    mocks.query.mockResolvedValue({ rows: [] })

    await getPayoutsToPoll(10)
    await getWisePayoutsToPoll(11)

    const mercuryStatement = String(mocks.query.mock.calls[0][0])
    const wiseStatement = String(mocks.query.mock.calls[1][0])
    expect(mercuryStatement).toContain("mercury_send_status IN ('pendingApproval', 'approved', 'proposing', 'proposing_v2', 'executing')")
    expect(mercuryStatement).toContain('pr.mercury_execution_attempt_id')
    expect(wiseStatement).toContain("COALESCE(pr.wise_send_status, '') NOT IN")
    expect(wiseStatement).toContain("('outgoing_payment_sent', 'cancelled', 'funds_refunded'")
    expect(wiseStatement).toContain("pr.wise_send_status IN ('bounced_back', 'failed')")
    expect(wiseStatement).not.toMatch(/NOT IN\s*\([^)]*bounced_back/s)
    expect(wiseStatement).not.toMatch(/NOT IN\s*\([^)]*failed/s)
    expect(wiseStatement).toContain('pr.wise_execution_attempt_id')
    expect(mocks.query.mock.calls[0][1]).toEqual([10])
    expect(mocks.query.mock.calls[1][1]).toEqual([11])
  })

  it('runs the attempt-column migration from bot startup ownership', async () => {
    mocks.query.mockResolvedValue({ rows: [] })

    await ensurePayoutExecutionColumns()

    const statement = String(mocks.query.mock.calls[0][0])
    expect(statement).toContain('ADD COLUMN IF NOT EXISTS ai_eval_reason_code VARCHAR(64)')
    expect(statement).toContain('ADD COLUMN IF NOT EXISTS mercury_execution_attempt_id VARCHAR(64)')
    expect(statement).toContain('ADD COLUMN IF NOT EXISTS wise_execution_attempt_id VARCHAR(64)')
    expect(String(mocks.query.mock.calls[2][0])).toContain(
      'ADD COLUMN IF NOT EXISTS payment_terms_sha256 VARCHAR(64)',
    )
  })

  it('holds an attempt-owned advisory lease across provider work', async () => {
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockResolvedValueOnce({ rows: [{ pg_advisory_unlock: true }] })
    const work = vi.fn().mockResolvedValue(undefined)

    await expect(withPayoutExecutionLease({
      rail: 'mercury',
      payoutRequestId: 'payout-1',
      executionAttemptId: 'attempt-1',
    }, work)).resolves.toBe(true)

    expect(work).toHaveBeenCalledTimes(1)
    expect(String(mocks.clientQuery.mock.calls[0][0]))
      .toContain('pg_try_advisory_lock')
    expect(String(mocks.clientQuery.mock.calls[1][0]))
      .toContain('pg_advisory_unlock')
    expect(mocks.release).toHaveBeenCalledTimes(1)
  })

  it('does no work when another worker owns the payout lease', async () => {
    mocks.clientQuery.mockResolvedValueOnce({ rows: [{ acquired: false }] })
    const work = vi.fn()

    await expect(withPayoutExecutionLease({
      rail: 'wise',
      payoutRequestId: 'payout-2',
      executionAttemptId: 'attempt-2',
    }, work)).resolves.toBe(false)

    expect(work).not.toHaveBeenCalled()
    expect(mocks.release).toHaveBeenCalledTimes(1)
  })

  it('discovers only stale same-attempt rows with immutable command hashes', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          payout_request_id: 'payout-1',
          proposal_id: 17,
          execution_attempt_id: 'attempt-1',
          payment_terms_sha256: TERMS_HASH,
          approval_evidence_sha256: EVIDENCE_HASH,
        }],
      })
      .mockResolvedValueOnce({
        rows: [{
          payout_request_id: 'payout-2',
          execution_attempt_id: 'attempt-2',
          payment_terms_sha256: TERMS_HASH,
          approval_evidence_sha256: EVIDENCE_HASH,
        }],
      })

    await expect(getRecoverableMercuryPayoutExecutions(5)).resolves.toEqual([
      expect.objectContaining({
        execution_attempt_id: 'attempt-1',
        payment_terms_sha256: TERMS_HASH,
      }),
    ])
    await expect(getRecoverableWisePayoutExecutions(6)).resolves.toEqual([
      expect.objectContaining({
        execution_attempt_id: 'attempt-2',
        approval_evidence_sha256: EVIDENCE_HASH,
      }),
    ])
    const mercuryRecoverySql = String(mocks.query.mock.calls[0][0])
    for (const wiseArtifact of [
      'wise_recipient_id',
      'wise_quote_id',
      'wise_transfer_id',
      'wise_execution_attempt_id',
      'wise_send_status',
      'wise_send_proposed_at',
      'wise_last_polled_at',
      'wise_send_terminal_at',
      'wise_send_failure_reason',
    ]) {
      expect(mercuryRecoverySql).toContain(`pr.${wiseArtifact} IS NULL`)
    }
    for (const [statement] of mocks.query.mock.calls) {
      expect(String(statement)).toContain('payout_action_commands')
      expect(String(statement)).toContain("command.action = 'dispatch_payment'")
      expect(String(statement)).toContain("INTERVAL '1 second'")
    }
  })

  it('persists accepted provider ids only for the matching executing attempt', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 'payout-1' }] })

    await expect(persistMercuryPayoutAcceptance({
      payoutRequestId: 'payout-1', executionAttemptId: 'attempt-mercury',
      mercuryRequestId: 'request-1', mercuryRecipientId: 'recipient-1',
      mercurySendStatus: 'pendingApproval',
    })).resolves.toBe(true)
    await expect(persistWiseTransferAcceptance({
      payoutRequestId: 'payout-2', executionAttemptId: 'attempt-wise',
      wiseTransferId: 'transfer-1', wiseQuoteId: 'quote-1',
      wiseRecipientId: 'recipient-2', wiseSendStatus: 'incoming_payment_waiting',
    })).resolves.toBe(true)

    const mercurySql = String(mocks.query.mock.calls[0][0])
    const wiseSql = String(mocks.query.mock.calls[1][0])
    expect(mercurySql).toContain('mercury_execution_attempt_id = $2')
    expect(mercurySql).toContain("mercury_send_status = 'executing'")
    expect(wiseSql).toContain('wise_execution_attempt_id = $2')
    expect(wiseSql).toContain("wise_send_status = 'executing'")
  })

  it('terminalizes an immediately rejected Mercury acceptance without changing payout approval', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 'payout-1' }] })

    await expect(persistMercuryPayoutAcceptance({
      payoutRequestId: 'payout-1', executionAttemptId: 'attempt-mercury',
      mercuryRequestId: 'request-1', mercuryRecipientId: 'recipient-1',
      mercurySendStatus: 'rejected',
    })).resolves.toBe(true)

    const [statement, params] = mocks.query.mock.calls[0]
    const sql = String(statement)
    expect(sql).toContain("WHEN $5 IN ('rejected', 'cancelled')")
    expect(sql).toContain('THEN COALESCE(mercury_send_terminal_at, NOW())')
    expect(sql).toContain('mercury_send_failure_reason = CASE')
    expect(sql).not.toContain("status = 'rejected'")
    expect(params).toEqual([
      'payout-1', 'attempt-mercury', 'request-1', 'recipient-1',
      'rejected', 'Mercury status: rejected',
    ])
  })

  it('terminalizes only an untouched attempt-owned pre-execution rail', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 'payout-1' }] })
    const longReason = 'x'.repeat(2_100)

    await expect(markMercuryPreExecutionFailed({
      payoutRequestId: 'payout-1', executionAttemptId: 'attempt-mercury', reason: longReason,
    })).resolves.toBe(true)
    await expect(markWisePreExecutionFailed({
      payoutRequestId: 'payout-2', executionAttemptId: 'attempt-wise', reason: longReason,
    })).resolves.toBe(true)

    const [mercurySql, mercuryParams] = mocks.query.mock.calls[0]
    const [wiseSql, wiseParams] = mocks.query.mock.calls[1]
    expect(mercurySql).toContain("mercury_send_status = 'failed'")
    expect(mercurySql).toContain('mercury_send_terminal_at = NOW()')
    expect(mercurySql).not.toContain('mercury_execution_attempt_id = NULL')
    expect(mercurySql).toContain("mercury_send_status = 'proposing_v2'")
    expect(mercurySql).toContain('mercury_execution_attempt_id = $2')
    expect(mercurySql).toContain('mercury_request_id IS NULL')
    expect(mercurySql).toContain('mercury_transaction_id IS NULL')
    expect(mercurySql).not.toContain('mercury_recipient_id IS NULL')
    expect(mercuryParams).toEqual(['payout-1', 'attempt-mercury', 'x'.repeat(2_000)])

    expect(wiseSql).toContain("wise_send_status = 'failed'")
    expect(wiseSql).toContain('wise_send_terminal_at = NOW()')
    expect(wiseSql).not.toContain('wise_execution_attempt_id = NULL')
    expect(wiseSql).toContain("wise_send_status = 'proposing_v2'")
    expect(wiseSql).toContain('wise_execution_attempt_id = $2')
    expect(wiseSql).toContain('wise_transfer_id IS NULL')
    expect(wiseSql).not.toContain('wise_quote_id IS NULL')
    expect(wiseSql).not.toContain('wise_recipient_id IS NULL')
    expect(wiseParams).toEqual(['payout-2', 'attempt-wise', 'x'.repeat(2_000)])
  })

  it('records post-claim uncertainty without terminalizing either rail', async () => {
    mocks.query.mockResolvedValue({ rows: [{ id: 'payout-1' }] })

    await markMercuryExecutionUncertain({
      payoutRequestId: 'payout-1', executionAttemptId: 'attempt-mercury', reason: 'uncertain',
    })
    await markWiseExecutionUncertain({
      payoutRequestId: 'payout-2', executionAttemptId: 'attempt-wise', reason: 'uncertain',
    })

    for (const [statement] of mocks.query.mock.calls) {
      expect(String(statement)).toContain('send_failure_reason')
      expect(String(statement)).not.toContain("send_status = 'failed'")
      expect(String(statement)).not.toContain('send_terminal_at = NOW()')
    }
  })

  it('recursively strips camel, snake, array, IBAN, and arbitrary PII fields', () => {
    expect(redactProviderAuditPayload({
      accountNumber: '123456789',
      account_number: '987654321',
      nested: [{ IBAN: 'DE89370400440532013000' }],
      'routing-number': '021000021',
      beneficiary: {
        name: 'Jane Person', email: 'jane@example.test',
        address: '1 Main Street', postal_code: '10001',
      },
      authorization: 'Bearer super-secret',
      signature: 'private-signature',
      safeReference: 'provider-ref-1',
      status: 'approved',
      error_code: 'none',
    })).toEqual({
      status: 'approved',
      error_code: 'none',
    })
  })

  it('redacts both request and echoed response bodies on Mercury and Wise audits', async () => {
    mocks.query.mockResolvedValue({ rows: [] })
    const requestBody = {
      destination: { account_number: '111122223333', iban: 'GB82WEST12345698765432' },
      status: 'pending',
    }
    const responseBody = {
      echo: [{ accountNumber: '444455556666' }, { beneficiary_iban: 'FR1420041010050500013M02606' }],
      status: 'approved',
      message: 'sent to jane@example.test at 1 Main Street',
    }

    await insertMercuryAudit({
      payoutRequestId: 'affiliate-1', moneyRecordKind: 'affiliate_payout',
      endpoint: 'request-send-money', requestBody, responseStatus: 200,
      responseBody, initiatedVia: 'test',
    })
    await insertWiseAudit({
      payoutRequestId: 'affiliate-2', moneyRecordKind: 'affiliate_payout',
      endpoint: '/v1/transfers', requestBody, responseStatus: 200,
      responseBody, initiatedVia: 'test',
    })

    for (const call of mocks.query.mock.calls) {
      const requestJson = String(call[1][2])
      const responseJson = String(call[1][4])
      expect(requestJson).not.toContain('111122223333')
      expect(requestJson).not.toContain('GB82WEST12345698765432')
      expect(requestJson).toBe('{"status":"pending"}')
      expect(responseJson).not.toContain('444455556666')
      expect(responseJson).not.toContain('FR1420041010050500013M02606')
      expect(responseJson).not.toContain('jane@example.test')
      expect(responseJson).not.toContain('Main Street')
      expect(responseJson).toBe('{"status":"approved"}')
    }
  })
})
