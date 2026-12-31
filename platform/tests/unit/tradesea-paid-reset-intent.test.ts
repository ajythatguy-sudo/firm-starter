import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  assertRelease: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))

vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaReleaseCapability: mocks.assertRelease,
}))

import {
  applyTradeseaPaidResetAcknowledgement,
  applyTradeseaPaidResetReview,
  applyTradeseaPaidResetWholeFileFailure,
  acceptTradeseaResetCapture,
  bindTradeseaResetBatch,
  generateTradeseaResetPurchaseIdentity,
  paidResetAcknowledgementProjection,
  markTradeseaResetPreBindNotDispatched,
  reserveTradeseaResetPurchase,
  TRADESEA_PAID_RESET_PROJECTION_KIND,
  type ReserveTradeseaResetPurchaseInput,
  type TradeseaResetPurchaseIntent,
} from '@/lib/tradesea-reset-purchase'
import { buildTradeseaResetPlan } from '@/lib/tradesea-reset-plan'

function reservation(): ReserveTradeseaResetPurchaseInput {
  const plan = buildTradeseaResetPlan({
    ibId: 'PFMIB',
    externalAccountId: 'red00000147',
    accountSize: 50_000,
    accountType: 'evaluation',
    billingStyle: 'standard',
    accountStyle: 'track',
    createdAt: '2026-07-20T05:00:00.000Z',
  })
  const identity = generateTradeseaResetPurchaseIdentity({
    accountId: 'account-ts-1',
    resetGeneration: 2,
  })
  return {
    identity,
    userId: 'user-1',
    accountId: 'account-ts-1',
    externalAccountId: 'red00000147',
    accountSize: 50_000,
    accountType: 'evaluation',
    billingStyle: 'standard',
    accountStyle: 'track',
    accountCreatedAt: '2026-07-20T05:00:00.000Z',
    accountUpdatedAt: '2026-07-30T05:00:00.000Z',
    resetGeneration: 2,
    eligibilityExpiresAt: '2026-08-01T05:00:00.000Z',
    amountCents: 7_140,
    plan,
  }
}

function intentRow(
  input: ReserveTradeseaResetPurchaseInput,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: input.identity.intentId,
    live_key: input.identity.liveKey,
    user_id: input.userId,
    case_vendor_generation: 0,
    account_id: input.accountId,
    external_account_id: input.externalAccountId,
    state: 'reserved',
    account_size: input.accountSize,
    account_type: input.accountType,
    billing_style: input.billingStyle,
    account_style: input.accountStyle,
    account_created_at: input.accountCreatedAt,
    account_updated_at: input.accountUpdatedAt,
    reset_generation: input.resetGeneration,
    eligibility_expires_at: input.eligibilityExpiresAt,
    amount_cents: input.amountCents,
    authnet_ref_id: input.identity.authnetRefId,
    authnet_trans_id: null,
    authnet_environment: null,
    charge_claim_id: null,
    payment_id: input.identity.paymentId,
    reset_plan_version: input.plan.version,
    reset_plan_sha256: input.plan.sha256,
    reset_plan_csv_sha256: input.plan.csvSha256,
    reset_plan_json: {},
    rithmic_batch_id: null,
    rithmic_filename: null,
    rithmic_outgoing_file_id: null,
    rithmic_expected_sftp_path: null,
    dispatch_attempts: 0,
    refund_attempt_id: null,
    refund_kind: null,
    refund_trans_id: null,
    refund_required_at: null,
    refund_unknown_at: null,
    captured_at: null,
    vendor_submitted_at: null,
    vendor_acknowledged_at: null,
    postcondition_observation_id: null,
    completed_at: null,
    voided_at: null,
    refunded_at: null,
    dispute_state: 'none',
    chargeback_family_id: null,
    chargeback_observed_at: null,
    money_review_reason: null,
    last_error: null,
    row_version: 1,
    inserted: true,
    ...overrides,
  }
}

