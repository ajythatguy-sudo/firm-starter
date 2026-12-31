import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RITHMIC_ACKNOWLEDGEMENT_HANDLERS,
  resolveRithmicAcknowledgementHandler,
} from '@/lib/rithmic/acknowledgement'

const mocks = vi.hoisted(() => ({
  listOpen: vi.fn(),
  listDir: vi.fn(),
  getFile: vi.fn(),
  claim: vi.fn(),
  quarantineClaim: vi.fn(),
  markArchiveObserved: vi.fn(),
  recoverReset: vi.fn(),
  touchOutgoing: vi.fn(),
  scrubPendingSecret: vi.fn(),
  markCompleted: vi.fn(),
  markFailed: vi.fn(),
  markNeedsReview: vi.fn(),
  markCycleCompleted: vi.fn(),
  markCycleFailed: vi.fn(),
  markCycleNeedsReview: vi.fn(),
  markAck: vi.fn(),
  createAccount: vi.fn(),
  getUserById: vi.fn(),
  updateUser: vi.fn(),
  sendOpsAlert: vi.fn(),
  getCaseOperationByBatchId: vi.fn(),
  observeCaseTransport: vi.fn(),
  applyPaidResetAck: vi.fn(),
  applyPaidResetReview: vi.fn(),
  applyPaidResetFailure: vi.fn(),
}))

vi.mock('@/lib/rithmic/sftp', () => ({
  SFTP_FOLDERS: {
    COPERATIONS: 'coperations',
    ARCHIVE: 'archive',
    ERRORS: 'errors',
    UNPROCESSED: 'unprocessed',
    REPORT_ACCOUNTS: 'report_accounts',
  },
  isRithmicConfigured: () => true,
  withSftpSession: async (
    _capability: string,
    fn: (client: object) => unknown,
  ) => fn({}),
  requestReport: vi.fn(),
  listDir: mocks.listDir,
  getFile: mocks.getFile,
  deleteReportMarker: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  listOpenRithmicBatches: mocks.listOpen,
  markRithmicBatchCompleted: mocks.markCompleted,
  markRithmicBatchFailed: mocks.markFailed,
  markRithmicBatchNeedsReview: mocks.markNeedsReview,
  markRithmicOutgoingAck: mocks.markAck,
  touchRithmicOutgoingPolled: mocks.touchOutgoing,
  claimRithmicBatchForCompletion: mocks.claim,
  quarantineRithmicBatchClaim: mocks.quarantineClaim,
  markRithmicBatchArchiveObserved: mocks.markArchiveObserved,
  scrubRithmicBatchPendingSecret: mocks.scrubPendingSecret,
  markTradeseaCycleResetBatchCompleted: mocks.markCycleCompleted,
  markTradeseaCycleResetBatchFailed: mocks.markCycleFailed,
  markTradeseaCycleResetBatchNeedsReview: mocks.markCycleNeedsReview,
  createAccount: mocks.createAccount,
  getUserById: mocks.getUserById,
  updateUser: mocks.updateUser,
  upsertTradeseaSnapshot: vi.fn(),
}))

vi.mock('@/lib/rithmic-password-crypto', () => ({
  decryptRithmicPassword: () => 'pending-password',
}))
vi.mock('@/lib/email', () => ({
  sendTradeseaAccountCreatedEmail: vi.fn(),
  sendTradeseaCredentialsEmail: vi.fn(),
}))
vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: () => false,
}))
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: mocks.sendOpsAlert }))
vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaVendorWriteCapability: vi.fn(),
  getTradeseaReleaseDecision: vi.fn((capability: string) => ({
    allowed: true,
    capability,
    ceiling: 'internal_canary',
    reason: 'allowed_internal_canary',
  })),
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorHoldOperationByBatchId: mocks.getCaseOperationByBatchId,
  observeCaseVendorHoldTransport: mocks.observeCaseTransport,
}))

vi.mock('@/lib/tradesea-reset-purchase', () => ({
  recoverTradeseaResetPostRename: mocks.recoverReset,
  applyTradeseaPaidResetAcknowledgement: mocks.applyPaidResetAck,
  applyTradeseaPaidResetReview: mocks.applyPaidResetReview,
  applyTradeseaPaidResetWholeFileFailure: mocks.applyPaidResetFailure,
}))

