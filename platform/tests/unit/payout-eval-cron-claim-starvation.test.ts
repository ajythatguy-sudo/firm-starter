import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyCronAuth: vi.fn(),
  ensureSchema: vi.fn(),
  releaseStalePayoutAiEvalLeases: vi.fn(),
  claimPayoutsForAiEval: vi.fn(),
  findStuckCompleteEvals: vi.fn(),
  findStuckConfirmedFraudEvals: vi.fn(),
  claimPendingConfirmedFraudActionCommands: vi.fn(),
  claimPendingPayoutDispatchCommands: vi.fn(),
  getPayoutRequestById: vi.fn(),
  markPayoutActionCommandApplied: vi.fn(),
  markPayoutActionCommandSuperseded: vi.fn(),
  schedulePayoutDispatchCommandRetry: vi.fn(),
  claimAndRequeueStrictDataGapDecisionCorrection: vi.fn(),
  findWcEodRecoveryCandidates: vi.fn(),
  findWealthchartsT1ReevalCandidates: vi.fn(),
  findBarsVendorFailureReevalCandidates: vi.fn(),
  findStaleRevisionReevalCandidates: vi.fn(),
  requeuePayoutAiEval: vi.fn(),
  setPayoutAiEvalFailure: vi.fn(),
  runPayoutEvalAndPropose: vi.fn(),
  applyStoredVerdict: vi.fn(),
  applyConfirmedFraudActionCommand: vi.fn(),
  repairRejectedConfirmedFraudOutbox: vi.fn(),
  isPayoutAutoEvalEnabled: vi.fn(),
  isConfirmedFraudAutoFinalizeEnabled: vi.fn(),
  isPayoutRailAutoSendEnabled: vi.fn(),
  recoverConfirmedFraudRailConflictEscalations: vi.fn(),
  retryPendingConfirmedFraudDenialEmails: vi.fn(),
  releaseStaleReservations: vi.fn(),
  sqlQuery: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: mocks.verifyCronAuth }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady: mocks.ensureSchema,
  releaseStalePayoutAiEvalLeases: mocks.releaseStalePayoutAiEvalLeases,
  claimPayoutsForAiEval: mocks.claimPayoutsForAiEval,
  findStuckCompleteEvals: mocks.findStuckCompleteEvals,
  findStuckConfirmedFraudEvals: mocks.findStuckConfirmedFraudEvals,
  claimPendingConfirmedFraudActionCommands: mocks.claimPendingConfirmedFraudActionCommands,
  claimPendingPayoutDispatchCommands: mocks.claimPendingPayoutDispatchCommands,
  getPayoutRequestById: mocks.getPayoutRequestById,
  markPayoutActionCommandApplied: mocks.markPayoutActionCommandApplied,
  markPayoutActionCommandSuperseded: mocks.markPayoutActionCommandSuperseded,
  schedulePayoutDispatchCommandRetry: mocks.schedulePayoutDispatchCommandRetry,
  claimAndRequeueStrictDataGapDecisionCorrection: mocks.claimAndRequeueStrictDataGapDecisionCorrection,
  findWcEodRecoveryCandidates: mocks.findWcEodRecoveryCandidates,
  findWealthchartsT1ReevalCandidates: mocks.findWealthchartsT1ReevalCandidates,
  findBarsVendorFailureReevalCandidates: mocks.findBarsVendorFailureReevalCandidates,
  findStaleRevisionReevalCandidates: mocks.findStaleRevisionReevalCandidates,
  requeuePayoutAiEval: mocks.requeuePayoutAiEval,
  setPayoutAiEvalFailure: mocks.setPayoutAiEvalFailure,
}))
vi.mock('@/lib/payout-ai-pipeline', () => ({
  runPayoutEvalAndPropose: mocks.runPayoutEvalAndPropose,
  applyStoredVerdict: mocks.applyStoredVerdict,
  applyConfirmedFraudActionCommand: mocks.applyConfirmedFraudActionCommand,
  repairRejectedConfirmedFraudOutbox: mocks.repairRejectedConfirmedFraudOutbox,
  isPayoutAutoEvalEnabled: mocks.isPayoutAutoEvalEnabled,
  isConfirmedFraudAutoFinalizeEnabled: mocks.isConfirmedFraudAutoFinalizeEnabled,
  isPayoutRailAutoSendEnabled: mocks.isPayoutRailAutoSendEnabled,
  recoverConfirmedFraudRailConflictEscalations: mocks.recoverConfirmedFraudRailConflictEscalations,
  retryPendingConfirmedFraudDenialEmails: mocks.retryPendingConfirmedFraudDenialEmails,
}))
vi.mock('@/lib/cost-tracker', () => ({
  releaseStaleReservations: mocks.releaseStaleReservations,
}))
vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))

