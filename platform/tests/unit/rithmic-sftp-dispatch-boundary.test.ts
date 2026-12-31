import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  end: vi.fn(),
  list: vi.fn(),
  mkdir: vi.fn(),
  put: vi.fn(),
  rename: vi.fn(),
}))

vi.mock('ssh2-sftp-client', () => ({
  default: class MockSftpClient {
    connect = mocks.connect
    end = mocks.end
    list = mocks.list
    mkdir = mocks.mkdir
    put = mocks.put
    rename = mocks.rename
  },
}))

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
const testHostKey = `SHA256:${Buffer.alloc(32, 2)
  .toString('base64')
  .replace(/=+$/, '')}`
const releaseCapability = 'risk_containment_write' as const

beforeEach(() => {
  vi.resetModules()
  mocks.connect.mockReset().mockResolvedValue(undefined)
  mocks.end.mockReset().mockResolvedValue(undefined)
  mocks.list.mockReset().mockResolvedValue([])
  mocks.mkdir.mockReset().mockResolvedValue(undefined)
  mocks.put.mockReset().mockResolvedValue(undefined)
  mocks.rename.mockReset().mockResolvedValue(undefined)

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
    RITHMIC_PASSWORD_ENCRYPTION_KEY: 'b'.repeat(64),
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

afterEach(() => {
  for (const key of CONTROL_KEYS) {
    const value = originalControl[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('Rithmic SFTP dispatch boundary', () => {
  it('types filename preparation failures as proven not dispatched', async () => {
    const {
      putAndRename,
      RithmicSftpDispatchError,
      withSftpSession,
    } = await import('../../src/lib/rithmic/sftp')

    const error = await withSftpSession(releaseCapability, (client) =>
      putAndRename(
        client,
        '../unsafe batch.csv',
        'header\nrow\n',
        releaseCapability,
      )).catch((caught) => caught)

    expect(error).toBeInstanceOf(RithmicSftpDispatchError)
    expect(error).toMatchObject({
      name: 'RithmicSftpDispatchError',
      outcome: 'not_dispatched',
      phase: 'prepare',
    })
    expect(mocks.list).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.rename).not.toHaveBeenCalled()
  })

  it('types upload failures as proven not dispatched and never renames', async () => {
    const {
      putAndRename,
      RithmicSftpDispatchError,
      withSftpSession,
    } = await import('../../src/lib/rithmic/sftp')
    const uploadFailure = new Error('socket closed during upload')
    mocks.put.mockRejectedValueOnce(uploadFailure)

    const error = await withSftpSession(releaseCapability, (client) =>
      putAndRename(
        client,
        'PFM.20260730T120000.upload.csv',
        'header\nrow\n',
        releaseCapability,
      )).catch((caught) => caught)

    expect(error).toBeInstanceOf(RithmicSftpDispatchError)
    expect(error).toMatchObject({
      name: 'RithmicSftpDispatchError',
      outcome: 'not_dispatched',
      phase: 'upload',
      cause: uploadFailure,
    })
    expect(mocks.rename).not.toHaveBeenCalled()
  })

  it('types rename failures as unknown outcomes that require reconciliation', async () => {
    const {
      putAndRename,
      RithmicSftpDispatchError,
      withSftpSession,
    } = await import('../../src/lib/rithmic/sftp')
    const renameFailure = new Error('rename acknowledgement lost')
    mocks.rename.mockRejectedValueOnce(renameFailure)

    const error = await withSftpSession(releaseCapability, (client) =>
      putAndRename(
        client,
        'PFM.20260730T120000.rename.csv',
        'header\nrow\n',
        releaseCapability,
      )).catch((caught) => caught)

    expect(mocks.put).toHaveBeenCalledTimes(1)
    expect(error).toBeInstanceOf(RithmicSftpDispatchError)
    expect(error).toMatchObject({
      name: 'RithmicSftpDispatchError',
      outcome: 'unknown_outcome',
      phase: 'rename',
      cause: renameFailure,
    })
  })

  it('returns the exact staging and destination paths after a successful rename', async () => {
    const {
      putAndRename,
      SFTP_FOLDERS,
      withSftpSession,
    } = await import('../../src/lib/rithmic/sftp')
    const filename = 'PFM.20260730T120000.success.csv'
    const destination = 'vendor/coperations'
    const inFlightPath = `${SFTP_FOLDERS.IN_FLIGHT}/${filename}`
    const finalPath = `${destination}/${filename}`

    await expect(
      withSftpSession(releaseCapability, (client) =>
        putAndRename(
          client,
          filename,
          'header\nrow\n',
          releaseCapability,
          destination,
        )),
    ).resolves.toEqual({ inFlightPath, finalPath })

    expect(mocks.put).toHaveBeenCalledWith(
      Buffer.from('header\nrow\n', 'utf8'),
      inFlightPath,
    )
    expect(mocks.rename).toHaveBeenCalledWith(inFlightPath, finalPath)
    expect(mocks.put.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.rename.mock.invocationCallOrder[0])
  })
})