import { runRithmicPoll } from '@/lib/rithmic/poll'

function batch(opType: string) {
  const payloadJson: Record<string, unknown> = {
    externalAccountId: 'red00000123',
  }
  if (opType === 'reset_cycle_anchor') {
    payloadJson.payoutId = 'payout-1'
    payloadJson.resetGeneration = 1
  }
  if (opType === 'reset_password') {
    payloadJson.credentialUserId = 'user-1'
    payloadJson.externalUserId = 'PFMuser'
    payloadJson.encryptedPassword = 'encrypted'
  }
  return {
    id: `batch-${opType}`,
    opType,
    accountId: 'account-1',
    userId: 'user-1',
    payloadJson,
    status: 'submitted',
    submittedFilename: `${opType}.csv`,
    archiveObservedAt: '2026-07-29T00:00:00.000Z',
  } as any
}

describe('Rithmic acknowledgement registry', () => {
  it('routes exactly one declared operation through grant completion', () => {
    const entries = Object.entries(RITHMIC_ACKNOWLEDGEMENT_HANDLERS)
    expect(entries.filter(([, handler]) => handler === 'grant'))
      .toEqual([['grant_account', 'grant']])
    expect(entries.filter(([, handler]) => handler === 'non_grant').length)
      .toBeGreaterThan(10)
    expect(resolveRithmicAcknowledgementHandler('invented_operation')).toBeNull()
  })
})

