import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ensureSchema: vi.fn(),
  releaseStalePayoutAiEvalLeases: vi.fn(),
  getDispatchPaymentAmounts: vi.fn(),
  validateApproval: vi.fn(),
  validateDenial: vi.fn(),
  resolveProvider: vi.fn(),
  sendApproved: vi.fn(),
  sendRejected: vi.fn(),
  sendSystemCorrection: vi.fn(),
  issueCertificate: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.query },
}))
vi.mock('@/lib/payout-write-db', () => ({
  payoutReadWriteQuery: mocks.query,
}))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  releaseStalePayoutAiEvalLeases: mocks.releaseStalePayoutAiEvalLeases,
  getPayoutDispatchPaymentAmounts: mocks.getDispatchPaymentAmounts,
}))
vi.mock('@/lib/payout-verdict-binding', () => ({
  validatePayoutApprovalRecord: mocks.validateApproval,
  validatePayoutDenialBinding: mocks.validateDenial,
}))
vi.mock('@/lib/payout-provider-context', () => ({
  resolveStrictPayoutProviderAttribution: mocks.resolveProvider,
}))
vi.mock('@/lib/email', () => ({
  sendPayoutApprovedEmail: mocks.sendApproved,
  sendPayoutRejectedEmail: mocks.sendRejected,
  sendPayoutSystemCorrectionEmail: mocks.sendSystemCorrection,
}))
vi.mock('@/lib/issue-payout-cert', () => ({
  formatPayoutDisplayId: () => 'PAYOUT-1',
  issuePayoutCertForApprovedPayout: mocks.issueCertificate,
}))

import {
  deliverPendingPayoutCustomerNotices,
} from '@/lib/payout-customer-notice-outbox'

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

const claimRow = {
  id: 17,
  payout_request_id: 'payout-1',
  eval_generation: 7,
  notice_type: 'approved',
  status: 'sending',
  reason_code: 'eligible',
  customer_message: 'Your payout was approved.',
  provider_idempotency_key: 'payout-approved-payout-1-g7',
  attempts: 1,
  claimed_at: '2026-08-01T20:00:00.000Z',
  next_attempt_at: '2026-08-01T20:00:00.000Z',
  sent_at: null,
  superseded_at: null,
  last_error: null,
  created_at: '2026-08-01T19:00:00.000Z',
  updated_at: '2026-08-01T20:00:00.000Z',
}

const currentBindingRow = {
  id: 'payout-1',
  user_id: 'user-1',
  account_id: 'account-1',
  provider: 'wealthcharts',
  amount: '1500',
  status: 'approved',
  approval_mode: 'automatic_release',
  manual_approval_generation: 0,
  payment_method: 'ach',
  payment_details: {},
  trading_days: 8,
  winning_days: 8,
  admin_notes: null,
  trade_data_snapshot: { provider: 'wealthcharts', accountId: 'WC-1' },
  reviewed_at: '2026-08-01T19:00:00.000Z',
  paid_at: null,
  ai_eval_status: 'complete',
  ai_eval_decision: 'APPROVE',
  ai_eval_reason_code: 'eligible',
  ai_eval_reasoning: 'All checks passed.',
  ai_eval_message: 'Your payout was approved.',
  ai_eval_flags: [],
  ai_eval_evidence: { run: { evaluator_rev: 'test' } },
  ai_eval_evaluated_at: '2026-08-01T19:00:00.000Z',
  ai_eval_error: null,
  ai_eval_attempts: 1,
  ai_eval_next_retry_at: null,
  ai_eval_generation: 7,
  created_at: '2026-08-01T18:00:00.000Z',
  updated_at: '2026-08-01T19:00:00.000Z',
  notice_user_id: 'user-1',
  notice_user_email: 'trader@example.com',
  notice_user_name: 'Trader',
  notice_user_surname: 'One',
  notice_account_id: 'account-1',
  notice_account_provider: 'wealthcharts',
  notice_account_external_id: 'WC-1',
  notice_account_volumetrica_id: null,
  notice_account_split_basis_at: '2026-01-01T00:00:00.000Z',
  notice_account_created_at: '2026-01-01T00:00:00.000Z',
  has_dispatch_command: true,
  has_pending_dispatch_command: true,
  manual_authority_generation: null,
  manual_gross_amount_cents: null,
  manual_net_amount_cents: null,
  manual_trader_share_bps: null,
  manual_authority_evidence_sha256: null,
}

