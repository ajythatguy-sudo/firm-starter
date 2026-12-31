import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const CONTROL_KEYS = [
  'RITHMIC_TARGET_ENV',
  'RITHMIC_TEST_SFTP_HOST',
  'RITHMIC_TEST_SFTP_PORT',
  'RITHMIC_TEST_SFTP_USER',
  'RITHMIC_TEST_SFTP_HOST_KEY_SHA256',
  'RITHMIC_TEST_IB_ID',
  'RITHMIC_SFTP_HOST',
  'RITHMIC_SFTP_PORT',
  'RITHMIC_SFTP_USER',
  'RITHMIC_SFTP_PASSWORD',
  'RITHMIC_SFTP_HOST_KEY_SHA256',
  'RITHMIC_IB_ID',
  'RITHMIC_PASSWORD_ENCRYPTION_KEY',
  'RITHMIC_OPS_PREFIX',
  'RITHMIC_PATH_PREFIX',
  'RITHMIC_ENV_SUFFIX',
  'RITHMIC_REPORT_SUFFIX',
  'RITHMIC_IN_FLIGHT_FOLDER',
  'RITHMIC_COPERATIONS_FOLDER',
  'RITHMIC_UNPROCESSED_FOLDER',
  'RITHMIC_ARCHIVE_FOLDER',
  'RITHMIC_ERRORS_FOLDER',
  'RITHMIC_AUDIT_TRAIL_FOLDER',
  'RITHMIC_REPORT_ACCOUNTS_FOLDER',
] as const
const originalControl = Object.fromEntries(
  CONTROL_KEYS.map((key) => [key, process.env[key]]),
)
const testHostKey = `SHA256:${Buffer.alloc(32, 1)
  .toString('base64')
  .replace(/=+$/, '')}`

const mocks = vi.hoisted(() => ({
  DispatchError: class MockRithmicSftpDispatchError extends Error {
    constructor(
      message: string,
      public readonly outcome: 'not_dispatched' | 'unknown_outcome',
      public readonly phase: 'connect' | 'prepare' | 'upload' | 'rename',
    ) {
      super(message)
    }
  },
  composeBatch: vi.fn(),
  dispatchFile: vi.fn(),
  createBatch: vi.fn(),
  createOutgoing: vi.fn(),
  markOutgoingAck: vi.fn(),
  markSubmitted: vi.fn(),
  markFailed: vi.fn(),
  markUnknown: vi.fn(),
}))

vi.mock('@/lib/rithmic/composer', () => ({
  composeBatch: mocks.composeBatch,
}))

vi.mock('@/lib/rithmic/sftp', () => ({
  SFTP_FOLDERS: { COPERATIONS: 'RithmicTest/coperations' },
  isRithmicConfigured: () => true,
  makeBatchFilename: () => 'batch.csv',
  dispatchRithmicFile: mocks.dispatchFile,
  RithmicSftpDispatchError: mocks.DispatchError,
}))

vi.mock('@/lib/db', () => ({
  createRithmicBatch: mocks.createBatch,
  createRithmicOutgoingFile: mocks.createOutgoing,
  markRithmicOutgoingAck: mocks.markOutgoingAck,
  markRithmicBatchSubmitted: mocks.markSubmitted,
  markRithmicBatchFailed: mocks.markFailed,
  markRithmicBatchUnknownOutcome: mocks.markUnknown,
}))

import { shipAdminOp } from '@/lib/rithmic/admin-ops'

const account = {
  id: 'account-1',
  userId: 'user-1',
  provider: 'tradesea',
  externalAccountId: 'red00000123',
  externalUserId: 'PFMuser',
} as any

async function ship(
  beforeDispatch?: Parameters<typeof shipAdminOp>[0]['beforeDispatch'],
) {
  return shipAdminOp({
    releaseCapability: 'risk_containment_write',
    account,
    opType: 'modify_account_status',
    ops: [{
      op: 'modify_account',
      fields: [
        'fixture-ib',
        account.externalAccountId,
        '',
        '',
        '',
        '',
        'Inactive',
      ],
    }],
    beforeDispatch,
  })
}

