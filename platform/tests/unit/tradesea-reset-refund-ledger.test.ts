import {
  afterEach,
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
  abandonUnstartedTradeseaResetRefund,
  beginTradeseaResetRefundRequest,
  beginTradeseaResetRefundRequestPermit,
  beginTradeseaResetVoidNoEffectProbe,
  claimTradeseaResetRefund,
  confirmTradeseaResetVoidNoEffect,
  generateTradeseaResetRefundAttemptId,
  generateTradeseaResetVoidNoEffectProbeId,
  ingestTradeseaResetProcessorObservation,
  markTradeseaResetRefundNeedsReview,
  recordTradeseaResetRefundSubmitted,
  recordTradeseaResetRefundUnknown,
  recordTradeseaResetVoidRefusal,
  settleTradeseaResetRefundObservation,
} from '@/lib/tradesea-reset-refund'
import {
  deriveAuthnetReversalObservationId,
} from '@/lib/authnet-reversal-evidence'
import {
  deriveAuthnetSettledChargeEvidenceId,
  deriveAuthnetVoidRefusalEvidenceId,
  type NormalizedAuthnetSettledChargeEvidence,
  type NormalizedAuthnetVoidRefusalEvidence,
} from '@/lib/authnet-void-no-effect-evidence'

const ATTEMPT_ID = 'tsrr0123456789abcdef'
const INTENT_ID = 'tsri0123456789abcdef'
const PROBE_ID = `anprb_${'b'.repeat(32)}`
const RESET_REFERENCE_ID = 'rs0123456789abcdef01'
const SHA = 'a'.repeat(64)
const originalAuthnetSandbox = process.env.AUTHNET_SANDBOX

function transactionQueries(): string[] {
  return mocks.clientQuery.mock.calls.map((call) => String(call[0]))
}

function voidRefusalEvidence(
  overrides: Partial<NormalizedAuthnetVoidRefusalEvidence> = {},
): NormalizedAuthnetVoidRefusalEvidence {
  const withoutId = {
    processorEnvironment: 'sandbox' as const,
    source: 'authnet_sync' as const,
    eventType: 'authnet.sync.void.not_approved' as const,
    attemptId: ATTEMPT_ID,
    requestSha256: SHA,
    responseCode: '3' as const,
    responseTransactionId: null,
    reasonCode: '33',
    responseSha256: 'b'.repeat(64),
    ...overrides,
  }
  return {
    id: deriveAuthnetVoidRefusalEvidenceId(withoutId),
    ...withoutId,
    evidence: {},
    ...overrides,
  }
}

function settledParentEvidence(
  overrides: Partial<NormalizedAuthnetSettledChargeEvidence> = {},
): NormalizedAuthnetSettledChargeEvidence {
  const withoutId = {
    probeId: PROBE_ID,
    processorEnvironment: 'production' as const,
    source: 'authnet_reporting' as const,
    eventType: 'authnet.reporting.parent.settled' as const,
    transactionId: '1234567890',
    merchantReferenceId: RESET_REFERENCE_ID,
    transactionType: 'authCaptureTransaction' as const,
    transactionStatus: 'settledSuccessfully' as const,
    responseCode: 1 as const,
    amountCents: 7_140,
    currency: 'usd' as const,
    batchId: '9876543210',
    batchSettlementTime: '2026-07-30T22:45:00.123456Z',
    payloadSha256: 'c'.repeat(64),
    ...overrides,
  }
  return {
    id: deriveAuthnetSettledChargeEvidenceId(withoutId),
    ...withoutId,
    evidence: {},
    ...overrides,
  }
}

function attemptRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ATTEMPT_ID,
    intent_id: INTENT_ID,
    ordinal: 1,
    kind: 'refund',
    state: 'claimed',
    processor_environment: null,
    parent_authnet_trans_id: '1234567890',
    amount_cents: 7_140,
    currency: 'usd',
    claim_token: 'claim-token',
    claimed_by: 'refund-test',
    lease_expires_at: '2026-07-30T23:00:00.000Z',
    request_sha256: null,
    request_started_at: null,
    response_trans_id: null,
    response_code: null,
    response_sha256: null,
    submitted_at: null,
    unknown_at: null,
    terminal_observation_id: null,
    local_resolution_id: null,
    negative_response_observation_id: null,
    no_effect_observation_id: null,
    reconciled_at: null,
    last_error: null,
    created_at: '2026-07-30T22:00:00.000Z',
    updated_at: '2026-07-30T22:00:00.000Z',
    ...overrides,
  }
}