function capturedIntent(): TradeseaResetPurchaseIntent {
  const input = reservation()
  return {
    id: input.identity.intentId,
    liveKey: input.identity.liveKey,
    userId: input.userId,
    caseVendorGeneration: 0,
    accountId: input.accountId,
    externalAccountId: input.externalAccountId,
    state: 'captured',
    accountSize: input.accountSize,
    accountType: input.accountType,
    billingStyle: input.billingStyle,
    accountStyle: input.accountStyle,
    accountCreatedAt: input.accountCreatedAt,
    accountUpdatedAt: input.accountUpdatedAt,
    resetGeneration: input.resetGeneration,
    eligibilityExpiresAt: input.eligibilityExpiresAt,
    amountCents: input.amountCents,
    authnetRefId: input.identity.authnetRefId,
    authnetTransId: 'authnet-trans-1',
    authnetEnvironment: 'sandbox',
    chargeClaimId: 'claim-1',
    paymentId: input.identity.paymentId,
    resetPlanVersion: input.plan.version,
    resetPlanSha256: input.plan.sha256,
    resetPlanCsvSha256: input.plan.csvSha256,
    resetPlanJson: {
      sha256: input.plan.sha256,
      csvSha256: input.plan.csvSha256,
    },
    rithmicBatchId: 'batch-paid-reset-1',
    rithmicFilename: 'reset.csv',
    rithmicOutgoingFileId: 'outgoing-paid-reset-1',
    rithmicExpectedSftpPath: 'coperations/reset.csv',
    dispatchAttempts: 1,
    refundAttemptId: null,
    refundKind: null,
    refundTransId: null,
    refundRequiredAt: null,
    refundUnknownAt: null,
    capturedAt: '2026-07-30T05:01:00.000Z',
    vendorSubmittedAt: null,
    vendorAcknowledgedAt: null,
    postconditionObservationId: null,
    completedAt: null,
    voidedAt: null,
    refundedAt: null,
    disputeState: 'none',
    chargebackFamilyId: null,
    chargebackObservedAt: null,
    moneyReviewReason: null,
    lastError: null,
    rowVersion: 3,
  }
}

function resetBatch(intent: TradeseaResetPurchaseIntent, overrides = {}) {
  return {
    id: 'batch-paid-reset-1',
    opType: 'paid_reset',
    accountId: intent.accountId,
    userId: intent.userId,
    status: 'completing',
    payloadJson: {
      externalAccountId: intent.externalAccountId,
      acknowledgementProjection: paidResetAcknowledgementProjection(intent),
    },
    ...overrides,
  } as any
}

