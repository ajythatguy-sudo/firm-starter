import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listOpen: vi.fn(),
  listDir: vi.fn(),
  getFile: vi.fn(),
  claim: vi.fn(),
  quarantineClaim: vi.fn(),
  markArchiveObserved: vi.fn(),
  markCompleted: vi.fn(),
  markFailed: vi.fn(),
  markNeedsReview: vi.fn(),
  markAck: vi.fn(),
  scrubPendingSecret: vi.fn(),
  createAccount: vi.fn(),
  getAccountByExternalAccountId: vi.fn(),
  updateAccount: vi.fn(),
  getUserById: vi.fn(),
  updateUser: vi.fn(),
  applyReviewProjection: vi.fn(),
  sendAccountCreatedEmail: vi.fn(),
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
  deleteReportMarker: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  listOpenRithmicBatches: mocks.listOpen,
  markRithmicBatchCompleted: mocks.markCompleted,
  markRithmicBatchFailed: mocks.markFailed,
  markRithmicBatchNeedsReview: mocks.markNeedsReview,
  markRithmicBatchArchiveObserved: mocks.markArchiveObserved,
  markRithmicOutgoingAck: mocks.markAck,
  touchRithmicOutgoingPolled: vi.fn(),
  claimRithmicBatchForCompletion: mocks.claim,
  quarantineRithmicBatchClaim: mocks.quarantineClaim,
  scrubRithmicBatchPendingSecret: mocks.scrubPendingSecret,
  createAccount: mocks.createAccount,
  getAccountByExternalAccountId: mocks.getAccountByExternalAccountId,
  updateAccount: mocks.updateAccount,
  getUserById: mocks.getUserById,
  updateUser: mocks.updateUser,
  upsertTradeseaSnapshot: vi.fn(),
  resolveActivationStatusForRow: vi.fn(),
}))

vi.mock('@/lib/rithmic/acknowledgement', () => ({
  resolveRithmicAcknowledgementHandler: vi.fn(() => 'grant'),
  applyRithmicNonGrantAcknowledgement: vi.fn(),
  applyRithmicReviewProjection: mocks.applyReviewProjection,
  applyRithmicWholeFileFailureProjection: vi.fn(),
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorHoldOperationByBatchId: mocks.getCaseOperationByBatchId,
  observeCaseVendorHoldTransport: mocks.observeCaseTransport,
}))

vi.mock('@/lib/rithmic-password-crypto', () => ({
  decryptRithmicPassword: vi.fn(() => 'pending-password'),
}))

vi.mock('@/lib/email', () => ({
  sendTradeseaAccountCreatedEmail: mocks.sendAccountCreatedEmail,
}))

vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: () => false,
}))

vi.mock('@/lib/ops-alert', () => ({
  sendOpsAlert: mocks.sendOpsAlert,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaVendorWriteCapability: vi.fn(),
  getTradeseaReleaseDecision: vi.fn((capability: string) => ({
    allowed: true,
    capability,
    ceiling: 'internal_canary',
    reason: 'allowed_internal_canary',
  })),
}))

import { runRithmicPoll } from '@/lib/rithmic/poll'

const submittedGrant = {
  id: 'rab-delayed-error-1',
  opType: 'grant_account',
  accountId: 'account-1',
  userId: 'user-1',
  status: 'submitted',
  submittedFilename: 'grant.csv',
  archiveObservedAt: null,
  payloadJson: {
    accountSize: 50_000,
    accountType: 'evaluation',
    billingStyle: 'standard',
    releaseCapability: 'new_eval_purchase',
    externalAccountId: 'red00000147',
    externalUserId: 'PFMuser',
    encryptedPassword: 'encrypted-pending-secret',
  },
} as any

describe('Rithmic archive settling with delayed row-error evidence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getCaseOperationByBatchId.mockResolvedValue(null)
    mocks.claim.mockResolvedValue(true)
    mocks.quarantineClaim.mockResolvedValue(true)
    mocks.markArchiveObserved.mockResolvedValue(true)
    mocks.markCompleted.mockResolvedValue(true)
    mocks.markFailed.mockResolvedValue(true)
    mocks.markNeedsReview.mockResolvedValue(true)
    mocks.markAck.mockResolvedValue(undefined)
    mocks.scrubPendingSecret.mockResolvedValue(undefined)
    mocks.applyReviewProjection.mockResolvedValue(undefined)
    mocks.sendOpsAlert.mockResolvedValue(undefined)
    mocks.getFile.mockResolvedValue(Buffer.from('grant row rejected'))
  })

  it('does not apply the first clean archive sighting and quarantines a delayed .err on the next poll', async () => {
    let pollPass = 1
    mocks.listOpen
      .mockResolvedValueOnce([submittedGrant])
      .mockResolvedValueOnce([{
        ...submittedGrant,
        archiveObservedAt: new Date().toISOString(),
      }])
    mocks.listDir.mockImplementation(
      async (_client: object, folder: string) => {
        if (folder === 'archive') {
          return [{
            type: '-',
            name: 'coperations_grant.csv_20260730_010000',
          }]
        }
        if (folder === 'errors' && pollPass === 2) {
          return [{
            type: '-',
            name: 'coperations_grant.csv_20260730_010000.err',
          }]
        }
        return []
      },
    )

    const first = await runRithmicPoll()

    expect(first).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
    })
    expect(mocks.markArchiveObserved)
      .toHaveBeenCalledWith(submittedGrant.id)
    expect(mocks.markAck).toHaveBeenCalledWith(
      submittedGrant.submittedFilename,
      'archive_observed',
      expect.stringContaining('awaiting a second clean observation'),
    )
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()

    pollPass = 2
    const second = await runRithmicPoll()

    expect(second).toMatchObject({
      processed: 0,
      rejected: 1,
      stillPending: 0,
    })
    expect(mocks.claim).toHaveBeenCalledTimes(1)
    expect(mocks.applyReviewProjection).toHaveBeenCalledWith(
      expect.objectContaining({ id: submittedGrant.id }),
      expect.stringContaining(
        'Rithmic archived grant_account with row errors',
      ),
    )
    expect(mocks.markNeedsReview).toHaveBeenCalledWith(
      submittedGrant.id,
      expect.stringContaining(
        'Rithmic archived grant_account with row errors',
      ),
    )
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(mocks.scrubPendingSecret).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
  })
})
