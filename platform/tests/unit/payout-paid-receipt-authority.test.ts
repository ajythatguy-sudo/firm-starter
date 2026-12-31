import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateExternalPayoutPaymentReceipt } from '@/lib/payout-payment-receipt'
import { PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL } from '@/lib/payout-payment-receipt-schema'

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

const db = source('src/lib/db.ts')
const adminRoute = source('src/app/api/admin/payouts/route.ts')
const email = source('src/lib/email.ts')
const adminUi = source('src/components/admin/LegacyAdminPage.tsx')
const reconciliation = source(
  'src/app/api/admin/payouts/reconcile-paid/route.ts',
)

describe('typed payout payment authority', () => {
  it('requires the typed receipt writer and refuses generic money transitions', () => {
    const updateStart = db.indexOf('export async function updatePayoutRequest')
    const updateEnd = db.indexOf(
      'export async function rejectAwaitingKycPayoutFromIdenfy',
      updateStart,
    )
    const update = db.slice(updateStart, updateEnd)
    expect(adminRoute).toContain('recordExternalPayoutPayment({')
    expect(adminRoute).toContain("gate: 'payout_paid_receipt_required'")
    expect(update).toContain("newStatus === 'approved' || newStatus === 'paid'")
    expect(update).toContain('use the typed payout authority writer')
    expect(update).not.toContain("else if (newStatus === 'paid')")
  })

  it('records distinct external-manual and automatic-release approval modes', () => {
    const manualStart = db.indexOf(
      'export async function approvePayoutRequestExternallyManually',
    )
    const receiptStart = db.indexOf(
      'export interface PayoutPaymentReceiptRecord',
      manualStart,
    )
    const manual = db.slice(manualStart, receiptStart)
    const evaluatorStart = db.indexOf(
      'export async function applyTerminalPayoutApproval',
    )
    const evaluatorEnd = db.indexOf(
      'export async function',
      evaluatorStart + 20,
    )
    const evaluator = db.slice(evaluatorStart, evaluatorEnd)

    expect(manual).toContain("approval_mode = 'external_manual'")
    expect(manual).toContain('MANUAL_REJECTION_SAFE_RAIL_SQL')
    expect(evaluator).toContain("approval_mode = 'automatic_release'")
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      "approval_mode IN ('external_manual', 'automatic_release')",
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).not.toMatch(
      /UPDATE\s+public\.payout_requests\s+SET\s+approval_mode/i,
    )
  })

  it('makes the external receipt ledger append-only and reference-unique', () => {
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'UNIQUE (payout_request_id)',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'UNIQUE (payment_rail, provider_reference)',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'uq_payout_payment_receipts_provider_reference_ci',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'LOWER(provider_reference)',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'payout_provider_reference_registry',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'uq_payout_provider_reference_global_ci',
    )
    for (const historicalProviderField of [
      'wise_transfer_id',
      'mercury_request_id',
      'mercury_transaction_id',
    ]) {
      expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
        historicalProviderField,
      )
    }
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'payout_external_approval_authorities',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'payout_payment_receipts_external_authority_fk',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      'BEFORE UPDATE OR DELETE',
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain('BEFORE TRUNCATE')
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain('ENABLE ALWAYS TRIGGER')
  })

  it('allows an operator receipt to settle an unattempted automatic command only', () => {
    const receiptStart = db.indexOf(
      'export async function recordExternalPayoutPayment',
    )
    const receiptEnd = db.indexOf(
      'export async function updatePayoutRequest',
      receiptStart,
    )
    const receiptWriter = db.slice(receiptStart, receiptEnd)

    expect(receiptWriter).toContain("approvalMode === 'automatic_release'")
    expect(receiptWriter).toContain("status = 'pending'")
    expect(receiptWriter).toContain('commandRow.claimed_at != null')
    expect(receiptWriter).toContain('Number(commandRow.attempts ?? 0) !== 0')
    expect(receiptWriter).toContain('payoutCommandMatchesPaymentTerms')
    expect(receiptWriter).toContain("status = 'superseded'")
    expect(receiptWriter).toContain("'automatic_release_manual'")
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      "receipt.receipt_kind = 'automatic_release_manual'",
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      "receipt.approval_mode = 'automatic_release'",
    )
    expect(PAYOUT_PAYMENT_RECEIPT_SCHEMA_SQL).toContain(
      "command.status = 'superseded'",
    )
    expect(adminUi).not.toContain('Provider receipt owns Paid')
  })

  it('accepts only the exact amount, matching rail, and terminal paid status', () => {
    const base = {
      value: {
        paymentRail: 'wise',
        providerReference: 'wise-transfer-123',
        providerStatus: 'outgoing_payment_sent',
        amountCents: 90_045,
        currency: 'USD',
        sentAt: '2026-08-13T18:00:00.000Z',
        operatorAttestation: true,
        evidenceSource: 'wise_dashboard',
      },
      expectedRail: 'wise' as const,
      expectedAmountCents: 90_045,
      payoutRequestedAt: '2026-08-13T17:00:00.000Z',
      nowMs: Date.parse('2026-08-13T19:00:00.000Z'),
    }
    expect(validateExternalPayoutPaymentReceipt(base).ok).toBe(true)
    expect(validateExternalPayoutPaymentReceipt({
      ...base,
      value: { ...base.value, amountCents: 90_044 },
    })).toMatchObject({ ok: false })
    expect(validateExternalPayoutPaymentReceipt({
      ...base,
      value: { ...base.value, providerStatus: 'processing' },
    })).toMatchObject({ ok: false })
    expect(validateExternalPayoutPaymentReceipt({
      ...base,
      value: { ...base.value, paymentRail: 'mercury' },
    })).toMatchObject({ ok: false })
    expect(validateExternalPayoutPaymentReceipt({
      ...base,
      value: { ...base.value, operatorAttestation: false },
    })).toMatchObject({ ok: false })
    expect(validateExternalPayoutPaymentReceipt({
      ...base,
      value: { ...base.value, evidenceSource: 'mercury_dashboard' },
    })).toMatchObject({ ok: false })
    expect(validateExternalPayoutPaymentReceipt({
      ...base,
      paymentAuthorityAt: '2026-08-13T18:30:00.000Z',
    })).toMatchObject({ ok: false })
  })

  it('atomically freezes external approval authority and retires automatic commands', () => {
    const manualStart = db.indexOf(
      'export async function approvePayoutRequestExternallyManually',
    )
    const manualEnd = db.indexOf(
      'export interface PayoutPaymentReceiptRecord',
      manualStart,
    )
    const manual = db.slice(manualStart, manualEnd)
    expect(manual).toContain('BEGIN ISOLATION LEVEL SERIALIZABLE')
    expect(manual).toContain('validateManualPayoutStandingInTransaction')
    expect(manual).toContain('payout_external_approval_authorities')
    expect(manual).toContain("action = 'dispatch_payment'")
    expect(manual).toContain("status = 'superseded'")
    expect(manual).toContain('approved_by_email')
    expect(manual).toContain('approval_reason')
    expect(manual).toContain("'approved_external_manual'")
    expect(manual).toContain('validateManualPayoutStandingInTransaction')
    expect(adminRoute).toContain('trader?.caseFrozenAt')
    expect(adminRoute).toContain('getAccountsByUserIdStrict(current.userId)')
    expect(adminRoute).toContain('evaluateFundedCap(capAccounts, current.accountId)')
  })

  it('fences dispatch claims and validation to automatic-release approvals', () => {
    const claimStart = db.indexOf(
      'export async function claimPendingPayoutDispatchCommands',
    )
    const claimEnd = db.indexOf(
      'export async function validatePendingPayoutDispatchCommand',
      claimStart,
    )
    const validateEnd = db.indexOf(
      'export async function getPayoutDispatchPaymentAmounts',
      claimEnd,
    )
    expect(db.slice(claimStart, claimEnd)).toContain(
      "payout.approval_mode = 'automatic_release'",
    )
    expect(db.slice(claimEnd, validateEnd)).toContain(
      "payout.approval_mode = 'automatic_release'",
    )
  })

  it('labels manual approval and paid evidence as operator authority, not automated proof', () => {
    const approvedEmailStart = email.indexOf(
      'export async function sendPayoutApprovedEmail',
    )
    const approvedEmailEnd = email.indexOf(
      '// PAYOUT PAID EMAIL',
      approvedEmailStart,
    )
    const approvedEmail = email.slice(approvedEmailStart, approvedEmailEnd)

    expect(approvedEmail).toContain("approvalMode === 'external_manual'")
    expect(approvedEmail).toContain('approved by a Pilot administrator')
    expect(approvedEmail).toContain('does not mean the bank transfer has already been sent')
    expect(approvedEmail).toContain('Administrator approval note')
    expect(adminRoute).not.toContain('sendPayoutApprovedEmail(')
    expect(adminUi).toContain('operatorAttestation: true')
    expect(adminUi).toContain("evidenceSource: data?.paymentRail === 'wise'")
    expect(adminUi).toContain('I personally verified this exact terminal transfer')
  })

  it('never treats evaluator/admin notes as proof that a paid row moved money', () => {
    const classifierStart = reconciliation.indexOf(
      'function classifyEvidence',
    )
    const classifierEnd = reconciliation.indexOf(
      'function countByClass',
      classifierStart,
    )
    const classifier = reconciliation.slice(classifierStart, classifierEnd)

    expect(classifier).not.toContain('row.admin_notes')
    expect(classifier).not.toContain('cleanup mark_paid stamp')
    expect(classifier).toContain("'external-receipt'")
    expect(classifier).toContain("'rail-unverified'")
    expect(classifier).toContain('row.txn_reference')
  })
})
