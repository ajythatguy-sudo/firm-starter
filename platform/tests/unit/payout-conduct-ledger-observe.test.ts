import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getComplianceStrikeStats: vi.fn(),
  recordComplianceWarning: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.query } }))
vi.mock('@/lib/db', () => ({
  setPayoutAiEvalResult: vi.fn(),
  setPayoutAiEvalPending: vi.fn(),
  setPayoutAiEvalFailure: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getComplianceStrikeStats: mocks.getComplianceStrikeStats,
  recordComplianceWarning: mocks.recordComplianceWarning,
  userHasChargebackOrFraudFlag: vi.fn(),
  parkPayoutForReview: vi.fn(),
  mintConfirmedFraudActionCommand: vi.fn(),
  markPendingFraudCommandAppliedForPayout: vi.fn(),
  markPayoutActionCommandApplied: vi.fn(),
  markPayoutActionCommandSuperseded: vi.fn(),
  recordPayoutActionCommandError: vi.fn(),
}))
vi.mock('@/lib/email', () => ({
  sendAdminPayoutAutoActionEmail: vi.fn(),
  sendPayoutApprovedEmail: vi.fn(),
  sendPayoutFraudDeniedEmail: vi.fn(),
  sendPayoutRejectedEmail: vi.fn(),
}))
vi.mock('@/lib/discord-bot-client', () => ({
  postEscalationAlert: vi.fn(),
  postPayoutAutoDenyAlert: vi.fn(),
  postPayoutAutoApproveAlert: vi.fn(),
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: vi.fn() }))
vi.mock('@/lib/payoutEvents', () => ({
  recordPayoutTransition: vi.fn(),
  claimStageEmail: vi.fn(),
}))

import {
  applyRepeatConductLedger,
  commitFirstOffenseConductWarning,
} from '@/lib/payout-ai-pipeline'

const input = (mode: 'enforce' | 'observe') => ({
  payout: { id: 'payout-1', userId: 'user-1', accountId: 'account-1' },
  conductFlags: { warn_flag_names: ['doubling_down'], doubling_down: { hardDoublings: 2 } },
  decision: 'APPROVE' as any,
  reviewReason: 'integrity' as any,
  violationsSummary: null,
  recommendedMessage: null,
  mode,
})

