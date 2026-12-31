import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  withLease: vi.fn(),
  findDupes: vi.fn(),
  setFlags: vi.fn(),
  lockUsers: vi.fn(),
  sendCustom: vi.fn(),
  sendApproved: vi.fn(),
  sendRejected: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.query },
}))
vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  withKycSessionSideEffectLease: mocks.withLease,
  findUsersByKycDocHash: mocks.findDupes,
  setAwarenessFlagForUsers: mocks.setFlags,
}))
vi.mock('@/lib/email', () => ({
  sendCustomAdminEmail: mocks.sendCustom,
  sendKycApprovedEmail: mocks.sendApproved,
  sendKycRejectedEmail: mocks.sendRejected,
}))
vi.mock('@/lib/fraud-lock', () => ({
  lockUsersForReview: mocks.lockUsers,
}))

import {
  deliverPendingKycTerminalSideEffects,
} from '@/lib/kyc-terminal-side-effects'

const claimedApproval = {
  id: 41,
  user_id: 'user-1',
  scan_ref: 'scan-current',
  verdict: 'approved',
  rejection_reason: null,
  document_hash: null,
  document_last4: null,
  demographics: {},
  audit_payload: {},
  status: 'sending',
  provider_idempotency_key: 'kyc-idenfy-v1-stable-key',
  attempts: 1,
  claimed_at: '2026-08-13T20:00:00.000Z',
  next_attempt_at: '2026-08-13T20:00:00.000Z',
  security_processed_at: '2026-08-13T20:00:01.000Z',
  demographics_applied_at: '2026-08-13T20:00:02.000Z',
  audit_logged_at: '2026-08-13T20:00:03.000Z',
  payouts_drained_at: null,
  email_sent_at: null,
  completed_at: null,
  superseded_at: null,
  last_error: null,
  created_at: '2026-08-13T19:59:00.000Z',
  updated_at: '2026-08-13T20:00:00.000Z',
}

const currentApprovedSession = {
  id: 'user-1',
  email: 'trader@example.com',
  name: 'Trader',
  kyc_status: 'approved',
  kyc_provider: 'idenfy',
  kyc_provider_id: 'scan-current',
  kyc_rejected_reason: null,
}

