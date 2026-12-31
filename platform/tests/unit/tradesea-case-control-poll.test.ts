import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listOpen: vi.fn(),
  listDir: vi.fn(),
  getFile: vi.fn(),
  getCaseOperationByBatchId: vi.fn(),
  observeCaseTransport: vi.fn(),
  markArchiveObserved: vi.fn(),
  touchCaseSurveillance: vi.fn(),
  claim: vi.fn(),
  markCompleted: vi.fn(),
  markFailed: vi.fn(),
  markNeedsReview: vi.fn(),
  markOutgoingAck: vi.fn(),
  touchOutgoing: vi.fn(),
  quarantineClaim: vi.fn(),
  scrubPendingSecret: vi.fn(),
  applyNonGrant: vi.fn(),
  applyReview: vi.fn(),
  applyWholeFileFailure: vi.fn(),
  resolveHandler: vi.fn(),
  completeGrantSideEffect: vi.fn(),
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
  touchRithmicCaseBatchSurveillance: mocks.touchCaseSurveillance,
  markRithmicOutgoingAck: mocks.markOutgoingAck,
  touchRithmicOutgoingPolled: mocks.touchOutgoing,
  claimRithmicBatchForCompletion: mocks.claim,
  quarantineRithmicBatchClaim: mocks.quarantineClaim,
  scrubRithmicBatchPendingSecret: mocks.scrubPendingSecret,
  createAccount: mocks.completeGrantSideEffect,
  getAccountByIdStrict: mocks.completeGrantSideEffect,
  getUserById: mocks.completeGrantSideEffect,
  updateUser: mocks.completeGrantSideEffect,
  upsertTradeseaSnapshot: mocks.completeGrantSideEffect,
}))

vi.mock('@/lib/case-vendor-hold-ledger', () => ({
  getCaseVendorHoldOperationByBatchId:
    mocks.getCaseOperationByBatchId,
  observeCaseVendorHoldTransport: mocks.observeCaseTransport,
}))

vi.mock('@/lib/rithmic/acknowledgement', () => ({
  resolveRithmicAcknowledgementHandler: mocks.resolveHandler,
  applyRithmicNonGrantAcknowledgement: mocks.applyNonGrant,
  applyRithmicReviewProjection: mocks.applyReview,
  applyRithmicWholeFileFailureProjection:
    mocks.applyWholeFileFailure,
}))

vi.mock('@/lib/rithmic/grant-ack', () => ({
  assertTradeseaFundedEvalMatchesBatch: vi.fn(),
  assertTradeseaGrantAccountMatchesBatch: vi.fn(),
  blocksTradeseaGrantAccountSideEffects: vi.fn(),
  requireTradeseaFundedGrantContract: vi.fn(),
  requireTradeseaGrantAcknowledgementIdentity: vi.fn(),
}))

vi.mock('@/lib/rithmic-password-crypto', () => ({
  decryptRithmicPassword: vi.fn(),
}))
vi.mock('@/lib/email', () => ({
  sendTradeseaAccountCreatedEmail: vi.fn(),
}))
vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: vi.fn(),
  isDiscordConfigured: () => false,
}))
vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaVendorWriteCapability: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
}))

import { runRithmicPoll } from '@/lib/rithmic/poll'

const filename = 'PFM.case-control.csv'
const archiveFilename =
  `coperations_${filename}_20260730_010203`
const csvSha256 = 'a'.repeat(64)
const remoteMtimeMs = Date.parse('2026-07-30T01:02:03.000Z')

function batch(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rab-case-1',
    opType: 'set_liq_only',
    accountId: 'account-1',
    userId: 'user-1',
    status: 'submitted',
    submittedFilename: filename,
    archiveObservedAt: '2026-07-29T00:00:00.000Z',
    archiveObservedFilename: archiveFilename,
    archiveObservedMtimeMs: remoteMtimeMs,
    archiveObservedSizeBytes: 321,
    surveillancePolledAt: null,
    payloadJson: {
      filename,
      releaseCapability: 'case_control_write',
      caseVendorHoldOperationId: 'cvho-case-1',
      csvSha256,
      externalAccountId: 'red00000147',
    },
    ...overrides,
  } as any
}

