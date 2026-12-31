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

describe('cron confirmed-fraud containment', () => {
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
    mocks.setPayoutAiEvalFailure.mockReset().mockResolvedValue(undefined)
    mocks.runPayoutEvalAndPropose.mockReset().mockResolvedValue({ outcome: 'approved' })
    mocks.applyStoredVerdict.mockReset().mockResolvedValue({ outcome: 'skipped' })
    mocks.applyConfirmedFraudActionCommand.mockReset().mockResolvedValue('applied')
    mocks.repairRejectedConfirmedFraudOutbox.mockReset().mockResolvedValue(true)

    mocks.isPayoutAutoEvalEnabled.mockReset().mockReturnValue(false)
    mocks.isConfirmedFraudAutoFinalizeEnabled.mockReset().mockReturnValue(true)
    mocks.isPayoutRailAutoSendEnabled.mockReset().mockReturnValue(false)
    mocks.recoverConfirmedFraudRailConflictEscalations.mockReset().mockResolvedValue({
      active: 0, attempted: 0, escalated: 0,
      adminNotificationFailures: 0, discordNotificationFailures: 0,
    })
    mocks.retryPendingConfirmedFraudDenialEmails.mockReset().mockResolvedValue({
      attempted: 0, sent: 0, failed: 0, skipped: 0,
    })
    mocks.releaseStaleReservations.mockReset().mockResolvedValue(undefined)
    mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [], rowCount: 0 })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a persisted fraud verdict with NO command is never applied by a cron tick', async () => {

    const res = await GET(request)
    const body = await res.json()
    expect(body.ok).toBe(true)

    expect(body.fraud_action_commands).toMatchObject({ claimed: 0, applied: 0 })

    expect(mocks.applyStoredVerdict).not.toHaveBeenCalled()
  })

  it('consumes exactly the claimed commands when the flag is on', async () => {
    const item = {
      command: { id: 1, payoutRequestId: 'p-1', evalGeneration: 2, action: 'confirmed_fraud_finalize', status: 'pending', authorizedVia: 'admin_eval', authorizedBy: 'admin-1', internalReason: null, customerMessage: null, attempts: 1, createdAt: 'x' },
      payout: { id: 'p-1' },
    }
    mocks.claimPendingConfirmedFraudActionCommands.mockResolvedValue([item])
    const res = await GET(request)
    const body = await res.json()
    expect(mocks.applyConfirmedFraudActionCommand).toHaveBeenCalledTimes(1)
    expect(mocks.applyConfirmedFraudActionCommand).toHaveBeenCalledWith(item)
    expect(body.fraud_action_commands).toMatchObject({ claimed: 1, applied: 1, superseded: 0, retry: 0 })
  })

  it('fail-closed: flag off means commands are not even claimed', async () => {
    mocks.isConfirmedFraudAutoFinalizeEnabled.mockReturnValue(false)
    const res = await GET(request)
    const body = await res.json()
    expect(mocks.claimPendingConfirmedFraudActionCommands).not.toHaveBeenCalled()
    expect(mocks.applyConfirmedFraudActionCommand).not.toHaveBeenCalled()
    expect(body.fraud_action_commands).toMatchObject({ skipped_flag_off: true })

    expect(mocks.retryPendingConfirmedFraudDenialEmails).toHaveBeenCalled()
  })

  it('routes stuck-scan rows to outbox REPAIR, never to verdict application', async () => {
    const rejectedRow = { id: 'p-rejected', status: 'rejected', aiEvalReasonCode: 'fraud_confirmed' }
    mocks.findStuckConfirmedFraudEvals.mockResolvedValue([rejectedRow])
    const res = await GET(request)
    const body = await res.json()
    expect(mocks.repairRejectedConfirmedFraudOutbox).toHaveBeenCalledWith(rejectedRow)
    expect(mocks.applyStoredVerdict).not.toHaveBeenCalled()
    expect(body.fraud_outbox_repair).toMatchObject({ found: 1, repaired: 1 })
  })
})