describe('TradeSea paid-reset reversal ownership ledger', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.clientQuery.mockImplementation(
      async (query: unknown, values?: unknown[]) => {
        const text = String(query)
        if (
          text.startsWith('BEGIN')
          || text === 'COMMIT'
          || text === 'ROLLBACK'
          || text.includes('pg_advisory_xact_lock')
        ) {
          return { rows: [], rowCount: 0 }
        }
        return mocks.sqlQuery(query, values)
      },
    )
    mocks.sqlConnect.mockResolvedValue({
      query: mocks.clientQuery,
      release: mocks.clientRelease,
    })
    mocks.ensureSchemaStrict.mockResolvedValue(undefined)
    process.env.AUTHNET_SANDBOX = 'true'
  })

  afterEach(() => {
    if (originalAuthnetSandbox === undefined) {
      delete process.env.AUTHNET_SANDBOX
    } else {
      process.env.AUTHNET_SANDBOX = originalAuthnetSandbox
    }
  })

  it('uses a processor-safe 20-character reference identity', () => {
    expect(generateTradeseaResetRefundAttemptId())
      .toMatch(/^tsrr[0-9a-f]{16}$/)
    expect(generateTradeseaResetVoidNoEffectProbeId())
      .toMatch(/^anprb_[0-9a-f]{32}$/)
  })

  it('claims one exact intent, payment, and live attempt without release admission', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [attemptRow()],
      rowCount: 1,
    })

    await expect(claimTradeseaResetRefund({
      intentId: 'tsri0123456789abcdef',
      kind: 'refund',
      claimToken: 'claim-token',
      claimedBy: 'refund-test',
      attemptId: ATTEMPT_ID,
    })).resolves.toMatchObject({
      id: ATTEMPT_ID,
      state: 'claimed',
      kind: 'refund',
    })

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain('exact AS MATERIALIZED')
    expect(query).toContain('FOR UPDATE OF intent, payment')
    expect(query).toContain("intent.state = 'refund_pending'")
    expect(query).toContain("payment.payment_type = 'eval_reset'")
    expect(query).toContain("payment.provider, ''))) = 'tradesea'")
    expect(query).toContain('payment.authnet_ref_id = intent.authnet_ref_id')
    expect(query).toContain(
      'payment.authnet_trans_id = intent.authnet_trans_id',
    )
    expect(query).toContain(
      'INSERT INTO tradesea_reset_refund_attempts',
    )
    expect(query).toContain("SET state = 'refunding'")
    expect(query).toContain("$3 = 'refund'")
    expect(query).toContain(
      "prior.state = 'confirmed_no_effect'",
    )
    expect(query).toContain(
      'JOIN tradesea_reset_processor_candidates AS contradiction',
    )
    expect(query).toContain(
      'contradiction.merchant_reference_id =',
    )
    expect(query).not.toContain('pg_advisory_xact_lock')
    expect(transactionQueries()).toEqual(expect.arrayContaining([
      expect.stringContaining('BEGIN ISOLATION LEVEL READ COMMITTED'),
      expect.stringContaining('pg_advisory_xact_lock'),
      expect.stringContaining("'tradesea-reset-attempt:'"),
      'COMMIT',
    ]))
  })

  it('maps the refusal and no-effect ownership fields on attempt rows', async () => {
    const refusalId = `anvrsp_${'d'.repeat(64)}`
    const noEffectId = `anstl_${'e'.repeat(64)}`
    mocks.sqlQuery.mockResolvedValue({
      rows: [attemptRow({
        processor_environment: 'production',
        negative_response_observation_id: refusalId,
        no_effect_observation_id: noEffectId,
      })],
      rowCount: 1,
    })

    await expect(claimTradeseaResetRefund({
      intentId: INTENT_ID,
      kind: 'refund',
      claimToken: 'claim-token',
      claimedBy: 'refund-test',
      attemptId: ATTEMPT_ID,
    })).resolves.toMatchObject({
      processorEnvironment: 'production',
      negativeResponseObservationId: refusalId,
      noEffectObservationId: noEffectId,
    })
  })

  it('makes begin the sole one-way call permit and never reopens it by age', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: ATTEMPT_ID }],
      rowCount: 1,
    })

    await expect(beginTradeseaResetRefundRequest({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      claimToken: 'claim-token',
      requestSha256: SHA,
    })).resolves.toBe(true)

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain("attempt.state = 'claimed'")
    expect(query).toContain('attempt.lease_expires_at > NOW()')
    expect(query).toContain('attempt.request_started_at IS NULL')
    expect(query).toContain('attempt.kind = intent.refund_kind')
    expect(query).toContain(
      'attempt.parent_authnet_trans_id = intent.authnet_trans_id',
    )
    expect(query).toContain('attempt.amount_cents = intent.amount_cents')
    expect(query).toContain(
      'LOWER(attempt.currency) = LOWER(intent.currency)',
    )
    expect(query).toContain("SET state = 'in_flight'")
    expect(query).toContain('request_sha256 = $4')
    expect(query).toContain("attempt.kind = 'refund'")
    expect(query).toContain(
      "prior.state = 'confirmed_no_effect'",
    )
    expect(query).toContain(
      'prior_no_effect.processor_environment = $5',
    )
    expect(query).toContain(
      'JOIN tradesea_reset_processor_candidates AS contradiction',
    )
    expect(query).not.toContain('pg_advisory_xact_lock')
    expect(transactionQueries()).toEqual(expect.arrayContaining([
      expect.stringContaining('BEGIN ISOLATION LEVEL READ COMMITTED'),
      expect.stringContaining('pg_advisory_xact_lock'),
      'COMMIT',
    ]))
    expect(query).not.toContain('lease_expires_at <=')
  })

  it('binds the prepared environment and exact worker into a processor permit', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [attemptRow({
        state: 'in_flight',
        processor_environment: 'sandbox',
        request_sha256: SHA,
        request_started_at: '2026-07-30T22:30:00.000Z',
        merchant_reference_id: RESET_REFERENCE_ID,
      })],
      rowCount: 1,
    })

    await expect(beginTradeseaResetRefundRequestPermit({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      claimToken: 'claim-token',
      claimedBy: 'refund-test',
      requestSha256: SHA,
      processorEnvironment: 'sandbox',
      kind: 'refund',
      parentTransactionId: '1234567890',
      merchantReferenceId: RESET_REFERENCE_ID,
      amountCents: 7_140,
      currency: 'usd',
    })).resolves.toEqual({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      kind: 'refund',
      processorEnvironment: 'sandbox',
      parentTransactionId: '1234567890',
      merchantReferenceId: RESET_REFERENCE_ID,
      amountCents: 7_140,
      currency: 'usd',
      requestSha256: SHA,
      claimedBy: 'refund-test',
      startedAt: '2026-07-30T22:30:00.000Z',
    })

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    const values = mocks.sqlQuery.mock.calls[0][1]
    expect(query).toContain('attempt.claim_token = $3')
    expect(query).toContain('attempt.claimed_by = $6')
    expect(query).toContain('processor_environment = $5')
    expect(query).toContain('attempt.kind = $7')
    expect(query).toContain('attempt.parent_authnet_trans_id = $8')
    expect(query).toContain('attempt.amount_cents = $9')
    expect(query).toContain('attempt.currency = $10')
    expect(query).toContain('intent.authnet_ref_id = $11')
    expect(query).toContain(
      'RETURNING attempt.*, exact.merchant_reference_id',
    )
    expect(values).toEqual([
      INTENT_ID,
      ATTEMPT_ID,
      'claim-token',
      SHA,
      'sandbox',
      'refund-test',
      'refund',
      '1234567890',
      7_140,
      'usd',
      RESET_REFERENCE_ID,
    ])
  })

  it('rejects prepared-environment drift before schema or SQL work', async () => {
    await expect(beginTradeseaResetRefundRequestPermit({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      claimToken: 'claim-token',
      claimedBy: 'refund-test',
      requestSha256: SHA,
      processorEnvironment: 'production',
      kind: 'refund',
      parentTransactionId: '1234567890',
      merchantReferenceId: RESET_REFERENCE_ID,
      amountCents: 7_140,
      currency: 'usd',
    })).rejects.toThrow(
      'configured Authorize.net environment does not match the prepared reversal',
    )
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.sqlConnect).not.toHaveBeenCalled()
  })

  it.each([
    ['intentId', { intentId: ` ${INTENT_ID}` }],
    ['attemptId', { attemptId: `${ATTEMPT_ID} ` }],
    ['claimToken', { claimToken: ' claim-token' }],
    ['claimedBy', { claimedBy: 'refund-test ' }],
    ['requestSha256', { requestSha256: ` ${SHA}` }],
  ])(
    'rejects a non-exact %s before schema or SQL work',
    async (_field, override) => {
      await expect(beginTradeseaResetRefundRequestPermit({
        intentId: INTENT_ID,
        attemptId: ATTEMPT_ID,
        claimToken: 'claim-token',
        claimedBy: 'refund-test',
        requestSha256: SHA,
        processorEnvironment: 'sandbox',
        kind: 'refund',
        parentTransactionId: '1234567890',
        merchantReferenceId: RESET_REFERENCE_ID,
        amountCents: 7_140,
        currency: 'usd',
        ...override,
      })).rejects.toThrow()
      expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
      expect(mocks.sqlQuery).not.toHaveBeenCalled()
      expect(mocks.sqlConnect).not.toHaveBeenCalled()
    },
  )

  it('rejects malformed void outcome evidence before any SQL is issued', async () => {
    const refusal = voidRefusalEvidence()
    await expect(recordTradeseaResetVoidRefusal({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      evidence: {
        ...refusal,
        id: `anvrsp_${'0'.repeat(64)}`,
      },
    })).rejects.toThrow(
      'void refusal evidence is not an exact normalized record',
    )

    await expect(recordTradeseaResetVoidRefusal({
      intentId: INTENT_ID,
      attemptId: 'tsrrbbbbbbbbbbbbbbbb',
      evidence: refusal,
    })).rejects.toThrow('void refusal evidence identity is invalid')

    const settled = settledParentEvidence()
    await expect(confirmTradeseaResetVoidNoEffect({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      evidence: {
        ...settled,
        evidence: { unexpected: true } as never,
      },
    })).rejects.toThrow(
      'settled parent evidence is not an exact normalized record',
    )

    await expect(beginTradeseaResetVoidNoEffectProbe({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      probeId: 'not-a-probe',
    })).rejects.toThrow('probeId is invalid')
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('records and exactly replays a void refusal in one atomic reducer statement', async () => {
    const evidence = voidRefusalEvidence()
    mocks.sqlQuery
      .mockResolvedValueOnce({
        rows: [{ disposition: 'recorded' }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [{ disposition: 'replayed' }],
        rowCount: 1,
      })

    await expect(recordTradeseaResetVoidRefusal({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      evidence,
    })).resolves.toBe('recorded')
    await expect(recordTradeseaResetVoidRefusal({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      evidence,
    })).resolves.toBe('replayed')

    expect(mocks.sqlQuery).toHaveBeenCalledTimes(2)
    for (const call of mocks.sqlQuery.mock.calls) {
      const query = String(call[0])
      expect(query).toContain('exact AS MATERIALIZED')
      expect(query).toContain(
        'FOR UPDATE OF attempt, intent, payment',
      )
      expect(query).toContain(
        'INSERT INTO tradesea_reset_void_refusal_observations',
      )
      expect(query).toContain('ON CONFLICT DO NOTHING')
      expect(query).toContain(
        'existing.response_transaction_id IS NOT DISTINCT FROM $7',
      )
      expect(query).toContain("SET state = 'not_approved'")
      expect(query).toContain(
        'negative_response_observation_id = ready.id',
      )
      expect(query).toContain("SET state = 'refund_review'")
      expect(query).toContain("SET status = 'refund_review'")
      expect(query).toContain(
        "SELECT 'replayed'::VARCHAR AS disposition",
      )
      expect(query).toContain("'confirmed_no_effect'")
      expect(call[1]).toEqual([
        INTENT_ID,
        ATTEMPT_ID,
        evidence.id,
        'sandbox',
        SHA,
        '3',
        null,
        '33',
        'b'.repeat(64),
        expect.stringContaining(
          'settled-parent proof is required before refund handoff',
        ),
      ])
    }
  })

  it('issues a durable probe with the attempt-bound processor environment', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        id: PROBE_ID,
        intent_id: INTENT_ID,
        attempt_id: ATTEMPT_ID,
        processor_environment: 'production',
        parent_transaction_id: '1234567890',
        merchant_reference_id: RESET_REFERENCE_ID,
        amount_cents: '7140',
        currency: 'usd',
        started_at: '2026-07-30T22:40:00.123Z',
      }],
      rowCount: 1,
    })

    await expect(beginTradeseaResetVoidNoEffectProbe({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      probeId: PROBE_ID,
    })).resolves.toEqual({
      id: PROBE_ID,
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      processorEnvironment: 'production',
      parentTransactionId: '1234567890',
      merchantReferenceId: RESET_REFERENCE_ID,
      amountCents: 7_140,
      currency: 'usd',
      startedAt: '2026-07-30T22:40:00.123Z',
    })

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain("attempt.state = 'not_approved'")
    expect(query).toContain(
      'attempt.negative_response_observation_id',
    )
    expect(query).toContain(
      'JOIN tradesea_reset_void_refusal_observations AS refusal',
    )
    expect(query).toContain(
      'INSERT INTO tradesea_reset_void_no_effect_probes',
    )
    expect(query).toContain('exact.processor_environment')
    expect(query).toContain('refusal.recorded_txid')
    expect(query).toContain(
      'FROM tradesea_reset_processor_candidates AS contradiction',
    )
    expect(query).toContain('FOR UPDATE OF attempt, intent, payment')
    expect(mocks.sqlQuery.mock.calls[0][1]).toEqual([
      INTENT_ID,
      ATTEMPT_ID,
      PROBE_ID,
    ])
  })

  it('atomically confirms no effect, hands off to refund, and replays exactly', async () => {
    const evidence = settledParentEvidence()
    mocks.sqlQuery
      .mockResolvedValueOnce({
        rows: [],
        rowCount: 0,
      })
      .mockResolvedValueOnce({
        rows: [{ disposition: 'confirmed' }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [{
          id: evidence.id,
          has_contradiction: false,
        }],
        rowCount: 1,
      })

    await expect(confirmTradeseaResetVoidNoEffect({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      evidence,
    })).resolves.toBe('confirmed')
    await expect(confirmTradeseaResetVoidNoEffect({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      evidence,
    })).resolves.toBe('replayed')

    expect(mocks.sqlQuery).toHaveBeenCalledTimes(3)
    const replayQuery = String(mocks.sqlQuery.mock.calls[0][0])
    const mutationQuery = String(mocks.sqlQuery.mock.calls[1][0])
    expect(replayQuery).toContain(
      'FROM tradesea_reset_settled_parent_observations AS existing',
    )
    expect(replayQuery).toContain('AS has_contradiction')
    expect(replayQuery).not.toContain("intent.state = 'refund_pending'")
    expect(mutationQuery).toContain('exact AS MATERIALIZED')
    expect(mutationQuery).not.toContain('pg_advisory_xact_lock')
    expect(transactionQueries()).toEqual(expect.arrayContaining([
      expect.stringContaining('BEGIN ISOLATION LEVEL READ COMMITTED'),
      expect.stringContaining('pg_advisory_xact_lock'),
      'COMMIT',
    ]))
    expect(mutationQuery).toContain(
      'JOIN tradesea_reset_void_no_effect_probes AS probe',
    )
    expect(mutationQuery).toContain(
      'FROM tradesea_reset_processor_candidates AS contradiction',
    )
    expect(mutationQuery).toContain(
      'INSERT INTO tradesea_reset_settled_parent_observations',
    )
    expect(mutationQuery).toContain('ON CONFLICT DO NOTHING')
    expect(mutationQuery).toContain(
      "SET state = 'confirmed_no_effect'",
    )
    expect(mutationQuery).toContain('no_effect_observation_id = ready.id')
    expect(mutationQuery).toContain("SET state = 'refund_pending'")
    expect(mutationQuery).toContain('refund_attempt_id = NULL')
    expect(mutationQuery).toContain('refund_kind = NULL')
    expect(mutationQuery).toContain("SET status = 'refund_pending'")
    expect(mutationQuery).not.toContain(
      "SELECT 'replayed'::VARCHAR AS disposition",
    )
    expect(mutationQuery).toContain(
      'FOR UPDATE OF attempt, intent, payment',
    )
    for (const call of mocks.sqlQuery.mock.calls) {
      expect(call[1]).toEqual([
        INTENT_ID,
        ATTEMPT_ID,
        PROBE_ID,
        'production',
        '1234567890',
        RESET_REFERENCE_ID,
        7_140,
        evidence.id,
        '9876543210',
        '2026-07-30T22:45:00.123456Z',
        'c'.repeat(64),
      ])
    }
  })

  it('does not report an immutable no-effect replay after contradiction', async () => {
    const evidence = settledParentEvidence()
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        id: evidence.id,
        has_contradiction: true,
      }],
      rowCount: 1,
    })

    await expect(confirmTradeseaResetVoidNoEffect({
      intentId: INTENT_ID,
      attemptId: ATTEMPT_ID,
      evidence,
    })).resolves.toBeNull()
    expect(mocks.sqlQuery).toHaveBeenCalledTimes(1)
  })

  it('reclaims only an expired claim for which no call permit was issued', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: 'tsri0123456789abcdef' }],
      rowCount: 1,
    })

    await expect(abandonUnstartedTradeseaResetRefund({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      reason: 'worker stopped before request admission',
      localResolutionId: 'local-no-call-permit-1',
    })).resolves.toBe(true)

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain("attempt.state = 'claimed'")
    expect(query).toContain('attempt.request_started_at IS NULL')
    expect(query).toContain('attempt.lease_expires_at <= NOW()')
    expect(query).toContain('FOR UPDATE OF attempt, intent, payment')
    expect(query).toContain("SET state = 'abandoned'")
    expect(query).toContain("SET state = 'refund_pending'")
  })

  it('locks the exact payment before every ambiguous-outcome transition', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: ATTEMPT_ID }],
      rowCount: 1,
    })

    await recordTradeseaResetRefundSubmitted({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      responseTransId: 'refund-transaction-1',
      responseCode: '1',
      responseSha256: SHA,
    })
    await recordTradeseaResetRefundUnknown({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      reason: 'response lost',
    })
    await markTradeseaResetRefundNeedsReview({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      reason: 'crossed processor evidence',
    })

    expect(mocks.sqlQuery).toHaveBeenCalledTimes(3)
    for (const call of mocks.sqlQuery.mock.calls) {
      const query = String(call[0])
      expect(query).toContain('exact AS MATERIALIZED')
      expect(query).toContain(
        'FOR UPDATE OF attempt, intent, payment',
      )
      expect(query).toContain("payment.payment_type = 'eval_reset'")
      expect(query).toContain(
        'payment.authnet_trans_id = intent.authnet_trans_id',
      )
    }
  })

  it('persists, classifies, and materializes exact terminal evidence', async () => {
    mocks.sqlQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{ id: 'candidate' }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{
          owns_identity: true,
          has_conflict: false,
        }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{ first_candidate_id: 'candidate' }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [{
          outcome_id: `anok_${'b'.repeat(64)}`,
          disposition: 'accepted',
          reason_code: 'exact_attempt_match',
          terminal_state: 'refunded',
          transitioned: true,
        }],
        rowCount: 1,
      })

    const observationWithoutId = {
      processorEnvironment: 'sandbox' as const,
      source: 'authnet_reporting' as const,
      sourceEventId: 'sandbox:report-event-1',
      eventType: 'authnet.reporting.refund.settled',
      transactionId: '9876543210',
      parentTransactionId: '1234567890',
      merchantReferenceId: ATTEMPT_ID,
      transactionType: 'refundTransaction' as const,
      transactionStatus: 'refundSettledSuccessfully',
      amountCents: 7_140,
      currency: 'usd' as const,
      payloadSha256: SHA,
      evidence: {},
      sourceObservedAt: '2026-07-30T22:30:00.456789Z',
    }
    const observation = {
      ...observationWithoutId,
      id: deriveAuthnetReversalObservationId({
        source: observationWithoutId.source,
        sourceEventId: observationWithoutId.sourceEventId,
        transactionId: observationWithoutId.transactionId,
        parentTransactionId:
          observationWithoutId.parentTransactionId,
        merchantReferenceId:
          observationWithoutId.merchantReferenceId,
        payloadSha256: observationWithoutId.payloadSha256,
      }),
    }

    await expect(ingestTradeseaResetProcessorObservation(observation))
      .resolves.toMatchObject({
        disposition: 'settled',
        state: 'refunded',
        observationId: observation.id,
      })

    const candidateWrite = String(mocks.sqlQuery.mock.calls[0][0])
    const candidateReplay = String(mocks.sqlQuery.mock.calls[1][0])
    const identityClaimWrite = String(mocks.sqlQuery.mock.calls[2][0])
    const identityClaimResolution = String(mocks.sqlQuery.mock.calls[3][0])
    const transactionClaimWrite = String(mocks.sqlQuery.mock.calls[4][0])
    const transactionClaimResolution =
      String(mocks.sqlQuery.mock.calls[5][0])
    const reduction = String(mocks.sqlQuery.mock.calls[6][0])
    expect(candidateWrite).toContain(
      'INSERT INTO tradesea_reset_processor_candidates',
    )
    expect(candidateWrite).not.toContain('pg_advisory_xact_lock')
    expect(transactionQueries()).toEqual(expect.arrayContaining([
      expect.stringContaining('BEGIN ISOLATION LEVEL READ COMMITTED'),
      expect.stringContaining('pg_advisory_xact_lock'),
      'COMMIT',
    ]))
    expect(candidateWrite).toContain('source_observed_at')
    expect(candidateWrite).not.toContain('cardNumber')
    expect(candidateReplay).toContain(
      'FROM tradesea_reset_processor_candidates',
    )
    expect(identityClaimWrite).toContain(
      'INSERT INTO tradesea_reset_processor_identity_claims',
    )
    expect(identityClaimResolution).toContain(
      'FROM tradesea_reset_processor_identity_claims',
    )
    expect(transactionClaimWrite).toContain(
      'INSERT INTO tradesea_reset_processor_transaction_claims',
    )
    expect(transactionClaimWrite).toContain('ON CONFLICT DO NOTHING')
    expect(transactionClaimWrite).not.toContain(
      'ON CONFLICT (processor_environment, transaction_id)',
    )
    expect(transactionClaimResolution).toContain(
      'JOIN tradesea_reset_processor_transaction_claims',
    )
    expect(reduction).toContain(
      'reduce_tradesea_reset_processor_candidate',
    )

    await expect(settleTradeseaResetRefundObservation({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      observation: {
        ...observation,
        merchantReferenceId: 'tsrrbbbbbbbbbbbbbbbb',
      },
    })).rejects.toThrow('processor observation identity is invalid')
    await expect(settleTradeseaResetRefundObservation({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      observation: {
        ...observation,
        evidence: {
          cardNumber: 'must-never-be-persisted',
          cvv: 'must-never-be-persisted',
        },
      },
    })).rejects.toThrow(/empty redacted projection/i)
    await expect(settleTradeseaResetRefundObservation({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      observation: {
        ...observation,
        processorEnvironment: 'production',
        sourceEventId: 'production:report-event-1',
      },
    })).rejects.toThrow('processor observation canonical ID is invalid')
    mocks.sqlQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 })
    await expect(settleTradeseaResetRefundObservation({
      intentId: 'tsriwrongintent0000000',
      attemptId: ATTEMPT_ID,
      observation,
    })).rejects.toThrow('processor observation identity is invalid')
    const ownership = String(mocks.sqlQuery.mock.calls[7][0])
    expect(ownership).toContain(
      'FROM tradesea_reset_refund_attempts',
    )
    expect(ownership).toContain('intent_id = $2')
    expect(mocks.sqlQuery).toHaveBeenCalledTimes(8)
  })

  it('fails closed when the processor environment is not explicit', async () => {
    delete process.env.AUTHNET_SANDBOX
    await expect(beginTradeseaResetRefundRequest({
      intentId: 'tsri0123456789abcdef',
      attemptId: ATTEMPT_ID,
      claimToken: 'claim-token',
      requestSha256: SHA,
    })).rejects.toThrow(/must be exactly "true" or "false"/i)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })
})