describe('Rithmic poll acknowledgement routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getCaseOperationByBatchId.mockResolvedValue(null)
    mocks.claim.mockResolvedValue(true)
    mocks.markCompleted.mockResolvedValue(true)
    mocks.markFailed.mockResolvedValue(true)
    mocks.markNeedsReview.mockResolvedValue(true)
    mocks.markArchiveObserved.mockResolvedValue(true)
    mocks.recoverReset.mockResolvedValue(true)
    mocks.touchOutgoing.mockResolvedValue(undefined)
    mocks.quarantineClaim.mockResolvedValue(true)
    mocks.scrubPendingSecret.mockResolvedValue(undefined)
    mocks.markCycleCompleted.mockResolvedValue(true)
    mocks.markCycleFailed.mockResolvedValue(true)
    mocks.markCycleNeedsReview.mockResolvedValue(true)
    mocks.markAck.mockResolvedValue(undefined)
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      name: 'Trader',
      rithmicUserId: 'PFMuser',
    })
    mocks.updateUser.mockResolvedValue(undefined)
    mocks.sendOpsAlert.mockResolvedValue(undefined)
    mocks.getFile.mockResolvedValue(Buffer.from(''))
  })

  it.each(
    Object.entries(RITHMIC_ACKNOWLEDGEMENT_HANDLERS)
      .filter(([opType, handler]) =>
        handler === 'non_grant' && opType !== 'paid_reset',
      )
      .map(([opType]) => opType),
  )('completes clean %s acknowledgement without grant side effects', async (opType) => {
    const current = batch(opType)
    mocks.listOpen.mockResolvedValue([current])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{
          type: '-',
          name: `coperations_${current.submittedFilename}_20260729_120000`,
        }]
      }
      return []
    })

    const result = await runRithmicPoll()

    expect(mocks.markCompleted).toHaveBeenCalledWith(current.id, 'account-1')
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.markNeedsReview).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 1, rejected: 0 })
  })

  it('quarantines an unknown operation instead of falling into grant completion', async () => {
    const current = batch('invented_operation')
    mocks.listOpen.mockResolvedValue([current])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{
          type: '-',
          name: `coperations_${current.submittedFilename}_20260729_120000`,
        }]
      }
      return []
    })

    const result = await runRithmicPoll()

    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      current.id,
      expect.stringContaining('Unknown Rithmic operation type'),
    )
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1 })
  })

  it('recovers an exact paid reset interrupted after the SFTP rename', async () => {
    const current = {
      ...batch('paid_reset'),
      status: 'pending',
      submittedFilename: null,
      payloadJson: {
        releaseCapability: 'reset_purchase',
        filename: 'paid-reset.csv',
        externalAccountId: 'red00000123',
        acknowledgementProjection: {
          kind: 'tradesea_paid_reset_v1',
          intentId: 'tsr-recovery-1',
          accountId: 'account-1',
        },
      },
    }
    mocks.listOpen.mockResolvedValue([current])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'coperations') {
        return [{ type: '-', name: 'paid-reset.csv' }]
      }
      return []
    })

    const result = await runRithmicPoll()

    expect(mocks.recoverReset).toHaveBeenCalledWith({
      intentId: 'tsr-recovery-1',
      batchId: current.id,
      filename: 'paid-reset.csv',
      evidence: 'coperations',
    })
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, stillPending: 1 })
  })

  it('routes a clean paid-reset archive through the transport-only reducer', async () => {
    const current = batch('paid_reset')
    mocks.listOpen.mockResolvedValue([current])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{
          type: '-',
          name: `coperations_${current.submittedFilename}_20260729_120000`,
        }]
      }
      return []
    })

    const result = await runRithmicPoll()

    expect(mocks.applyPaidResetAck).toHaveBeenCalledWith(current)
    expect(mocks.markCompleted).toHaveBeenCalledWith(
      current.id,
      current.accountId,
    )
    expect(mocks.applyPaidResetReview).not.toHaveBeenCalled()
    expect(mocks.applyPaidResetFailure).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 1, rejected: 0 })
  })

  it('persists paid-reset row-error evidence before its review reducer', async () => {
    const current = batch('paid_reset')
    const archivedAs =
      `coperations_${current.submittedFilename}_20260729_120000`
    mocks.listOpen.mockResolvedValue([current])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{ type: '-', name: archivedAs }]
      }
      if (folder === 'errors') {
        return [{ type: '-', name: `${archivedAs}.err` }]
      }
      return []
    })
    mocks.getFile.mockResolvedValue(Buffer.from('paid reset row rejected'))

    const result = await runRithmicPoll()

    expect(mocks.markAck).toHaveBeenCalledWith(
      current.submittedFilename,
      'archive_observed',
      expect.stringContaining('row errors present'),
    )
    expect(mocks.applyPaidResetReview).toHaveBeenCalledWith(
      current,
      expect.stringContaining('row errors'),
    )
    expect(mocks.markAck.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.applyPaidResetReview.mock.invocationCallOrder[0])
    expect(mocks.markNeedsReview).toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1 })
  })

  it('persists paid-reset whole-file evidence before refund recovery', async () => {
    const current = batch('paid_reset')
    mocks.listOpen.mockResolvedValue([current])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'unprocessed') {
        return [{ type: '-', name: current.submittedFilename }]
      }
      return []
    })

    const result = await runRithmicPoll()

    expect(mocks.markAck).toHaveBeenCalledWith(
      current.submittedFilename,
      'rejected',
      'unprocessed',
    )
    expect(mocks.applyPaidResetFailure).toHaveBeenCalledWith(
      current,
      expect.stringContaining('unprocessed'),
    )
    expect(mocks.markAck.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.applyPaidResetFailure.mock.invocationCallOrder[0])
    expect(mocks.markFailed).toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1 })
  })

  it('never activates a grant whose archive contains row errors', async () => {
    const current = {
      ...batch('grant_account'),
      payloadJson: {
        externalAccountId: 'red00000123',
        accountSize: 50_000,
      },
    }
    mocks.listOpen.mockResolvedValue([current])
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{
          type: '-',
          name: `coperations_${current.submittedFilename}_20260729_120000`,
        }]
      }
      if (folder === 'errors') {
        return [{
          type: '-',
          name: `coperations_${current.submittedFilename}_20260729_120000.err`,
        }]
      }
      return []
    })
    mocks.getFile.mockResolvedValue(Buffer.from('set_rms_account rejected'))

    const result = await runRithmicPoll()

    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      current.id,
      expect.stringContaining('rithmic_row_error'),
    )
    expect(mocks.markNeedsReview.mock.calls[0]?.[1])
      .not.toContain('set_rms_account rejected')
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1 })
  })
})