describe('applyRepeatConductLedger observe mode', () => {
  beforeEach(() => {
    mocks.recordComplianceWarning.mockReset().mockResolvedValue({ id: 1 })
    mocks.getComplianceStrikeStats.mockReset()
  })

  it('gap-A escalation: identical DENY decision in both modes, strike write only in enforce', async () => {
    mocks.getComplianceStrikeStats.mockResolvedValue({ openCount: 1, openTypes: ['doubling_down'], lifetimeCount: 1 })

    const enforced = await applyRepeatConductLedger(input('enforce'))
    expect(enforced.decision).toBe('DENY')
    expect(enforced.warningEscalatedToDeny).toBe(true)
    expect(mocks.recordComplianceWarning).toHaveBeenCalledTimes(1)

    mocks.recordComplianceWarning.mockClear()
    const observed = await applyRepeatConductLedger(input('observe'))
    expect(observed.decision).toBe('DENY')
    expect(observed.warningEscalatedToDeny).toBe(true)
    expect(mocks.recordComplianceWarning).not.toHaveBeenCalled()
  })

  it('lifetime threshold stays payout-APPROVE and emits a separate ban signal', async () => {
    mocks.getComplianceStrikeStats.mockResolvedValue({ openCount: 0, openTypes: [], lifetimeCount: 2 })

    const observed = await applyRepeatConductLedger(input('observe'))
    expect(observed.decision).toBe('APPROVE')
    expect(observed.escalatedToBanReview).toBe(true)
    expect(mocks.recordComplianceWarning).not.toHaveBeenCalled()
  })

  it('first offense still surfaces the pending warning for the caller in both modes', async () => {
    mocks.getComplianceStrikeStats.mockResolvedValue({ openCount: 0, openTypes: [], lifetimeCount: 0 })

    const observed = await applyRepeatConductLedger(input('observe'))
    expect(observed.decision).toBe('APPROVE')
    expect(observed.pendingFirstOffenseWarning).not.toBeNull()
    expect(mocks.recordComplianceWarning).not.toHaveBeenCalled()
  })

  it('a strike-ledger lookup failure machine-pends an APPROVE but cannot soften a DENY', async () => {
    mocks.getComplianceStrikeStats.mockRejectedValue(
      new Error('warning ledger unavailable'),
    )

    const approvable = await applyRepeatConductLedger(input('enforce'))
    expect(approvable).toMatchObject({
      decision: 'REVIEW',
      reviewReason: 'data_unverifiable',
      pendingFirstOffenseWarning: null,
    })

    const exactDeny = await applyRepeatConductLedger({
      ...input('enforce'),
      decision: 'DENY' as any,
    })
    expect(exactDeny.decision).toBe('DENY')
  })

  it('a failed warning write machine-pends a warning-bearing APPROVE', async () => {
    mocks.getComplianceStrikeStats.mockResolvedValue({
      openCount: 0,
      openTypes: [],

      lifetimeCount: 2,
    })
    mocks.recordComplianceWarning.mockResolvedValue(null)

    const result = await applyRepeatConductLedger(input('enforce'))
    expect(result).toMatchObject({
      decision: 'REVIEW',
      reviewReason: 'data_unverifiable',
      warningPersistenceFailed: true,
      escalatedToBanReview: false,
    })
    expect(result.recommendedMessage).toBeNull()
  })

  it('a failed strike side-effect never softens a proven repeat DENY', async () => {
    mocks.getComplianceStrikeStats.mockResolvedValue({
      openCount: 1,
      openTypes: ['doubling_down'],
      lifetimeCount: 1,
    })
    mocks.recordComplianceWarning.mockResolvedValue(null)

    const result = await applyRepeatConductLedger(input('enforce'))
    expect(result).toMatchObject({
      decision: 'DENY',
      warningEscalatedToDeny: true,
      warningPersistenceFailed: true,
    })
  })
})

