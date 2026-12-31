import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listOpenRithmicBatches: vi.fn(),
  listDir: vi.fn(),
  getFile: vi.fn(),
  claim: vi.fn(),
  quarantineClaim: vi.fn(),
  markArchiveObserved: vi.fn(),
  scrubPendingSecret: vi.fn(),
  markCompleted: vi.fn(),
  markFailed: vi.fn(),
  markNeedsReview: vi.fn(),
  markCycleCompleted: vi.fn(),
  markCycleFailed: vi.fn(),
  markCycleNeedsReview: vi.fn(),
  markAck: vi.fn(),
  sendOpsAlert: vi.fn(),
  getCaseOperationByBatchId: vi.fn(),
  observeCaseTransport: vi.fn(),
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
  deleteFile: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  listOpenRithmicBatches: mocks.listOpenRithmicBatches,
  markRithmicBatchCompleted: mocks.markCompleted,
  markRithmicBatchFailed: mocks.markFailed,
  markRithmicBatchNeedsReview: mocks.markNeedsReview,
  markRithmicOutgoingAck: mocks.markAck,
  touchRithmicOutgoingPolled: vi.fn(),
  claimRithmicBatchForCompletion: mocks.claim,
  quarantineRithmicBatchClaim: mocks.quarantineClaim,
  markRithmicBatchArchiveObserved: mocks.markArchiveObserved,
  scrubRithmicBatchPendingSecret: mocks.scrubPendingSecret,
  markTradeseaCycleResetBatchCompleted: mocks.markCycleCompleted,
  markTradeseaCycleResetBatchFailed: mocks.markCycleFailed,
  markTradeseaCycleResetBatchNeedsReview: mocks.markCycleNeedsReview,
  createAccount: vi.fn(),
  getUserById: vi.fn(),
  updateUser: vi.fn(),
  upsertTradeseaSnapshot: vi.fn(),
}))

vi.mock('@/lib/email', () => ({ sendTradeseaAccountCreatedEmail: vi.fn() }))
vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: () => false,
}))
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: mocks.sendOpsAlert }))
vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaVendorWriteCapability: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorHoldOperationByBatchId: mocks.getCaseOperationByBatchId,
  observeCaseVendorHoldTransport: mocks.observeCaseTransport,
}))

import { runRithmicPoll } from '@/lib/rithmic/poll'

const batch = {
  id: 'rab-reset-1',
  opType: 'reset_cycle_anchor',
  accountId: 'account-1',
  userId: 'user-1',
  payloadJson: {
    externalAccountId: 'PFM0001',
    payoutId: 'payout-1',
    resetGeneration: 1,
  },
  status: 'submitted',
  createdAt: '2026-07-20T00:00:00.000Z',
  submittedAt: '2026-07-20T00:00:00.000Z',
  submittedFilename: 'reset.csv',
  archiveObservedAt: '2026-07-20T00:00:00.000Z',
  completedAt: null,
  failedAt: null,
  lastError: null,
  attempts: 1,
} as any

describe('Tradesea paid-cycle reset polling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getCaseOperationByBatchId.mockResolvedValue(null)
    mocks.listOpenRithmicBatches.mockResolvedValue([batch])
    mocks.claim.mockResolvedValue(true)
    mocks.markCompleted.mockResolvedValue(true)
    mocks.markFailed.mockResolvedValue(true)
    mocks.markNeedsReview.mockResolvedValue(true)
    mocks.quarantineClaim.mockResolvedValue(true)
    mocks.markArchiveObserved.mockResolvedValue(true)
    mocks.scrubPendingSecret.mockResolvedValue(undefined)
    mocks.markCycleCompleted.mockResolvedValue(true)
    mocks.markCycleFailed.mockResolvedValue(true)
    mocks.markCycleNeedsReview.mockResolvedValue(true)
    mocks.markAck.mockResolvedValue(undefined)
    mocks.sendOpsAlert.mockResolvedValue(undefined)
    mocks.getFile.mockResolvedValue(Buffer.from(''))
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{ type: '-', name: 'coperations_reset.csv_20260720_120000' }]
      }
      return []
    })
  })

  it('completes a clean archived reset without running grant side effects', async () => {
    const result = await runRithmicPoll()

    expect(mocks.markCompleted).toHaveBeenCalledWith('rab-reset-1', 'account-1')
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 1, rejected: 0, stillPending: 0 })
  })

  it('quarantines an archived reset with any row error without automatic retry', async () => {
    mocks.listDir.mockImplementation(async (_client: object, folder: string) => {
      if (folder === 'archive') {
        return [{ type: '-', name: 'coperations_reset.csv_20260720_120000' }]
      }
      if (folder === 'errors') {
        return [{ type: '-', name: 'coperations_reset.csv_20260720_120000.err' }]
      }
      return []
    })
    mocks.getFile.mockResolvedValue(Buffer.from('equity_run rejected'))

    const result = await runRithmicPoll()

    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      'rab-reset-1',
      expect.stringContaining('rithmic_row_error'),
    )
    expect(mocks.markNeedsReview.mock.calls[0]?.[1])
      .not.toContain('equity_run rejected')
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(result).toMatchObject({ processed: 0, rejected: 1, stillPending: 0 })
  })
})