describe('generation-fenced payout customer-notice outbox', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.ensureSchema.mockReset().mockResolvedValue(undefined)
    mocks.releaseStalePayoutAiEvalLeases.mockReset().mockResolvedValue([])
    mocks.getDispatchPaymentAmounts.mockReset().mockResolvedValue({
      grossAmountCents: 150_000,
      netAmountCents: 135_000,
      traderShareBps: 9_000,
    })
    mocks.validateApproval.mockReset().mockReturnValue({ ok: true })
    mocks.validateDenial.mockReset().mockReturnValue({ ok: true })
    mocks.resolveProvider.mockReset().mockReturnValue({
      kind: 'resolved',
      provider: 'wealthcharts',
      accountReference: 'WC-1',
    })
    mocks.sendApproved.mockReset().mockResolvedValue({ success: true })
    mocks.sendRejected.mockReset().mockResolvedValue({ success: true })
    mocks.sendSystemCorrection.mockReset().mockResolvedValue({ success: true })
    mocks.issueCertificate.mockReset().mockResolvedValue({
      cert: { verificationToken: 'verify-1' },
      localCurrency: null,
      localAmount: null,
    })
  })

  it('delivers an approval once with the durable provider idempotency key', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [claimRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentBindingRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      superseded: 0,
    })
    expect(mocks.sendApproved).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      {
        grossAmountCents: 150_000,
        netAmountCents: 135_000,
        traderShareBps: 9_000,
      },
      'Your payout was approved.',
      expect.objectContaining({ verificationToken: 'verify-1' }),
      'payout-approved-payout-1-g7',
      'automatic_release',
    )
    const sentWrite = mocks.query.mock.calls[2]
    expect(sentWrite[0]).toContain("SET status = 'sent'")
    expect(sentWrite[0]).toContain('AND attempts = $2')
    expect(sentWrite[1]).toEqual([17, 1])
  })

  it('keeps a provider failure retryable with the same outbox row', async () => {
    mocks.sendApproved.mockResolvedValue({
      success: false,
      error: 'temporary Resend outage',
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [claimRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentBindingRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 0,
      failed: 1,
      superseded: 0,
    })
    const failedWrite = mocks.query.mock.calls[2]
    expect(failedWrite[0]).toContain("SET status = 'failed'")
    expect(failedWrite[0]).toContain('next_attempt_at = NOW()')
    expect(failedWrite[0]).toContain('AND attempts = $2')
    expect(failedWrite[1]).toEqual([
      17,
      1,
      30,
      'temporary Resend outage',
    ])
  })

  it('does not strand the approval notice when the optional cert fails', async () => {
    mocks.issueCertificate.mockRejectedValue(
      new Error('certificate renderer unavailable'),
    )
    mocks.query
      .mockResolvedValueOnce({ rows: [claimRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentBindingRow], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      superseded: 0,
    })
    expect(mocks.sendApproved).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      {
        grossAmountCents: 150_000,
        netAmountCents: 135_000,
        traderShareBps: 9_000,
      },
      'Your payout was approved.',
      null,
      'payout-approved-payout-1-g7',
      'automatic_release',
    )
  })

  it('delivers an external-manual approval only from its immutable authority', async () => {
    const manualNotice = {
      ...claimRow,
      eval_generation: 1,
      notice_type: 'approved_external_manual',
      reason_code: 'external_manual',
      customer_message:
        'An authorized operator approved this payout for external payment handling. This approval did not send a transfer.',
      provider_idempotency_key: 'payout-approved-external-payout-1-a1',
    }
    const manualBinding = {
      ...currentBindingRow,
      approval_mode: 'external_manual',
      manual_approval_generation: 1,
      has_dispatch_command: false,
      has_pending_dispatch_command: false,
      manual_authority_generation: 1,
      manual_gross_amount_cents: 150_000,
      manual_net_amount_cents: 135_000,
      manual_trader_share_bps: 9_000,
      manual_authority_evidence_sha256: 'a'.repeat(64),
    }
    mocks.query
      .mockResolvedValueOnce({ rows: [manualNotice], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [manualBinding], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      superseded: 0,
    })
    expect(mocks.getDispatchPaymentAmounts).not.toHaveBeenCalled()
    expect(mocks.issueCertificate).not.toHaveBeenCalled()
    expect(mocks.sendApproved).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      {
        grossAmountCents: 150_000,
        netAmountCents: 135_000,
        traderShareBps: 9_000,
      },
      manualNotice.customer_message,
      null,
      'payout-approved-external-payout-1-a1',
      'external_manual',
    )
  })

  it('supersedes an approval notice when its dispatch authority disappeared', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [claimRow], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ ...currentBindingRow, has_dispatch_command: false }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 0,
      failed: 0,
      superseded: 1,
    })
    expect(mocks.sendApproved).not.toHaveBeenCalled()
    const supersededWrite = mocks.query.mock.calls[2]
    expect(supersededWrite[0]).toContain("SET status = 'superseded'")
    expect(supersededWrite[1][2]).toContain(
      'same-generation durable dispatch command is missing',
    )
  })

  it('delivers an ordinary proven denial through the same retry worker', async () => {
    const deniedNotice = {
      ...claimRow,
      notice_type: 'rejected_generic',
      reason_code: 'payout_cap_exceeded',
      customer_message: 'Your payout exceeded the account payout cap.',
      provider_idempotency_key: 'payout-denied-payout-1-g7',
    }
    const deniedBinding = {
      ...currentBindingRow,
      status: 'rejected',
      ai_eval_decision: 'DENY',
      ai_eval_reason_code: 'payout_cap_exceeded',
      ai_eval_message: 'Your payout exceeded the account payout cap.',
      has_dispatch_command: false,
    }
    mocks.query
      .mockResolvedValueOnce({ rows: [deniedNotice], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [deniedBinding], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      superseded: 0,
    })
    expect(mocks.validateDenial).toHaveBeenCalledWith(expect.objectContaining({
      expectedPayoutId: 'payout-1',
      expectedAccountId: 'account-1',
      expectedEvalGeneration: 7,
      expectedProvider: 'wealthcharts',
    }))
    expect(mocks.sendRejected).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      1500,
      'Your payout exceeded the account payout cap.',
      'payout-denied-payout-1-g7',
    )
  })

  it('delivers a firm-owned correction notice without approval or denial proof', async () => {
    const correctionMessage =
      'We found a legacy Pilot data record that cannot be reconstructed.'
    const correctionNotice = {
      ...claimRow,
      notice_type: 'system_correction',
      reason_code: 'system_remediation_missing_snapshot',
      customer_message: correctionMessage,
      provider_idempotency_key: 'payout-system-correction-payout-1-g7',
    }
    const correctionBinding = {
      ...currentBindingRow,
      status: 'pending',
      ai_eval_status: 'remediation',
      ai_eval_decision: null,
      ai_eval_reason_code: 'system_remediation_missing_snapshot',
      ai_eval_message: correctionMessage,
      ai_eval_evidence: {
        adjudication: { authority: 'system_remediation' },
        remediation: { owner: 'PILOT' },
      },
      has_dispatch_command: false,
    }
    mocks.query
      .mockResolvedValueOnce({ rows: [correctionNotice], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [correctionBinding], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      superseded: 0,
    })
    expect(mocks.validateApproval).not.toHaveBeenCalled()
    expect(mocks.validateDenial).not.toHaveBeenCalled()
    expect(mocks.sendSystemCorrection).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      1500,
      'payout-system-correction-payout-1-g7',
    )
  })

  it('delivers the legacy payment-contract correction under the same non-verdict fence', async () => {
    const correctionMessage =
      'The exact signed legacy payout payment contract is unavailable.'
    const correctionNotice = {
      ...claimRow,
      notice_type: 'system_correction',
      reason_code: 'system_remediation_missing_payment_terms',
      customer_message: correctionMessage,
      provider_idempotency_key: 'payout-system-correction-payout-1-g7',
    }
    const correctionBinding = {
      ...currentBindingRow,
      status: 'pending',
      ai_eval_status: 'remediation',
      ai_eval_decision: null,
      ai_eval_reason_code: 'system_remediation_missing_payment_terms',
      ai_eval_message: correctionMessage,
      ai_eval_evidence: {
        adjudication: { authority: 'system_remediation' },
        remediation: { owner: 'PILOT' },
      },
      has_dispatch_command: false,
    }
    mocks.query
      .mockResolvedValueOnce({ rows: [correctionNotice], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [correctionBinding], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingPayoutCustomerNotices(1)).resolves.toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      superseded: 0,
    })
    expect(mocks.validateApproval).not.toHaveBeenCalled()
    expect(mocks.validateDenial).not.toHaveBeenCalled()
    expect(mocks.sendSystemCorrection).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      1500,
      'payout-system-correction-payout-1-g7',
    )
  })

  it('defines one leased retry lifecycle with generation and proof fences', () => {
    const db = source('src/lib/db.ts')
    const outbox = source('src/lib/payout-customer-notice-outbox.ts')
    const pipeline = source('src/lib/payout-ai-pipeline.ts')
    const cron = source('src/app/api/cron/run-payout-evals/route.ts')

    expect(db).toContain('CREATE TABLE IF NOT EXISTS payout_customer_notice_outbox')
    expect(db).toContain("'system_correction'")
    expect(db).toContain(
      'UNIQUE (payout_request_id, eval_generation, notice_type)',
    )
    expect(db).toContain('UNIQUE (provider_idempotency_key)')
    expect(outbox).toContain('FOR UPDATE SKIP LOCKED')
    expect(outbox).toContain("notice.status = 'sending'")
    expect(outbox).toContain("INTERVAL '10 minutes'")
    expect(outbox).toContain("command.status IN ('pending', 'applied')")
    expect(outbox).toContain('validatePayoutApprovalRecord')
    expect(outbox).toContain('validatePayoutDenialBinding')
    expect(outbox).toContain('notice.providerIdempotencyKey')
    expect(cron).toContain('deliverPendingPayoutCustomerNotices(20)')

    const notificationStart = pipeline.indexOf(
      'async function fireAutoActionNotifications',
    )
    const notificationEnd = pipeline.indexOf(
      'const CONFIRMED_FRAUD_OUTBOX_STATES',
      notificationStart,
    )
    const notificationBlock = pipeline.slice(
      notificationStart,
      notificationEnd,
    )
    expect(notificationBlock).not.toContain('sendPayoutApprovedEmail')
    expect(notificationBlock).not.toContain('sendPayoutRejectedEmail')
    expect(notificationBlock).not.toContain('claimStageEmail')
  })

  it('couples each ordinary terminal transition to its outbox row', () => {
    const db = source('src/lib/db.ts')
    const pipeline = source('src/lib/payout-ai-pipeline.ts')
    const approvalStart = db.indexOf(
      'export async function applyTerminalPayoutApproval',
    )
    const approvalEnd = db.indexOf(
      '/**\n * Mint a confirmed-fraud finalize command',
      approvalStart,
    )
    const approval = db.slice(approvalStart, approvalEnd)
    expect(approval).toContain(
      "command.action = 'dispatch_payment'",
    )
    expect(approval).toContain(
      "command.status IN ('pending', 'applied')",
    )
    expect(approval).toContain(
      "notice_type = 'approved'",
    )
    expect(approval.indexOf('payout_customer_notice_outbox')).toBeLessThan(
      approval.indexOf("client.query('COMMIT')"),
    )

    const denyStart = pipeline.indexOf('export async function applyDeny')
    const denyEnd = pipeline.indexOf(
      '/**\n * Pick the rail-specific propose endpoint',
      denyStart,
    )
    const denial = pipeline.slice(denyStart, denyEnd)
    expect(denial).toContain('customer_notice AS (')
    expect(denial).toContain("WHERE NOT $4::boolean")
    expect(denial).toContain(
      'FROM customer_notice',
    )
    expect(denial).toContain(
      "notice_type, status",
    )
    expect(denial).toContain(
      "'rejected_generic', 'pending'",
    )
    expect(denial).toContain(
      "fraud_denial_email_status = CASE WHEN $4::boolean THEN 'pending'",
    )
  })
})