function operation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cvho-case-1',
    rithmicBatchId: 'rab-case-1',
    rithmicOutgoingFileId: 'rof-case-1',
    filename,
    expectedSftpPath: `coperations/${filename}`,
    ...overrides,
  } as any
}

function remoteFile(
  name: string,
  size = 321,
) {
  return {
    type: '-',
    name,
    modifyTime: remoteMtimeMs,
    size,
  }
}

let archiveEntries: ReturnType<typeof remoteFile>[]
let errorEntries: ReturnType<typeof remoteFile>[]
let unprocessedEntries: ReturnType<typeof remoteFile>[]

describe('Rithmic case-control transport reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    archiveEntries = []
    errorEntries = []
    unprocessedEntries = []
    mocks.listOpen.mockResolvedValue([batch()])
    mocks.getCaseOperationByBatchId.mockResolvedValue(operation())
    mocks.observeCaseTransport.mockResolvedValue({
      disposition: 'recorded',
      operation: operation(),
      retryOperationId: null,
    })
    mocks.markArchiveObserved.mockResolvedValue(true)
    mocks.touchCaseSurveillance.mockResolvedValue(undefined)
    mocks.getFile.mockResolvedValue(Buffer.alloc(0))
    mocks.listDir.mockImplementation(
      async (_client: object, folder: string) => {
        if (folder === 'archive') return archiveEntries
        if (folder === 'errors') return errorEntries
        if (folder === 'unprocessed') return unprocessedEntries
        return []
      },
    )
  })

  it('settles a delayed clean archive idempotently only through the atomic case reducer', async () => {
    archiveEntries = [remoteFile(archiveFilename)]
    mocks.observeCaseTransport
      .mockResolvedValueOnce({
        disposition: 'recorded',
        operation: operation(),
        retryOperationId: null,
      })
      .mockResolvedValueOnce({
        disposition: 'duplicate',
        operation: operation(),
        retryOperationId: null,
      })

    const first = await runRithmicPoll()
    const second = await runRithmicPoll()

    expect(first).toMatchObject({
      processed: 1,
      rejected: 0,
      stillPending: 0,
      errors: [],
    })
    expect(second).toMatchObject({
      processed: 1,
      rejected: 0,
      stillPending: 0,
      errors: [],
    })
    expect(mocks.observeCaseTransport).toHaveBeenCalledTimes(2)
    expect(mocks.observeCaseTransport).toHaveBeenNthCalledWith(
      1,
      {
        operationId: 'cvho-case-1',
        batchId: 'rab-case-1',
        outgoingFileId: 'rof-case-1',
        filename,
        expectedSftpPath: `coperations/${filename}`,
        contentSha256: csvSha256,
        outcome: 'clean_ack',
        evidence: {
          contract: 'rithmic_case_control_transport_v1',
          source: 'archive',
          observedAt: expect.any(String),
          remotePath: `archive/${archiveFilename}`,
          remoteFilename: archiveFilename,
          remoteMtimeMs,
          remoteSizeBytes: 321,
          archiveFilename,
          errorFilename: null,
          errorContentSha256: null,
        },
      },
    )
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.resolveHandler).not.toHaveBeenCalled()
    expect(mocks.applyNonGrant).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
    expect(mocks.markOutgoingAck).not.toHaveBeenCalled()
  })

  it('recovers a rename-before-submitted-write crash from the case payload filename', async () => {
    mocks.listOpen
      .mockResolvedValueOnce([
        batch({
          status: 'pending',
          submittedFilename: null,
          archiveObservedAt: null,
        }),
      ])
      .mockResolvedValueOnce([
        batch({
          status: 'pending',
          submittedFilename: null,
        }),
      ])
    archiveEntries = [remoteFile(archiveFilename)]

    const first = await runRithmicPoll()
    const second = await runRithmicPoll()

    expect(first).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
      errors: [],
    })
    expect(second).toMatchObject({
      processed: 1,
      rejected: 0,
      stillPending: 0,
      errors: [],
    })
    expect(mocks.markArchiveObserved).toHaveBeenCalledWith(
      'rab-case-1',
      {
        filename: archiveFilename,
        remoteMtimeMs,
        remoteSizeBytes: 321,
      },
    )
    expect(mocks.observeCaseTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'cvho-case-1',
        batchId: 'rab-case-1',
        filename,
        outcome: 'clean_ack',
      }),
    )
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })

  it('retains the clean-archive settling delay without entering the generic outgoing ledger', async () => {
    mocks.listOpen.mockResolvedValue([
      batch({ archiveObservedAt: null }),
    ])
    archiveEntries = [remoteFile(archiveFilename)]

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
      errors: [],
    })
    expect(mocks.markArchiveObserved).toHaveBeenCalledWith(
      'rab-case-1',
      {
        filename: archiveFilename,
        remoteMtimeMs,
        remoteSizeBytes: 321,
      },
    )
    expect(mocks.observeCaseTransport).not.toHaveBeenCalled()
    expect(mocks.markOutgoingAck).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
  })

  it('restarts the clean settle window when the archive artifact identity changes', async () => {
    mocks.listOpen.mockResolvedValue([
      batch({
        archiveObservedFilename: 'coperations_old.csv_20260729_010203',
        archiveObservedMtimeMs: remoteMtimeMs - 1_000,
        archiveObservedSizeBytes: 123,
      }),
    ])
    archiveEntries = [remoteFile(archiveFilename)]

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
      errors: [],
    })
    expect(mocks.markArchiveObserved).toHaveBeenCalledWith(
      'rab-case-1',
      {
        filename: archiveFilename,
        remoteMtimeMs,
        remoteSizeBytes: 321,
      },
    )
    expect(mocks.observeCaseTransport).not.toHaveBeenCalled()
  })

  it('lets exact row-error evidence dominate the clean settle window and stores only its hash', async () => {
    const rawError = Buffer.from(
      'sensitive rejected row, account=red00000147',
    )
    const errorFilename = `${archiveFilename}.err`
    mocks.listOpen.mockResolvedValue([
      batch({ archiveObservedAt: null }),
    ])
    archiveEntries = [remoteFile(archiveFilename)]
    errorEntries = [remoteFile(errorFilename, rawError.length)]
    mocks.getFile.mockResolvedValue(rawError)

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      processed: 0,
      rejected: 1,
      stillPending: 0,
      errors: [],
    })
    expect(mocks.observeCaseTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'needs_review',
        evidence: expect.objectContaining({
          contract: 'rithmic_case_control_transport_v1',
          source: 'archive_with_errors',
          archiveFilename,
          errorFilename,
          errorContentSha256: createHash('sha256')
            .update(rawError)
            .digest('hex'),
        }),
      }),
    )
    expect(JSON.stringify(mocks.observeCaseTransport.mock.calls[0]?.[0]))
      .not.toContain(rawError.toString('utf8'))
    expect(mocks.markArchiveObserved).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.applyReview).not.toHaveBeenCalled()
  })

  it('quarantines a delayed row error after clean transport and signed post-ACK settlement', async () => {
    const rawError = Buffer.from('delayed row error')
    const errorFilename = `${archiveFilename}.err`
    mocks.listOpen.mockResolvedValue([
      batch({ status: 'completed' }),
    ])
    mocks.getCaseOperationByBatchId.mockResolvedValue(
      operation({ status: 'acknowledged' }),
    )
    archiveEntries = [remoteFile(archiveFilename)]
    errorEntries = [remoteFile(errorFilename, rawError.length)]
    mocks.getFile.mockResolvedValue(rawError)
    mocks.observeCaseTransport.mockResolvedValue({
      disposition: 'conflicting_duplicate',
      operation: operation({ status: 'needs_review' }),
      retryOperationId: null,
    })

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      processed: 0,
      rejected: 1,
      stillPending: 0,
    })
    expect(result.errors[0]?.error).toContain(
      'identity or outcome conflicted',
    )
    expect(mocks.observeCaseTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'needs_review',
        evidence: expect.objectContaining({
          errorFilename,
          errorContentSha256: createHash('sha256')
            .update(rawError)
            .digest('hex'),
        }),
      }),
    )
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.applyReview).not.toHaveBeenCalled()
  })

  it('gives exact unprocessed evidence priority over an archive and settles immediately', async () => {
    const rawError = Buffer.from('whole file rejected')
    const errorFilename = `${filename}.err`
    archiveEntries = [remoteFile(archiveFilename)]
    unprocessedEntries = [remoteFile(filename, 200)]
    errorEntries = [remoteFile(errorFilename, rawError.length)]
    mocks.getFile.mockResolvedValue(rawError)

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      processed: 0,
      rejected: 1,
      stillPending: 0,
      errors: [],
    })
    expect(mocks.observeCaseTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'rejected',
        evidence: {
          contract: 'rithmic_case_control_transport_v1',
          source: 'unprocessed_files',
          observedAt: expect.any(String),
          remotePath: `unprocessed/${filename}`,
          remoteFilename: filename,
          remoteMtimeMs,
          remoteSizeBytes: 200,
          archiveFilename: null,
          errorFilename,
          errorContentSha256: createHash('sha256')
            .update(rawError)
            .digest('hex'),
        },
      }),
    )
    expect(mocks.markArchiveObserved).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.applyWholeFileFailure).not.toHaveBeenCalled()
    expect(mocks.markFailed).not.toHaveBeenCalled()
  })

  it('quarantines wrong correlation via the case reducer without generic fallback', async () => {
    mocks.getCaseOperationByBatchId.mockResolvedValue(
      operation({
        rithmicBatchId: 'rab-wrong',
        filename: 'wrong.csv',
        expectedSftpPath: 'coperations/wrong.csv',
      }),
    )
    mocks.observeCaseTransport.mockResolvedValue({
      disposition: 'conflicting_duplicate',
      operation: operation({ status: 'needs_review' }),
      retryOperationId: null,
    })
    archiveEntries = [remoteFile(archiveFilename)]

    const result = await runRithmicPoll()

    expect(mocks.observeCaseTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'cvho-case-1',
        batchId: 'rab-case-1',
        filename,
        expectedSftpPath: `coperations/${filename}`,
      }),
    )
    expect(result).toMatchObject({
      processed: 0,
      rejected: 1,
      stillPending: 0,
    })
    expect(result.errors[0]?.error).toContain('identity or outcome conflicted')
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.resolveHandler).not.toHaveBeenCalled()
    expect(mocks.applyNonGrant).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })

  it('does not accept a broad archive prefix as case-control evidence', async () => {
    archiveEntries = [
      remoteFile(`${archiveFilename}_not-an-exact-archive`),
    ]

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
      errors: [],
    })
    expect(mocks.observeCaseTransport).not.toHaveBeenCalled()
    expect(mocks.markArchiveObserved).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.touchOutgoing).not.toHaveBeenCalled()
  })

  it('surveils an unchanged completed case batch without replaying completion', async () => {
    mocks.listOpen.mockResolvedValue([
      batch({ status: 'completed' }),
    ])
    mocks.getCaseOperationByBatchId.mockResolvedValue(
      operation({ status: 'acknowledged' }),
    )
    mocks.observeCaseTransport.mockResolvedValue({
      disposition: 'duplicate',
      operation: operation({ status: 'acknowledged' }),
      retryOperationId: null,
    })
    archiveEntries = [remoteFile(archiveFilename)]

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      scanned: 1,
      processed: 0,
      rejected: 0,
      stillPending: 0,
      errors: [],
    })
    expect(mocks.observeCaseTransport).toHaveBeenCalledTimes(1)
    expect(mocks.touchCaseSurveillance)
      .toHaveBeenCalledWith('rab-case-1')
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })

  it('fails closed when a case-control payload has no owned operation', async () => {
    mocks.getCaseOperationByBatchId.mockResolvedValue(null)
    archiveEntries = [remoteFile(archiveFilename)]

    const result = await runRithmicPoll()

    expect(result).toMatchObject({
      processed: 0,
      rejected: 0,
      stillPending: 1,
    })
    expect(result.errors[0]?.error).toContain(
      'no matching hold operation',
    )
    expect(mocks.observeCaseTransport).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(mocks.resolveHandler).not.toHaveBeenCalled()
    expect(mocks.markCompleted).not.toHaveBeenCalled()
  })
})