describe('first-offense warning commit boundary', () => {
  const warning = {
    userId: 'user-1',
    accountId: 'account-1',
    payoutRequestId: 'payout-1',
    warningType: 'doubling_down' as const,
    detail: 'first offense',
    conductPayload: { hardDoublings: 2 },
  }
  const persistedWarning = {
    id: 77,
    userId: 'user-1',
    accountId: 'account-1',
    payoutRequestId: 'payout-1',
    warningType: 'doubling_down',
    severity: 'warn',
    detail: 'first offense',
    conductPayload: { hardDoublings: 2 },
    issuedAt: '2026-08-01T00:00:00.000Z',
    resolvedAt: null,
    resolvedBy: null,
    resolutionReason: null,
    createdAt: '2026-08-01T00:00:00.000Z',
  }

  beforeEach(() => {
    mocks.recordComplianceWarning.mockReset()
    mocks.getComplianceStrikeStats.mockReset()
  })

  it('does not interpret a failed warning write as first-offense grace', async () => {
    mocks.recordComplianceWarning.mockResolvedValue(null)

    await expect(commitFirstOffenseConductWarning({
      payout: { id: 'payout-1', userId: 'user-1' },
      warning,
    })).resolves.toEqual({
      outcome: 'evidence_pending',
      failedStage: 'warning_write',
      detail: expect.stringContaining('Automatic retry scheduled'),
    })
    expect(mocks.getComplianceStrikeStats).not.toHaveBeenCalled()
  })

  it('does not interpret a failed repeat-ledger recheck as zero warnings', async () => {
    mocks.recordComplianceWarning.mockResolvedValue(persistedWarning)
    mocks.getComplianceStrikeStats.mockRejectedValue(
      new Error('read timeout'),
    )

    await expect(commitFirstOffenseConductWarning({
      payout: { id: 'payout-1', userId: 'user-1' },
      warning,
    })).resolves.toEqual({
      outcome: 'evidence_pending',
      failedStage: 'repeat_ledger_recheck',
      detail: expect.stringContaining('Automatic retry scheduled'),
    })
  })

  it('returns exact concurrent-warning facts only after both operations succeed', async () => {
    mocks.recordComplianceWarning.mockResolvedValue(persistedWarning)
    mocks.getComplianceStrikeStats.mockResolvedValue({
      openCount: 1,
      openTypes: ['bot_like_execution'],
      lifetimeCount: 1,
    })

    await expect(commitFirstOffenseConductWarning({
      payout: { id: 'payout-1', userId: 'user-1' },
      warning,
    })).resolves.toMatchObject({
      outcome: 'ready',
      warning: persistedWarning,
      otherWarningStats: {
        openCount: 1,
        openTypes: ['bot_like_execution'],
      },
    })
    expect(mocks.getComplianceStrikeStats).toHaveBeenCalledWith({
      userId: 'user-1',
      excludePayoutRequestId: 'payout-1',
      throwOnError: true,
    })
  })

  it('wires either commit failure to machine-pending before terminal approval', () => {
    const source = readFileSync(
      new URL('../../src/lib/payout-ai-pipeline.ts', import.meta.url),
      'utf8',
    )
    const commit = source.indexOf(
      'const warningCommit = await commitFirstOffenseConductWarning',
    )
    const pending = source.indexOf(
      "if (warningCommit.outcome === 'evidence_pending')",
      commit,
    )
    const review = source.indexOf('return reviewPayout(', pending)
    const approval = source.indexOf(
      'const approvalApplication = await applyTerminalPayoutApproval',
      commit,
    )
    expect(commit).toBeGreaterThan(0)
    expect(pending).toBeGreaterThan(commit)
    expect(review).toBeGreaterThan(pending)
    expect(approval).toBeGreaterThan(review)

    const route = readFileSync(
      new URL(
        '../../src/app/api/admin/payouts/evaluate/[payoutId]/route.ts',
        import.meta.url,
      ),
      'utf8',
    )
    const routeCommit = route.indexOf(
      'const warningCommit = await commitFirstOffenseConductWarning',
    )
    const routePending = route.indexOf(
      "if (warningCommit.outcome === 'evidence_pending')",
      routeCommit,
    )
    const routePersist = route.indexOf(
      'const pendingEvidence =',
      routeCommit,
    )
    expect(routeCommit).toBeGreaterThan(0)
    expect(routePending).toBeGreaterThan(routeCommit)
    expect(route).toContain(
      "parsed.review_reason = 'data_unverifiable'",
    )
    expect(route).toContain(
      'warningCommit.otherWarningStats.openCount > 0',
    )
    expect(routePersist).toBeGreaterThan(routePending)
    expect(route).not.toContain(
      'repeat-conduct ledger failed (leaving base verdict)',
    )
  })

  it('makes warning insertion idempotent without turning a committed retry into permanent pending', () => {
    const source = readFileSync(
      new URL('../../src/lib/db.ts', import.meta.url),
      'utf8',
    )
    const start = source.indexOf(
      'export async function recordComplianceWarning',
    )
    const end = source.indexOf(
      'export async function getActiveWarningsByUser',
      start,
    )
    const block = source.slice(start, end)
    expect(block).toContain('WITH inserted_warning AS')
    expect(block).toContain('SELECT * FROM inserted_warning')
    expect(block).toContain('SELECT existing_warning.*')
    expect(block).toContain(
      'existing_warning.payout_request_id = $3',
    )
    expect(block).toContain('existing_warning.warning_type = $4')
  })
})