describe('Rithmic admin operation unknown-outcome quarantine', () => {
  beforeAll(() => {
    Object.assign(process.env, {
      RITHMIC_TARGET_ENV: 'test',
      RITHMIC_TEST_SFTP_HOST: 'sftp.test.example',
      RITHMIC_TEST_SFTP_PORT: '22',
      RITHMIC_TEST_SFTP_USER: 'fixture-user',
      RITHMIC_TEST_SFTP_HOST_KEY_SHA256: testHostKey,
      RITHMIC_TEST_IB_ID: 'fixture-ib',
      RITHMIC_SFTP_HOST: 'sftp.test.example',
      RITHMIC_SFTP_PORT: '22',
      RITHMIC_SFTP_USER: 'fixture-user',
      RITHMIC_SFTP_PASSWORD: 'fixture-password',
      RITHMIC_SFTP_HOST_KEY_SHA256: testHostKey,
      RITHMIC_IB_ID: 'fixture-ib',
      RITHMIC_PASSWORD_ENCRYPTION_KEY: 'a'.repeat(64),
      RITHMIC_OPS_PREFIX: 'RithmicTest/',
      RITHMIC_ENV_SUFFIX: '_RithmicTest',
    })
    for (const key of [
      'RITHMIC_PATH_PREFIX',
      'RITHMIC_REPORT_SUFFIX',
      'RITHMIC_IN_FLIGHT_FOLDER',
      'RITHMIC_COPERATIONS_FOLDER',
      'RITHMIC_UNPROCESSED_FOLDER',
      'RITHMIC_ARCHIVE_FOLDER',
      'RITHMIC_ERRORS_FOLDER',
      'RITHMIC_AUDIT_TRAIL_FOLDER',
      'RITHMIC_REPORT_ACCOUNTS_FOLDER',
    ] as const) {
      delete process.env[key]
    }
  })

  afterAll(() => {
    for (const key of CONTROL_KEYS) {
      const value = originalControl[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.composeBatch.mockReturnValue({ csv: 'header\nrow\n', rowCount: 1 })
    mocks.dispatchFile.mockResolvedValue({
      inFlightPath: 'RithmicTest/in_flight/batch.csv',
      finalPath: 'RithmicTest/coperations/batch.csv',
    })
    mocks.createBatch.mockResolvedValue({})
    mocks.createOutgoing.mockResolvedValue({})
    mocks.markOutgoingAck.mockResolvedValue(undefined)
    mocks.markSubmitted.mockResolvedValue(true)
    mocks.markFailed.mockResolvedValue(undefined)
    mocks.markUnknown.mockResolvedValue(true)
  })

  it('records the outgoing-file breadcrumb before the SFTP boundary', async () => {
    await expect(ship()).resolves.toMatchObject({
      ok: true,
      outcome: 'submitted',
      filename: 'batch.csv',
    })

    expect(mocks.createBatch).toHaveBeenCalledWith(expect.objectContaining({
      payloadJson: expect.objectContaining({ filename: 'batch.csv' }),
    }))
    expect(mocks.createOutgoing).toHaveBeenCalledWith(expect.objectContaining({
      filename: 'batch.csv',
      sftpPath: 'RithmicTest/coperations/batch.csv',
      ackState: 'in_flight',
    }))
    expect(mocks.createOutgoing.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.dispatchFile.mock.invocationCallOrder[0])
    expect(mocks.markOutgoingAck).toHaveBeenCalledWith('batch.csv', 'submitted')
    expect(mocks.dispatchFile).toHaveBeenCalledWith(
      'risk_containment_write',
      'batch.csv',
      'header\nrow\n',
    )
  })

  it('binds a domain reservation to the exact durable batch before SFTP', async () => {
    const beforeDispatch = vi.fn().mockResolvedValue(undefined)

    await expect(ship(beforeDispatch)).resolves.toMatchObject({
      ok: true,
      outcome: 'submitted',
    })

    expect(beforeDispatch).toHaveBeenCalledWith({
      batchId: expect.stringMatching(/^rab_/),
      outgoingFileId: expect.stringMatching(/^raf_/),
      filename: 'batch.csv',
      rowCount: 1,
      expectedSftpPath: 'RithmicTest/coperations/batch.csv',
    })
    expect(mocks.createOutgoing.mock.invocationCallOrder[0])
      .toBeLessThan(beforeDispatch.mock.invocationCallOrder[0])
    expect(beforeDispatch.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.dispatchFile.mock.invocationCallOrder[0])
  })

  it('proves non-dispatch when the domain reservation refuses ownership', async () => {
    const beforeDispatch = vi.fn().mockRejectedValue(
      new Error('hold generation changed'),
    )

    await expect(ship(beforeDispatch)).resolves.toMatchObject({
      ok: false,
      outcome: 'not_dispatched',
      transportProof: {
        contract: 'rithmic_sftp_not_dispatched_v1',
        outgoingFileId: expect.stringMatching(/^raf_/),
        batchId: expect.stringMatching(/^rab_/),
        filename: 'batch.csv',
        expectedSftpPath: 'RithmicTest/coperations/batch.csv',
        phase: 'prepare',
        renameAttempted: false,
      },
      error: expect.stringContaining('hold generation changed'),
    })

    expect(mocks.dispatchFile).not.toHaveBeenCalled()
    expect(mocks.markOutgoingAck).toHaveBeenCalledWith(
      'batch.csv',
      'not_dispatched',
      expect.stringContaining('domain reservation failed'),
    )
    expect(mocks.markFailed).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('domain reservation failed'),
    )
    expect(mocks.markUnknown).not.toHaveBeenCalled()
  })

  it('returns a durable exact-file proof for a typed pre-rename SFTP failure', async () => {
    mocks.dispatchFile.mockRejectedValue(
      new mocks.DispatchError(
        'connection refused',
        'not_dispatched',
        'connect',
      ),
    )

    await expect(ship()).resolves.toMatchObject({
      ok: false,
      outcome: 'not_dispatched',
      transportProof: {
        contract: 'rithmic_sftp_not_dispatched_v1',
        outgoingFileId: expect.stringMatching(/^raf_/),
        batchId: expect.stringMatching(/^rab_/),
        filename: 'batch.csv',
        expectedSftpPath: 'RithmicTest/coperations/batch.csv',
        phase: 'connect',
        renameAttempted: false,
      },
    })
    expect(mocks.markOutgoingAck).toHaveBeenCalledWith(
      'batch.csv',
      'not_dispatched',
      expect.stringContaining('connection refused'),
    )
    expect(mocks.markFailed).toHaveBeenCalled()
    expect(mocks.markUnknown).not.toHaveBeenCalled()
  })

  it('quarantines an SFTP exception instead of recording a retryable failure', async () => {
    mocks.dispatchFile.mockRejectedValue(
      new mocks.DispatchError(
        'connection dropped during rename',
        'unknown_outcome',
        'rename',
      ),
    )

    await expect(ship()).resolves.toMatchObject({
      ok: false,
      outcome: 'unknown_outcome',
      error: expect.stringContaining('connection dropped during rename'),
    })

    expect(mocks.markUnknown).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('outcome unknown'),
    )
    expect(mocks.markFailed).not.toHaveBeenCalled()
  })

  it('quarantines a post-rename database failure', async () => {
    mocks.markSubmitted.mockRejectedValue(new Error('database unavailable'))

    await expect(ship()).resolves.toMatchObject({
      ok: false,
      outcome: 'unknown_outcome',
      error: expect.stringContaining('post-SFTP DB write failed'),
    })

    expect(mocks.dispatchFile).toHaveBeenCalledTimes(1)
    expect(mocks.markUnknown).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('database unavailable'),
    )
    expect(mocks.markFailed).not.toHaveBeenCalled()
  })

  it('uses failed only when the pre-SFTP ledger insert proves nothing was dispatched', async () => {
    mocks.createOutgoing.mockRejectedValue(new Error('ledger unavailable'))

    await expect(ship()).resolves.toMatchObject({
      ok: false,
      outcome: 'not_dispatched',
      error: expect.stringContaining('Pre-SFTP'),
    })

    expect(mocks.dispatchFile).not.toHaveBeenCalled()
    expect(mocks.markFailed).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('ledger unavailable'),
    )
    expect(mocks.markUnknown).not.toHaveBeenCalled()
  })

  it('returns a proven pre-dispatch result when the batch insert fails', async () => {
    mocks.createBatch.mockRejectedValue(new Error('batch database unavailable'))

    await expect(ship()).resolves.toMatchObject({
      ok: false,
      outcome: 'not_dispatched',
      error: expect.stringContaining('Pre-SFTP batch insert failed'),
    })

    expect(mocks.createOutgoing).not.toHaveBeenCalled()
    expect(mocks.dispatchFile).not.toHaveBeenCalled()
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(mocks.markUnknown).not.toHaveBeenCalled()
  })
})
