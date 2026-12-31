import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  clientQuery: vi.fn(),
  sqlConnect: vi.fn(),
  clientRelease: vi.fn(),
  ensureSchemaStrict: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: {
    query: mocks.sqlQuery,
    connect: mocks.sqlConnect,
  },
}))

vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
}))

import {
  claimNextTradeseaResetRefundWorkItem,
  deferTradeseaResetRefundWorkItem,
  generateTradeseaResetRefundPlannedAttemptId,
  generateTradeseaResetRefundWorkId,
  markTradeseaResetRefundWorkNeedsReview,
  planTradeseaResetRefundWorkItem,
} from '@/lib/tradesea-reset-refund-work'

const WORK_ID = `tsrw_${'1'.repeat(32)}`
const ATTEMPT_ID = `tsrr${'2'.repeat(16)}`
const INTENT_ID = `tsri${'3'.repeat(16)}`

function workRow(overrides: Record<string, unknown> = {}) {
  return {
    id: WORK_ID,
    intent_id: INTENT_ID,
    ordinal: 1,
    expected_intent_row_version: 7,
    planned_attempt_id: ATTEMPT_ID,
    processor_environment: 'sandbox',
    parent_transaction_id: '1234567890',
    merchant_reference_id: `rs${'4'.repeat(18)}`,
    amount_cents: 7_140,
    currency: 'usd',
    state: 'pending',
    available_at: '2026-07-31T12:00:00.000Z',
    failure_count: 0,
    worker_id: null,
    claim_token: null,
    claim_generation: 0,
    claimed_at: null,
    lease_expires_at: null,
    last_outcome_code: null,
    resolved_at: null,
    created_at: '2026-07-31T12:00:00.000Z',
    updated_at: '2026-07-31T12:00:00.000Z',
    ...overrides,
  }
}