describe('iDenfy terminal side-effect outbox', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.ensureSchemaStrict.mockReset().mockResolvedValue(undefined)
    mocks.withLease.mockReset().mockImplementation(
      async (_userId: string, work: () => Promise<unknown>) => work(),
    )
    mocks.findDupes.mockReset().mockResolvedValue([])
    mocks.setFlags.mockReset().mockResolvedValue(0)
    mocks.lockUsers.mockReset().mockResolvedValue({
      locked: [],
      alreadyLocked: [],
      failed: [],
      excluded: [],
      skipped: [],
    })
    mocks.sendCustom.mockReset().mockResolvedValue({ success: true })
    mocks.sendApproved.mockReset().mockResolvedValue({ success: true })
    mocks.sendRejected.mockReset().mockResolvedValue({ success: true })
  })

  it('re-drives exact-session payout promotion and email with one stable provider key', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [claimedApproval], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentApprovedSession], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ current_session: true, candidates: 2, changed: 2 }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentApprovedSession], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingKycTerminalSideEffects(1)).resolves.toEqual({
      claimed: 1,
      completed: 1,
      failed: 0,
      superseded: 0,
    })
    expect(mocks.withLease).toHaveBeenCalledWith(
      'user-1',
      expect.any(Function),
    )
    expect(mocks.sendApproved).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      'kyc-idenfy-v1-stable-key',
    )

    const payoutWrite = mocks.query.mock.calls[2]
    expect(payoutWrite[0]).toContain("kyc_status, '')) = 'approved'")
    expect(payoutWrite[0]).toContain('kyc_provider_id = $2')
    expect(payoutWrite[0]).toContain("payout_requests.status = 'awaiting_kyc'")
    const completionWrite = mocks.query.mock.calls[6]
    expect(completionWrite[0]).toContain("SET status = 'completed'")
    expect(completionWrite[0]).toContain('AND attempts = $2')
  })

  it('fails visibly and alerts when a prior KYC rejection already rejected payouts', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [claimedApproval], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentApprovedSession], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          current_session: true,
          candidates: 0,
          changed: 0,
          restitution_required: 1,
          restitution_payout_ids: ['payout-1'],
        }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingKycTerminalSideEffects(1)).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
      superseded: 0,
    })
    expect(mocks.sendCustom).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: 'kyc-idenfy-v1-stable-key-payout-restitution-alert',
      subject: expect.stringContaining('Payout restitution required'),
      message: expect.stringContaining('payout-1'),
    }))
    expect(mocks.sendApproved).not.toHaveBeenCalled()
    expect(mocks.query.mock.calls[3][0]).toContain("'payout_restitution_required'")
    expect(mocks.query.mock.calls[4][0]).toContain("SET status = 'failed'")
  })

  it('never acts on an outbox row after support replaced its scanRef', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [claimedApproval], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          ...currentApprovedSession,
          kyc_status: 'pending',
          kyc_provider_id: 'scan-new',
        }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingKycTerminalSideEffects(1)).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 0,
      superseded: 1,
    })
    expect(mocks.sendApproved).not.toHaveBeenCalled()
    expect(mocks.sendRejected).not.toHaveBeenCalled()
    expect(mocks.findDupes).not.toHaveBeenCalled()
    expect(mocks.setFlags).not.toHaveBeenCalled()
    expect(mocks.lockUsers).not.toHaveBeenCalled()
    expect(mocks.query).toHaveBeenCalledTimes(3)
    expect(mocks.query.mock.calls[2][0]).toContain("SET status = 'superseded'")
  })

  it('keeps terminal security and audit evidence after a reset while superseding payout and customer email', async () => {
    const resetAfterTerminalCas = {
      ...claimedApproval,
      document_hash: 'b'.repeat(64),
      document_last4: '9876',
      demographics: { city: 'Old Event City' },
      audit_payload: {
        overall: 'APPROVED',
        final: true,
        fraudTags: ['duplicate-document'],
      },
      security_processed_at: null,
      demographics_applied_at: null,
      audit_logged_at: null,
    }
    const replacementSession = {
      ...currentApprovedSession,
      kyc_status: 'pending',
      kyc_provider_id: 'scan-new',
    }
    mocks.setFlags.mockResolvedValue(2)
    mocks.lockUsers.mockResolvedValue({
      locked: ['user-1', 'user-peer'],
      alreadyLocked: [],
      failed: [],
      excluded: [],
      skipped: [],
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [resetAfterTerminalCas], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [replacementSession], rowCount: 1 })

      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{ id: 'user-peer', email: 'peer@example.com' }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingKycTerminalSideEffects(1)).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 0,
      superseded: 1,
    })

    expect(mocks.findDupes).toHaveBeenCalledWith('b'.repeat(64), 'user-1')
    expect(mocks.setFlags).toHaveBeenCalledWith(
      ['user-1', 'user-peer'],
      'kyc_duplicate_document',
    )
    expect(mocks.lockUsers).toHaveBeenCalledWith(
      ['user-1', 'user-peer'],
      { reason: 'kyc_duplicate_document', actor: 'system:idenfy' },
    )
    expect(mocks.sendCustom).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: 'kyc-idenfy-v1-stable-key-dupe-alert',
    }))

    const fingerprintWrite = mocks.query.mock.calls[2]
    expect(fingerprintWrite[0]).toContain('kyc_provider_id = $2')
    expect(fingerprintWrite[0]).toContain('newer_effect.id > $7')
    expect(fingerprintWrite[1]).toEqual([
      'user-1',
      'scan-current',
      'approved',
      null,
      'b'.repeat(64),
      '9876',
      41,
    ])
    expect(mocks.query.mock.calls[4][1][2]).toBe('kyc-dupe-effect-41')
    expect(mocks.query.mock.calls[6][1][2]).toBe('kyc-terminal-effect-41')
    expect(mocks.query.mock.calls[8][0]).toContain("SET status = 'superseded'")
    expect(mocks.query).toHaveBeenCalledTimes(9)
    expect(mocks.sendApproved).not.toHaveBeenCalled()
    expect(mocks.sendRejected).not.toHaveBeenCalled()
    expect(
      mocks.query.mock.calls.some(call => String(call[0]).includes("$5::jsonb->>'city'")),
    ).toBe(false)
    expect(
      mocks.query.mock.calls.some(call => String(call[0]).includes('payout_requests')),
    ).toBe(false)
  })

  it('keeps a failed email retryable without repeating the completed payout phase', async () => {
    mocks.sendApproved.mockResolvedValue({
      success: false,
      error: 'temporary Resend outage',
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [claimedApproval], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentApprovedSession], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ current_session: true, candidates: 1, changed: 1 }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentApprovedSession], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingKycTerminalSideEffects(1)).resolves.toEqual({
      claimed: 1,
      completed: 0,
      failed: 1,
      superseded: 0,
    })
    const failedWrite = mocks.query.mock.calls[5]
    expect(failedWrite[0]).toContain("SET status = 'failed'")
    expect(failedWrite[0]).toContain('next_attempt_at = NOW()')
    expect(failedWrite[1]).toEqual([
      41,
      1,
      30,
      'temporary Resend outage',
    ])
  })

  it('recovers duplicate-document fraud controls after a crash immediately after terminal CAS', async () => {
    const securityPending = {
      ...claimedApproval,
      document_hash: 'a'.repeat(64),
      document_last4: '1234',
      demographics: { city: 'Los Angeles' },
      audit_payload: {
        overall: 'APPROVED',
        final: true,
        fraudTags: ['clear'],
      },
      security_processed_at: null,
      demographics_applied_at: null,
      audit_logged_at: null,
      payouts_drained_at: null,
      email_sent_at: null,
    }
    mocks.findDupes.mockResolvedValue([
      { id: 'user-peer', email: 'peer@example.com' },
    ])
    mocks.setFlags.mockResolvedValue(2)
    mocks.lockUsers.mockResolvedValue({
      locked: ['user-1', 'user-peer'],
      alreadyLocked: [],
      failed: [],
      excluded: [],
      skipped: [],
    })
    mocks.query
      .mockResolvedValueOnce({ rows: [securityPending], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentApprovedSession], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 'user-1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ current_session: true }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ current_session: true, candidates: 0, changed: 0 }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [currentApprovedSession], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })

    await expect(deliverPendingKycTerminalSideEffects(1)).resolves.toEqual({
      claimed: 1,
      completed: 1,
      failed: 0,
      superseded: 0,
    })

    expect(mocks.findDupes).toHaveBeenCalledWith('a'.repeat(64), 'user-1')
    expect(mocks.setFlags).toHaveBeenCalledWith(
      ['user-1', 'user-peer'],
      'kyc_duplicate_document',
    )
    expect(mocks.lockUsers).toHaveBeenCalledWith(
      ['user-1', 'user-peer'],
      {
        reason: 'kyc_duplicate_document',
        actor: 'system:idenfy',
      },
    )
    expect(mocks.sendCustom).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: 'kyc-idenfy-v1-stable-key-dupe-alert',
      subject: expect.stringContaining('••1234'),
    }))

    expect(mocks.query.mock.calls[2][0]).toContain('kyc_provider_id = $2')
    expect(mocks.query.mock.calls[2][0]).toContain('kyc_doc_hash = $5')
    expect(mocks.query.mock.calls[2][0]).toContain('newer_effect.id > $7')
    expect(mocks.query.mock.calls[3][0]).toContain('matched.document_hash = $1')
    expect(mocks.query.mock.calls[4][0]).toContain('ON CONFLICT (id) DO NOTHING')
    expect(mocks.query.mock.calls[5][0]).toContain('security_processed_at')
    expect(mocks.query.mock.calls[6][0]).toContain('ON CONFLICT (id) DO NOTHING')
    expect(mocks.query.mock.calls[6][1][2]).toBe('kyc-terminal-effect-41')
    expect(mocks.query.mock.calls[7][0]).toContain('audit_logged_at')
    expect(mocks.query.mock.calls[8][0]).toContain("$5::jsonb->>'city'")
    expect(mocks.query.mock.calls[9][0]).toContain('demographics_applied_at')
    expect(mocks.query.mock.calls[14][0]).toContain("SET status = 'completed'")
    expect(mocks.sendApproved).toHaveBeenCalledWith(
      'trader@example.com',
      'Trader',
      'kyc-idenfy-v1-stable-key',
    )
  })

  it('installs a leased bounded recovery queue and cron consumer', () => {
    const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
    const worker = readFileSync(
      resolve(process.cwd(), 'src/lib/kyc-terminal-side-effects.ts'),
      'utf8',
    )
    const cron = readFileSync(
      resolve(process.cwd(), 'src/app/api/cron/run-payout-evals/route.ts'),
      'utf8',
    )
    const email = readFileSync(resolve(process.cwd(), 'src/lib/email.ts'), 'utf8')

    expect(db).toContain('CREATE TABLE IF NOT EXISTS kyc_terminal_side_effect_outbox')
    expect(db).toContain('uq_kyc_terminal_effect_session_verdict')
    expect(db).toContain('kyc_terminal_side_effect_outbox(user_id, scan_ref, verdict)')
    expect(db).toContain('DROP CONSTRAINT IF EXISTS kyc_terminal_side_effect_outbox_user_id_scan_ref_key')
    expect(db).toContain('document_hash VARCHAR(64)')
    expect(db).toContain('security_processed_at TIMESTAMPTZ')
    expect(worker).toContain('FOR UPDATE SKIP LOCKED')
    expect(worker).toContain("INTERVAL '10 minutes'")
    expect(worker).toContain('AND attempts = $2')
    expect(worker).toContain('ON CONFLICT (id) DO NOTHING')
    expect(worker).toContain('kyc_duplicate_document')
    expect(worker).toContain('withKycSessionSideEffectLease(')
    expect(cron).toContain('deliverPendingKycTerminalSideEffects(20)')
    expect(email).toContain('...(idempotencyKey ? { idempotencyKey } : {})')
  })

  it('fails closed if the admin manual-KYC mutation schema is not ready', () => {
    const adminRoute = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/kyc/route.ts'),
      'utf8',
    )

    expect(adminRoute).toContain('ensureSchemaStrict,')
    expect(adminRoute).toContain('await ensureSchemaStrict()')
    expect(adminRoute).not.toContain('await ensureSchema()')
  })
})