import { GET } from '@/app/api/cron/run-payout-evals/route'

const request = {
  nextUrl: new URL('https://pilot.test/api/cron/run-payout-evals'),
} as any

function payout(id: string) {
  return { id, aiEvalAttempts: 1 } as any
}

describe('payout evaluator cron claim ordering', () => {
  beforeEach(() => {
    mocks.verifyCronAuth.mockReset().mockReturnValue(true)
    mocks.ensureSchema.mockReset().mockResolvedValue(undefined)
    mocks.releaseStalePayoutAiEvalLeases.mockReset().mockResolvedValue([])
    mocks.claimPayoutsForAiEval.mockReset().mockResolvedValue([])
    mocks.findStuckCompleteEvals.mockReset().mockResolvedValue([])
    mocks.findStuckConfirmedFraudEvals.mockReset().mockResolvedValue([])
    mocks.claimPendingConfirmedFraudActionCommands.mockReset().mockResolvedValue([])
    mocks.claimPendingPayoutDispatchCommands.mockReset().mockResolvedValue([])
    mocks.getPayoutRequestById.mockReset().mockResolvedValue(null)
    mocks.markPayoutActionCommandApplied.mockReset().mockResolvedValue(undefined)
    mocks.markPayoutActionCommandSuperseded.mockReset().mockResolvedValue(undefined)
    mocks.schedulePayoutDispatchCommandRetry.mockReset().mockResolvedValue(undefined)
    mocks.claimAndRequeueStrictDataGapDecisionCorrection.mockReset().mockResolvedValue(null)
    mocks.findWcEodRecoveryCandidates.mockReset().mockResolvedValue([])
    mocks.findWealthchartsT1ReevalCandidates.mockReset().mockResolvedValue([])
    mocks.findBarsVendorFailureReevalCandidates.mockReset().mockResolvedValue([])
    mocks.findStaleRevisionReevalCandidates.mockReset().mockResolvedValue([])
    mocks.requeuePayoutAiEval.mockReset().mockResolvedValue({
      requeued: true,
      previousStatus: 'pending',
      previousReasonCode: 'evidence_pending_data_unverifiable',
      userId: 'user-1',
      amount: 1_500,
    })
    mocks.setPayoutAiEvalFailure.mockReset().mockResolvedValue(undefined)
    mocks.runPayoutEvalAndPropose.mockReset().mockResolvedValue({ outcome: 'approved' })
    mocks.applyStoredVerdict.mockReset().mockResolvedValue({ outcome: 'skipped' })
    mocks.applyConfirmedFraudActionCommand.mockReset().mockResolvedValue('applied')
    mocks.repairRejectedConfirmedFraudOutbox.mockReset().mockResolvedValue(true)
    mocks.isPayoutAutoEvalEnabled.mockReset().mockReturnValue(true)
    mocks.isConfirmedFraudAutoFinalizeEnabled.mockReset().mockReturnValue(true)
    mocks.isPayoutRailAutoSendEnabled.mockReset().mockReturnValue(false)
    mocks.recoverConfirmedFraudRailConflictEscalations.mockReset().mockResolvedValue({
      active: 0,
      attempted: 0,
      escalated: 0,
      adminNotificationFailures: 0,
      discordNotificationFailures: 0,
    })
    mocks.retryPendingConfirmedFraudDenialEmails.mockReset().mockResolvedValue({
      attempted: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
    })
    mocks.releaseStaleReservations.mockReset().mockResolvedValue(undefined)
    mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [], rowCount: 0 })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('evaluates each payout before claiming the next one', async () => {
    const events: string[] = []
    const queued = [payout('payout-1'), payout('payout-2')]
    mocks.claimPayoutsForAiEval.mockImplementation(async (limit: number) => {
      events.push(`claim:${limit}`)
      const next = queued.shift()
      return next ? [next] : []
    })
    mocks.runPayoutEvalAndPropose.mockImplementation(async (claimed: any) => {
      events.push(`eval:${claimed.id}`)
      return { outcome: 'approved' }
    })
    vi.spyOn(Date, 'now').mockReturnValue(1_000)

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      processed: 2,
      approved: 2,
    })
    expect(events).toEqual([
      'claim:1',
      'eval:payout-1',
      'claim:1',
      'eval:payout-2',
      'claim:1',
    ])
    expect(mocks.claimPayoutsForAiEval.mock.calls.every(([limit]) => limit === 1)).toBe(true)
  })

  it('does not claim an unstarted tail row after the soft time budget is spent', async () => {
    let nowMs = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    mocks.claimPayoutsForAiEval
      .mockResolvedValueOnce([payout('slow-payout')])
      .mockResolvedValueOnce([payout('must-remain-unclaimed')])
    mocks.runPayoutEvalAndPropose.mockImplementation(async () => {
      nowMs += 240_000
      return { outcome: 'evidence_pending' }
    })

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      processed: 1,
      evidence_pending: 1,
    })
    expect(mocks.claimPayoutsForAiEval).toHaveBeenCalledTimes(1)
    expect(mocks.claimPayoutsForAiEval).toHaveBeenCalledWith(1)
  })

  it('keeps the master switch ahead of ordinary claims and evaluations', async () => {
    mocks.isPayoutAutoEvalEnabled.mockReturnValue(false)
    mocks.releaseStalePayoutAiEvalLeases.mockResolvedValue([
      { payoutRequestId: 'stale-running', evalGeneration: 7 },
    ])
    vi.spyOn(Date, 'now').mockReturnValue(1_000)

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      processed: 0,
      stale_eval_leases_released: 1,
      skipped: 'payout_auto_eval_enabled=false (automatic evaluator paused; payouts remain queued)',
    })
    expect(mocks.claimPayoutsForAiEval).not.toHaveBeenCalled()
    expect(mocks.runPayoutEvalAndPropose).not.toHaveBeenCalled()
    expect(mocks.findStuckCompleteEvals).not.toHaveBeenCalled()
    expect(mocks.releaseStaleReservations).not.toHaveBeenCalled()
    expect(mocks.releaseStalePayoutAiEvalLeases).toHaveBeenCalledWith(20)
  })

  it('replays a pending payout when another run already recovered its EOD ledger date', async () => {
    mocks.findWcEodRecoveryCandidates.mockResolvedValue([{
      reportDate: '2026-07-01',
      payoutIds: ['payout-eod'],
      probeRequired: false,
      priorOutcome: 'ok',
    }])
    vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      wc_eod_recovery_dates: 1,
      wc_eod_recovery_probed: 0,
      wc_eod_recovery_requeued: 1,
      wc_eod_recovery_failed: 0,
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(mocks.requeuePayoutAiEval).toHaveBeenCalledWith('payout-eod')
  })

  it('keeps same-attempt provider-advanced callback authority after a late decision change', async () => {
    const attempt = 'wise-attempt-provider-advanced'
    mocks.isPayoutRailAutoSendEnabled.mockImplementation(
      (rail: string) => rail === 'wise',
    )
    mocks.claimPendingPayoutDispatchCommands.mockResolvedValue([{
      id: 417,
      payoutRequestId: 'payout-provider-advanced',
      evalGeneration: 9,
      paymentRail: 'wise',
      executionAttemptId: attempt,
    }])
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-provider-advanced',
      status: 'rejected',
      approvalMode: 'automatic_release',
      aiEvalGeneration: 9,
      aiEvalDecision: 'DENY',
      wiseTransferId: 'wise-transfer-provider-advanced',
      wiseExecutionAttemptId: attempt,
      mercuryRequestId: null,
      mercuryTransactionId: null,
      mercuryExecutionAttemptId: null,
    })
    vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    const response = await GET(request)

    await expect(response.json()).resolves.toMatchObject({
      payment_dispatch_commands: {
        claimed: 1,
        applied: 1,
        superseded: 0,
      },
    })
    expect(mocks.markPayoutActionCommandApplied).toHaveBeenCalledWith(417)
    expect(mocks.markPayoutActionCommandSuperseded).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