describe('TradeSea reset refund pre-money worker authority', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.ensureSchemaStrict.mockResolvedValue(undefined)
    mocks.clientQuery.mockImplementation(async (query: unknown) => {
      const text = String(query)
      if (
        text.startsWith('BEGIN')
        || text === 'COMMIT'
        || text === 'ROLLBACK'
        || text.includes('pg_advisory_xact_lock')
      ) {
        return { rows: [], rowCount: 0 }
      }
      if (
        text.includes('SELECT work.*')
        && text.includes("work.state IN (")
      ) {
        return { rows: [], rowCount: 0 }
      }
      if (text.includes('INSERT INTO tradesea_reset_refund_work_items')) {
        return { rows: [workRow()], rowCount: 1 }
      }
      return { rows: [], rowCount: 0 }
    })
    mocks.sqlConnect.mockResolvedValue({
      query: mocks.clientQuery,
      release: mocks.clientRelease,
    })
  })

  it('generates disjoint processor-safe work and planned-attempt IDs', () => {
    expect(generateTradeseaResetRefundWorkId())
      .toMatch(/^tsrw_[0-9a-f]{32}$/)
    expect(generateTradeseaResetRefundPlannedAttemptId())
      .toMatch(/^tsrr[0-9a-f]{16}$/)
  })

  it('plans under the historical-void lock and pins capture provenance', async () => {
    await expect(planTradeseaResetRefundWorkItem({
      intentId: INTENT_ID,
      processorEnvironment: 'sandbox',
      workItemId: WORK_ID,
      plannedAttemptId: ATTEMPT_ID,
    })).resolves.toMatchObject({
      id: WORK_ID,
      plannedAttemptId: ATTEMPT_ID,
      processorEnvironment: 'sandbox',
      state: 'pending',
    })

    const queries = mocks.clientQuery.mock.calls
      .map(call => String(call[0]))
      .join('\n')
    expect(queries).toContain(
      "'tradesea-reset-attempt:' || prior.id",
    )
    expect(queries).toContain(
      'INSERT INTO tradesea_reset_refund_work_items',
    )
    expect(queries).toContain("'needs_review'")
    expect(queries).toContain('intent.authnet_environment = $4')
    expect(queries).toContain("payment.status = 'refund_pending'")
    expect(queries).toContain(
      'contradiction.received_at >=',
    )
    expect(queries).toContain('FOR UPDATE OF intent, payment')
    expect(queries).not.toContain('fetch(')
    expect(mocks.clientRelease).toHaveBeenCalledOnce()
  })

  it('claims one due row with SKIP LOCKED and a monotonic generation', async () => {
    mocks.clientQuery.mockImplementation(async (query: unknown) => {
      const text = String(query)
      if (
        text.startsWith('BEGIN')
        || text === 'COMMIT'
        || text === 'ROLLBACK'
        || text.includes('pg_advisory_xact_lock')
      ) {
        return { rows: [], rowCount: 0 }
      }
      if (text.includes('SELECT work.id, work.intent_id')) {
        return {
          rows: [{ id: WORK_ID, intent_id: INTENT_ID }],
          rowCount: 1,
        }
      }
      if (text.includes('UPDATE tradesea_reset_refund_work_items')) {
        return {
          rows: [workRow({
            state: 'claimed',
            worker_id: 'refund-worker-a',
            claim_token: 'claim-token-a',
            claim_generation: 2,
            claimed_at: '2026-07-31T12:01:00.000Z',
            lease_expires_at: '2026-07-31T12:03:00.000Z',
          })],
          rowCount: 1,
        }
      }
      return { rows: [], rowCount: 0 }
    })

    await expect(claimNextTradeseaResetRefundWorkItem({
      processorEnvironment: 'sandbox',
      workerId: 'refund-worker-a',
      claimToken: 'claim-token-a',
    })).resolves.toMatchObject({
      state: 'claimed',
      claimGeneration: 2,
      workerId: 'refund-worker-a',
    })

    const queries = mocks.clientQuery.mock.calls
      .map(call => String(call[0]))
      .join('\n')
    expect(queries).toContain('FOR UPDATE OF work SKIP LOCKED')
    expect(queries).toContain(
      "'tradesea-reset-attempt:' || prior.id",
    )
    expect(queries).toContain(
      'FOR UPDATE OF work, intent, payment',
    )
    expect(queries).toContain(
      'work.claim_generation + 1',
    )
    expect(queries).toContain(
      'intent.row_version = work.expected_intent_row_version',
    )
    expect(queries).toContain(
      'intent.authnet_environment =',
    )
    expect(queries).toContain(
      'attempt.id = work.planned_attempt_id',
    )
    expect(queries).toContain(
      'contradiction.received_at >=',
    )
    expect(queries).not.toContain("request_started_at = NOW()")
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.clientRelease).toHaveBeenCalledOnce()
  })

  it('defers only the exact live owner and caps transient retries in review', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [workRow({
        state: 'pending',
        failure_count: 3,
        claim_generation: 4,
        last_outcome_code: 'parent_read_transport_failed',
      })],
      rowCount: 1,
    })

    await expect(deferTradeseaResetRefundWorkItem({
      workItemId: WORK_ID,
      workerId: 'refund-worker-a',
      claimToken: 'claim-token-a',
      claimGeneration: 4,
      classification: 'transient_preflight',
      outcomeCode: 'parent_read_transport_failed',
    })).resolves.toMatchObject({
      state: 'pending',
      failureCount: 3,
      lastOutcomeCode: 'parent_read_transport_failed',
    })

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain('work.worker_id = $2')
    expect(query).toContain('work.claim_token = $3')
    expect(query).toContain('work.claim_generation = $4')
    expect(query).toContain(
      'work.lease_expires_at > clock_timestamp()',
    )
    expect(query).toContain('exact.failure_count + 1 >= 8')
    expect(query).toContain('INTERVAL \'5 minutes\'')
    expect(query).toContain('LEAST(')
    expect(query).toContain('MD5(')
  })

  it('parks deterministic preflight refusal without fabricating an attempt', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [workRow({
        state: 'needs_review',
        claim_generation: 1,
        last_outcome_code: 'parent_status_not_reversible',
        resolved_at: '2026-07-31T12:02:00.000Z',
      })],
      rowCount: 1,
    })

    await expect(markTradeseaResetRefundWorkNeedsReview({
      workItemId: WORK_ID,
      workerId: 'refund-worker-a',
      claimToken: 'claim-token-a',
      claimGeneration: 1,
      outcomeCode: 'parent_status_not_reversible',
    })).resolves.toMatchObject({
      state: 'needs_review',
      lastOutcomeCode: 'parent_status_not_reversible',
    })

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain("SET state = 'needs_review'")
    expect(query).toContain(
      'attempt.id = work.planned_attempt_id',
    )
    expect(query).not.toContain(
      'INSERT INTO tradesea_reset_refund_attempts',
    )
  })

  it('rejects padded owner and outcome identities before SQL authority', async () => {
    await expect(claimNextTradeseaResetRefundWorkItem({
      processorEnvironment: 'sandbox',
      workerId: ' refund-worker-a',
      claimToken: 'claim-token-a',
    })).rejects.toThrow('workerId is invalid')

    await expect(markTradeseaResetRefundWorkNeedsReview({
      workItemId: WORK_ID,
      workerId: 'refund-worker-a',
      claimToken: 'claim-token-a',
      claimGeneration: 1,
      outcomeCode: 'Parent status',
    })).rejects.toThrow('outcomeCode is invalid')

    await expect(deferTradeseaResetRefundWorkItem({
      workItemId: WORK_ID,
      workerId: 'refund-worker-a',
      claimToken: 'claim-token-a',
      claimGeneration: 1,
      classification: 'transient_preflight',
      outcomeCode: 'pending_final_settlement',
    })).rejects.toThrow(
      'outcomeCode is reserved for pending_final_settlement',
    )

    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })
})