describe('TradeSea paid-reset durable intent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  })

  it('reserves before processor I/O under exact owner/account authority', async () => {
    const input = reservation()
    mocks.sqlQuery.mockResolvedValue({
      rows: [intentRow(input)],
      rowCount: 1,
    })

    const intent = await reserveTradeseaResetPurchase(input)

    expect(intent.inserted).toBe(true)
    expect(mocks.assertRelease).toHaveBeenCalledWith('reset_purchase')
    expect(mocks.ensureSchemaStrict).toHaveBeenCalledTimes(1)
    const [statement, params] = mocks.sqlQuery.mock.calls[0]
    const query = String(statement)
    expect(query).toContain('locked_owner AS MATERIALIZED')
    expect(query).toContain('FOR UPDATE')
    expect(query).toContain('owner.case_frozen_at IS NULL')
    expect(query).toContain('owner.case_unfreeze_token IS NULL')
    expect(query).toContain('owner.purchase_blocked')
    expect(query).toContain('owner.awareness_flag')
    expect(query).toContain("account.provider, ''))) = 'tradesea'")
    expect(query).toContain("account.status = 'failed'")
    expect(query).toContain(
      "date_trunc('milliseconds', account.created_at)",
    )
    expect(query).toContain(
      "date_trunc('milliseconds', account.updated_at)",
    )
    expect(query).toContain('ON CONFLICT DO NOTHING')
    expect(params).toContain(input.plan.sha256)
  })

  it('converges a concurrent unique-index winner through a fresh exact read', async () => {
    const input = reservation()
    mocks.sqlQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [intentRow(input, { inserted: false })],
        rowCount: 1,
      })

    const intent = await reserveTradeseaResetPurchase(input)

    expect(intent.inserted).toBe(false)
    expect(mocks.sqlQuery).toHaveBeenCalledTimes(2)
    const fallbackQuery = String(mocks.sqlQuery.mock.calls[1][0])
    expect(fallbackQuery).toContain('existing.case_vendor_generation')
    expect(fallbackQuery).toContain("account.provider, ''))) = 'tradesea'")
    expect(fallbackQuery).toContain('account.reset_eligible_until > NOW()')
  })

  it('records the capture and deterministic payment as one exact transition', async () => {
    const input = reservation()
    mocks.sqlQuery.mockResolvedValue({
      rows: [intentRow(input, {
        state: 'captured',
        charge_claim_id: 'reset-charge-claim',
        authnet_trans_id: 'authnet-reset-transaction',
        authnet_environment: 'sandbox',
        captured_at: '2026-07-30T22:00:00.000Z',
      })],
      rowCount: 1,
    })

    await expect(acceptTradeseaResetCapture({
      intentId: input.identity.intentId,
      claimId: 'reset-charge-claim',
      authnetTransId: 'authnet-reset-transaction',
      amountCents: input.amountCents,
    })).resolves.toMatchObject({
      state: 'captured',
      authnetTransId: 'authnet-reset-transaction',
      authnetEnvironment: 'sandbox',
      paymentId: input.identity.paymentId,
    })

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain('FOR UPDATE OF owner')
    expect(query).toContain('FOR UPDATE OF account')
    expect(query).toContain('FOR UPDATE OF intent')
    expect(query).toContain('INSERT INTO payments')
    expect(query).toContain("'eval_reset'")
    expect(query).toContain("'tradesea'")
    expect(query).toContain('payments.order_id = EXCLUDED.order_id')
    expect(query).toContain('exact.authnet_ref_id')
    expect(query).toContain('payments.authnet_trans_id')
    expect(query).toContain("ELSE 'fraud_held'")
  })

  it('requires exact pre-SFTP proof before captured money enters refund recovery', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: reservation().identity.intentId }],
      rowCount: 1,
    })

    await expect(markTradeseaResetPreBindNotDispatched({
      intentId: reservation().identity.intentId,
      error: 'bind failed before transport',
      transportProof: {
        contract: 'rithmic_sftp_not_dispatched_v1',
        outgoingFileId: 'outgoing-paid-reset-1',
        batchId: 'batch-paid-reset-1',
        filename: 'paid-reset.csv',
        expectedSftpPath: 'coperations/paid-reset.csv',
        phase: 'prepare',
        renameAttempted: false,
      },
    })).resolves.toBe(true)

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain('FOR UPDATE OF intent, payment, queue, outgoing')
    expect(query).toContain("queue.status = 'failed'")
    expect(query).toContain('queue.submitted_filename IS NULL')
    expect(query).toContain("outgoing.ack_state = 'not_dispatched'")
    expect(query).toContain("intent.state IN ('captured', 'vendor_retryable')")
    expect(query).toContain('intent.rithmic_batch_id IS NULL')
    expect(query).toContain("SET state = 'refund_pending'")
    expect(query).toContain("SET status = 'refund_pending'")

    vi.clearAllMocks()
    await expect(markTradeseaResetPreBindNotDispatched({
      intentId: reservation().identity.intentId,
      error: 'upload outcome is not safe to infer',
      transportProof: {
        contract: 'rithmic_sftp_not_dispatched_v1',
        outgoingFileId: 'outgoing-paid-reset-2',
        batchId: 'batch-paid-reset-2',
        filename: 'paid-reset-2.csv',
        expectedSftpPath: 'coperations/paid-reset-2.csv',
        phase: 'upload',
        renameAttempted: false,
      },
    })).resolves.toBe(false)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('freezes the offer deadline at capture while retaining exact generation fences', async () => {
    const intent = capturedIntent()
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: intent.id }],
      rowCount: 1,
    })

    await bindTradeseaResetBatch({
      intentId: intent.id,
      batchId: 'batch-paid-reset-1',
      outgoingFileId: 'outgoing-paid-reset-1',
      filename: 'paid-reset.csv',
      expectedSftpPath: 'coperations/paid-reset.csv',
      expectedPlanSha256: intent.resetPlanSha256,
      expectedCsvSha256: intent.resetPlanCsvSha256,
    })

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain(
      'intent.captured_at <= intent.eligibility_expires_at',
    )
    expect(query).toContain('rithmic_outgoing_files AS outgoing')
    expect(query).toContain("queue.payload_json ->> 'csvSha256' = $7")
    expect(query).toContain('BTRIM(outgoing.content_sha256) = $7')
    expect(query).not.toContain('account.reset_eligible_until > NOW()')
    expect(query).toContain('intent.case_vendor_generation')
    expect(query).toContain('account.account_size = intent.account_size')
    expect(query).toContain('payment.order_id = intent.authnet_ref_id')
    expect(query).toContain("intent.dispute_state = 'none'")
    expect(query).toContain('queue.submitted_filename IS NULL')
    expect(query).toContain(
      "date_trunc('milliseconds', account.created_at)",
    )
  })

  it('treats a clean archive only as vendor acknowledgement', async () => {
    const intent = capturedIntent()
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ state: 'vendor_acknowledged' }],
      rowCount: 1,
    })

    await expect(
      applyTradeseaPaidResetAcknowledgement(resetBatch(intent)),
    ).resolves.toBe('vendor_acknowledged')

    const query = String(mocks.sqlQuery.mock.calls[0][0])
    expect(query).toContain("SET state = exact.next_state")
    expect(query).toContain('rithmic_batch_queue AS queue')
    expect(query).toContain("queue.op_type = 'paid_reset'")
    expect(query).toContain(
      "queue.payload_json ->> 'releaseCapability' = 'reset_purchase'",
    )
    expect(query).toContain("queue.payload_json ->> 'csvSha256' = $8")
    expect(query).toContain('BTRIM(outgoing.content_sha256) = $8')
    expect(query).toContain("'vendor_acknowledged_held'")
    expect(query).toContain('vendor_acknowledged_at = NOW()')
    expect(query).toContain("SET status = 'completed'")
    expect(query).not.toMatch(/UPDATE\s+accounts/i)
    expect(query).not.toMatch(/UPDATE\s+payments/i)
    expect(query).not.toContain("status = 'active'")
    expect(query).not.toContain("state = 'completed'")
  })

  it('routes row errors to review and whole-file rejection to refund recovery', async () => {
    const intent = capturedIntent()
    const batch = resetBatch(intent)
    mocks.sqlQuery
      .mockResolvedValueOnce({ rows: [{ id: intent.id }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: intent.id }], rowCount: 1 })

    await applyTradeseaPaidResetReview(batch, 'row rejected')
    await applyTradeseaPaidResetWholeFileFailure(batch, 'file rejected')

    const reviewQuery = String(mocks.sqlQuery.mock.calls[0][0])
    const failureQuery = String(mocks.sqlQuery.mock.calls[1][0])
    expect(reviewQuery).toContain("state = 'vendor_needs_review'")
    expect(reviewQuery).toContain("SET status = 'needs_review'")
    expect(failureQuery).toContain("state = 'refund_pending'")
    expect(failureQuery).toContain("SET status = 'refund_pending'")
    expect(failureQuery).toContain('FOR UPDATE OF intent, payment')
    expect(failureQuery).toContain("SET status = 'failed'")
    expect(failureQuery).toContain('intent.authnet_trans_id = $10')
  })

  it('rejects an unbound paid-reset ACK before any database mutation', async () => {
    const intent = capturedIntent()
    const batch = resetBatch(intent, {
      payloadJson: {
        acknowledgementProjection: {
          kind: TRADESEA_PAID_RESET_PROJECTION_KIND,
          intentId: intent.id,
        },
      },
    })

    await expect(
      applyTradeseaPaidResetAcknowledgement(batch),
    ).rejects.toThrow('invalid acknowledgement references')
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })
})
