import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { toTraderPayoutDto } from '@/lib/payout-trader-dto'

describe('trader payout DTO', () => {
  it('returns an exact public whitelist and drops compliance, payment, and rail internals', () => {
    const dto = toTraderPayoutDto({
      id: 'payout-1',
      accountId: 'account-1',
      amount: 1500,
      status: 'approved',
      paymentMethod: 'ach',
      tradingDays: 8,
      winningDays: 8,
      reviewedAt: '2026-08-01T01:00:00.000Z',
      paidAt: null,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T01:00:00.000Z',
      mercurySendStatus: 'pendingApproval',
      wiseSendStatus: null,

      adminNotes: 'internal operator note',
      paymentDetails: '{"accountNumber":"123456789"}',
      tradeDataSnapshot: { fills: ['secret'] },
      aiEvalReasoning: 'internal conduct rationale',
      aiEvalMessage: 'internal evaluator copy',
      aiEvalEvidence: { secret: true },
      aiEvalFlags: [{ type: 'internal' }],
      aiEvalError: 'provider stack trace',
      reviewReason: 'integrity',
      mercuryRequestId: 'request-secret',
      mercuryTransactionId: 'transaction-secret',
      mercuryExecutionAttemptId: 'attempt-secret',
      mercurySendFailureReason: 'bank diagnostic',
      wiseTransferId: 'wise-secret',
      wiseExecutionAttemptId: 'wise-attempt-secret',
      wiseSendFailureReason: 'wise diagnostic',
    })

    expect(Object.keys(dto).sort()).toEqual([
      'accountId',
      'amount',
      'createdAt',
      'denialMessage',
      'id',
      'mercurySendStatus',
      'paidAt',
      'paymentMethod',
      'resolutionState',
      'reviewedAt',
      'slaDueAt',
      'status',
      'tradingDays',
      'updatedAt',
      'winningDays',
      'wiseSendStatus',
    ])
    expect(dto.mercurySendStatus).toBe('pendingapproval')

    expect(dto.denialMessage).toBeNull()

    expect(dto.slaDueAt).toBe('2026-08-20T01:00:00.000Z')
    expect(dto.resolutionState).toBeNull()
    expect(JSON.stringify(dto)).not.toContain('secret')
    expect(JSON.stringify(dto)).not.toContain('internal')
    expect(JSON.stringify(dto)).not.toContain('diagnostic')
  })

  it('surfaces a safe firm-owned correction state without evaluator internals', () => {
    const dto = toTraderPayoutDto({
      id: 'payout-legacy',
      accountId: 'account-legacy',
      amount: 1000,
      status: 'rejected',
      paymentMethod: 'ach',
      tradingDays: 0,
      winningDays: 0,
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      aiEvalStatus: 'remediation',
      aiEvalReasoning: 'sensitive internal details',
      aiEvalEvidence: { private: true },
    })

    expect(dto.status).toBe('pending')
    expect(dto.resolutionState).toBe('system_correction')
    expect(JSON.stringify(dto)).not.toContain('sensitive')
    expect(JSON.stringify(dto)).not.toContain('private')
  })

  it('tells a denied trader why, without leaking evaluator internals', () => {
    const dto = toTraderPayoutDto({
      id: 'payout-denied',
      accountId: 'account-denied',
      amount: 900,
      status: 'rejected',
      paymentMethod: 'ach',
      tradingDays: 8,
      winningDays: 5,
      reviewedAt: '2026-08-01T01:00:00.000Z',
      createdAt: '2026-07-28T00:00:00.000Z',
      updatedAt: '2026-08-01T01:00:00.000Z',

      aiEvalDecision: 'DENY',
      aiEvalMessage: 'Your payout was not approved because one trade exceeded the single-trade drawdown limit.',
      aiEvalReasoning: 'internal conduct rationale',
      aiEvalEvidence: { secret: true },
      aiEvalFlags: [{ type: 'internal' }],
      adminNotes: 'internal operator note',
    })

    expect(dto.denialMessage).toBe(
      'Your payout was not approved because one trade exceeded the single-trade drawdown limit.',
    )

    expect(dto.slaDueAt).toBeNull()
    expect(JSON.stringify(dto)).not.toContain('secret')
    expect(JSON.stringify(dto)).not.toContain('internal operator note')
    expect(JSON.stringify(dto)).not.toContain('conduct rationale')
  })

  it('never shows APPROVAL copy as the reason for a hand-rejected payout', () => {

    const dto = toTraderPayoutDto({
      id: 'payout-hand-rejected',
      accountId: 'account-hand-rejected',
      amount: 900,
      status: 'rejected',
      paymentMethod: 'ach',
      tradingDays: 8,
      winningDays: 6,
      reviewedAt: '2026-08-01T01:00:00.000Z',
      createdAt: '2026-07-28T00:00:00.000Z',
      updatedAt: '2026-08-01T01:00:00.000Z',
      aiEvalDecision: 'APPROVE',
      aiEvalMessage: 'Your payout has been approved and is being processed.',
    })

    expect(dto.status).toBe('rejected')
    expect(dto.denialMessage).toBeNull()
    expect(JSON.stringify(dto)).not.toContain('approved and is being processed')
  })

  it('keeps the denial copy out of every non-rejected projection', () => {
    const parked = toTraderPayoutDto({
      id: 'payout-parked',
      accountId: 'account-parked',
      amount: 700,
      status: 'pending_review',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-05T00:00:00.000Z',
      aiEvalMessage: 'draft evaluator copy from an in-flight generation',
    })
    expect(parked.denialMessage).toBeNull()

    expect(parked.slaDueAt).toBeNull()

    const corrected = toTraderPayoutDto({
      id: 'payout-corrected',
      accountId: 'account-corrected',
      amount: 1000,
      status: 'rejected',
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      reviewedAt: '2026-08-01T01:00:00.000Z',
      aiEvalStatus: 'remediation',
      aiEvalMessage: 'stale historical denial copy',
    })

    expect(corrected.resolutionState).toBe('system_correction')
    expect(corrected.denialMessage).toBeNull()
  })

  it('does not expose terminal or failed provider internals as a trader rail stage', () => {
    const dto = toTraderPayoutDto({
      id: 'payout-2',
      accountId: 'account-2',
      amount: 500,
      status: 'approved',
      paymentMethod: 'wise',
      tradingDays: 8,
      winningDays: 6,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      mercurySendStatus: 'failed',
      wiseSendStatus: 'charged_back',
    })

    expect(dto.mercurySendStatus).toBeNull()
    expect(dto.wiseSendStatus).toBeNull()
  })

  it('projects both GET history and POST creation responses through the DTO', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/payouts/route.ts'),
      'utf8',
    )
    expect(route).toContain('payouts.map(payout =>')
    expect(route).toContain('toTraderPayoutDto(payout as unknown')
    expect(route).toContain('payout: toTraderPayoutDto(')
    expect(route).not.toContain('return NextResponse.json({ payouts })')
    expect(route).not.toContain(`success: true,
      payout,`)
  })

  it('never renders a firm-owned correction as a stale trader rejection', () => {
    const tracker = readFileSync(
      resolve(
        process.cwd(),
        'src/components/dashboard-v4/PayoutTracker.tsx',
      ),
      'utf8',
    )
    const history = readFileSync(
      resolve(process.cwd(), 'src/components/dashboard-v4/Payouts.tsx'),
      'utf8',
    )
    expect(tracker).toContain(
      "payout.resolutionState === 'system_correction'",
    )
    expect(tracker).toContain("? 'pending'")

    expect(tracker).toContain('payout.denialMessage')
    expect(history).toContain("label: 'System correction'")
  })
})
