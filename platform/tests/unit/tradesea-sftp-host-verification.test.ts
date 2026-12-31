import { createHash } from 'node:crypto'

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
vi.mock('@/lib/tradesea-release-policy-core', () => ({
  assertTradeseaVendorWriteCapability: vi.fn(),
  isTradeseaVendorMutationCapability: (capability: string) =>
    capability !== 'background_vendor_read'
    && capability !== 'customer_vendor_read',
}))

const CONTROL_KEYS = [
  'RITHMIC_SFTP_HOST',
  'RITHMIC_SFTP_PORT',
  'RITHMIC_SFTP_USER',
  'RITHMIC_SFTP_PASSWORD',
  'RITHMIC_TARGET_ENV',
  'RITHMIC_SFTP_HOST_KEY_SHA256',
] as const
const original = Object.fromEntries(
  CONTROL_KEYS.map((key) => [key, process.env[key]]),
)

beforeEach(() => {
  vi.resetModules()
  mocks.connect.mockReset().mockResolvedValue(undefined)
  mocks.end.mockReset().mockResolvedValue(undefined)
  mocks.list.mockReset().mockResolvedValue([])
  mocks.mkdir.mockReset().mockResolvedValue(undefined)
  mocks.put.mockReset().mockResolvedValue(undefined)
  mocks.rename.mockReset().mockResolvedValue(undefined)
  for (const key of CONTROL_KEYS) delete process.env[key]
})

afterEach(() => {
  for (const key of CONTROL_KEYS) {
    const value = original[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('Rithmic production SSH host verification', () => {
  it('installs the SHA-256 verifier on the actual client connection', async () => {
    const hostKey = Buffer.from('fixture-rithmic-production-host-key')
    const digest = createHash('sha256').update(hostKey).digest()
    process.env.RITHMIC_SFTP_HOST = 'sftp.production.example'
    process.env.RITHMIC_SFTP_PORT = '22'
    process.env.RITHMIC_SFTP_USER = 'fixture-user'
    process.env.RITHMIC_SFTP_PASSWORD = 'fixture-password'
    process.env.RITHMIC_TARGET_ENV = 'production'
    process.env.RITHMIC_SFTP_HOST_KEY_SHA256 =
      `SHA256:${digest.toString('base64').replace(/=+$/, '')}`

    const { withSftpSession } = await import('@/lib/rithmic/sftp')
    await withSftpSession('background_vendor_read', async () => 'ok')

    expect(mocks.connect).toHaveBeenCalledTimes(1)
    const config = mocks.connect.mock.calls[0][0]
    expect(config).toMatchObject({
      host: 'sftp.production.example',
      port: 22,
      username: 'fixture-user',
      hostHash: 'sha256',
    })
    expect(config.password).toBe('fixture-password')
    expect(config.hostVerifier).toEqual(expect.any(Function))
    expect(config.hostVerifier(digest.toString('hex'))).toBe(true)
    expect(config.hostVerifier(Buffer.alloc(32, 1).toString('hex'))).toBe(false)
  })

  it('refuses a production session before connect when the fingerprint is invalid', async () => {
    process.env.RITHMIC_SFTP_HOST = 'sftp.production.example'
    process.env.RITHMIC_SFTP_USER = 'fixture-user'
    process.env.RITHMIC_SFTP_PASSWORD = 'fixture-password'
    process.env.RITHMIC_TARGET_ENV = 'production'
    process.env.RITHMIC_SFTP_HOST_KEY_SHA256 = 'SHA256:not-valid'

    const { withSftpSession } = await import('@/lib/rithmic/sftp')
    await expect(withSftpSession('background_vendor_read', async () => 'never'))
      .rejects.toThrow(/valid RITHMIC_SFTP_HOST_KEY_SHA256/)

    expect(mocks.connect).not.toHaveBeenCalled()
  })

  it('does not expose raw mutation methods to a read-only session callback', async () => {
    const hostKey = Buffer.from('fixture-rithmic-production-host-key')
    const digest = createHash('sha256').update(hostKey).digest()
    process.env.RITHMIC_SFTP_HOST = 'sftp.production.example'
    process.env.RITHMIC_SFTP_USER = 'fixture-user'
    process.env.RITHMIC_SFTP_PASSWORD = 'fixture-password'
    process.env.RITHMIC_TARGET_ENV = 'production'
    process.env.RITHMIC_SFTP_HOST_KEY_SHA256 =
      `SHA256:${digest.toString('base64').replace(/=+$/, '')}`

    const { withSftpSession } = await import('@/lib/rithmic/sftp')
    await withSftpSession('background_vendor_read', async (client) => {
      await expect(client.put(Buffer.from('unsafe'), '/coperations/unsafe.csv'))
        .rejects.toThrow('capability-scoped session forbids direct client.put()')
    })

    expect(mocks.put).not.toHaveBeenCalled()
  })

  it('binds a batch-write helper to the exact capability admitted for the session', async () => {
    const hostKey = Buffer.from('fixture-rithmic-test-host-key')
    const digest = createHash('sha256').update(hostKey).digest()
    process.env.RITHMIC_SFTP_HOST = 'sftp.test.example'
    process.env.RITHMIC_SFTP_USER = 'fixture-user'
    process.env.RITHMIC_SFTP_PASSWORD = 'fixture-password'
    process.env.RITHMIC_TARGET_ENV = 'test'
    process.env.RITHMIC_SFTP_HOST_KEY_SHA256 =
      `SHA256:${digest.toString('base64').replace(/=+$/, '')}`

    const { putAndRename, withSftpSession } = await import('@/lib/rithmic/sftp')
    await withSftpSession('test_conformance_write', async (client) => {
      await expect(putAndRename(
        client,
        'PFM.20260729.120000.00000001.csv',
        'add_account,fixture',
        'risk_containment_write',
      )).rejects.toThrow(
        'session capability mismatch: admitted test_conformance_write, received risk_containment_write',
      )

      await putAndRename(
        client,
        'PFM.20260729.120000.00000002.csv',
        'add_account,fixture',
        'test_conformance_write',
      )
    })

    expect(mocks.put).toHaveBeenCalledTimes(1)
    expect(mocks.rename).toHaveBeenCalledTimes(1)
  })
})
