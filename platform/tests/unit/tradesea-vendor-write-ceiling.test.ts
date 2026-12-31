import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'

import { grantTradeseaAccount } from '@/lib/rithmic/grant'
import { shipAdminOp } from '@/lib/rithmic/admin-ops'
import {
  createRithmicHostVerifier,
  deleteFile,
  putAndRename,
} from '@/lib/rithmic/sftp'
import {
  assertTradeseaVendorWriteCapability,
  TradeseaReleaseDeniedError,
} from '@/lib/tradesea-release-policy'

const env = process.env as Record<string, string | undefined>
const CONTROL_KEYS = [
  'VERCEL_ENV',
  'NEXT_PUBLIC_VERCEL_ENV',
  'NODE_ENV',
  'RITHMIC_TARGET_ENV',
  'RITHMIC_OPS_PREFIX',
  'RITHMIC_PATH_PREFIX',
  'RITHMIC_ENV_SUFFIX',
  'RITHMIC_REPORT_SUFFIX',
  'RITHMIC_PRODUCTION_SFTP_HOST',
  'RITHMIC_PRODUCTION_SFTP_PORT',
  'RITHMIC_PRODUCTION_SFTP_USER',
  'RITHMIC_PRODUCTION_SFTP_HOST_KEY_SHA256',
  'RITHMIC_PRODUCTION_IB_ID',
  'RITHMIC_TEST_SFTP_HOST',
  'RITHMIC_TEST_SFTP_PORT',
  'RITHMIC_TEST_SFTP_USER',
  'RITHMIC_TEST_SFTP_HOST_KEY_SHA256',
  'RITHMIC_TEST_IB_ID',
  'RITHMIC_SFTP_HOST',
  'RITHMIC_SFTP_PORT',
  'RITHMIC_SFTP_HOST_KEY_SHA256',
  'RITHMIC_SFTP_USER',
  'RITHMIC_SFTP_PASSWORD',
  'RITHMIC_IB_ID',
  'RITHMIC_PASSWORD_ENCRYPTION_KEY',
  'RITHMIC_IN_FLIGHT_FOLDER',
  'RITHMIC_COPERATIONS_FOLDER',
  'RITHMIC_UNPROCESSED_FOLDER',
  'RITHMIC_ARCHIVE_FOLDER',
  'RITHMIC_ERRORS_FOLDER',
  'RITHMIC_AUDIT_TRAIL_FOLDER',
  'RITHMIC_REPORT_ACCOUNTS_FOLDER',
  'TRADESEA_RELEASE_CEILING',
  'TRADESEA_CUSTOMER_PURCHASE_ENABLED',
] as const
const original = Object.fromEntries(CONTROL_KEYS.map((key) => [key, env[key]]))

beforeEach(() => {
  for (const key of CONTROL_KEYS) delete env[key]
  env.NODE_ENV = 'test'
})

afterAll(() => {
  for (const key of CONTROL_KEYS) {
    const value = original[key]
    if (value === undefined) delete env[key]
    else env[key] = value
  }
})

describe('TradeSea low-level vendor-write ceiling', () => {
  it('blocks a direct grant before configuration, database, or SFTP work', async () => {
    await expect(grantTradeseaAccount({
      releaseCapability: 'funded_auto_grant',
      user: {
        id: 'user-1',
        email: 'internal@example.com',
      } as any,
      accountSize: 50_000,
      accountType: 'funded',
      billingStyle: 'standard',
    })).rejects.toBeInstanceOf(TradeseaReleaseDeniedError)
  })

  it('blocks a direct expansive admin operation at the shared primitive', async () => {
    await expect(shipAdminOp({
      releaseCapability: 'admin_expansive_write',
      account: {
        id: 'account-1',
        userId: 'user-1',
      } as any,
      opType: 'reset_password',
      ops: [],
    })).rejects.toBeInstanceOf(TradeseaReleaseDeniedError)
  })

  it('blocks a customer write at the final SFTP boundary before client methods run', async () => {
    const client = {
      mkdir: vi.fn(),
      put: vi.fn(),
      rename: vi.fn(),
    }

    await expect(putAndRename(
      client as any,
      'PFM.20260729.120000.00000001.csv',
      'test',
      'customer_self_service_write',
    )).rejects.toBeInstanceOf(TradeseaReleaseDeniedError)

    expect(client.mkdir).not.toHaveBeenCalled()
    expect(client.put).not.toHaveBeenCalled()
    expect(client.rename).not.toHaveBeenCalled()
  })

  it('rejects a read capability passed directly to the batch-write primitive', async () => {
    const client = {
      mkdir: vi.fn(),
      put: vi.fn(),
      rename: vi.fn(),
    }

    await expect(putAndRename(
      client as any,
      'PFM.20260729.120000.00000001.csv',
      'test',
      'background_vendor_read' as any,
    )).rejects.toThrow(
      'Rithmic put-and-rename rejects non-mutation capability background_vendor_read',
    )

    expect(client.mkdir).not.toHaveBeenCalled()
    expect(client.put).not.toHaveBeenCalled()
    expect(client.rename).not.toHaveBeenCalled()
  })

  it('checks target attestation before deleting a remote file', async () => {
    env.VERCEL_ENV = 'production'
    env.RITHMIC_TARGET_ENV = 'test'
    const client = { delete: vi.fn() }

    await expect(deleteFile(
      client as any,
      'RithmicTest/in_flight/stale.csv',
      'risk_containment_write',
    )).rejects.toBeInstanceOf(TradeseaReleaseDeniedError)

    expect(client.delete).not.toHaveBeenCalled()
  })

  it('allows release-level containment against a non-production test target', () => {
    const digest = createHash('sha256').update('test-host-key').digest()
    Object.assign(env, {
      RITHMIC_TARGET_ENV: 'test',
      RITHMIC_TEST_SFTP_HOST: 'test.example.test',
      RITHMIC_TEST_SFTP_PORT: '22',
      RITHMIC_TEST_SFTP_USER: 'test-user',
      RITHMIC_TEST_SFTP_HOST_KEY_SHA256:
        `SHA256:${digest.toString('base64').replace(/=+$/, '')}`,
      RITHMIC_TEST_IB_ID: 'test-ib',
      RITHMIC_SFTP_HOST: 'test.example.test',
      RITHMIC_SFTP_PORT: '22',
      RITHMIC_SFTP_USER: 'test-user',
      RITHMIC_SFTP_PASSWORD: 'test-password',
      RITHMIC_SFTP_HOST_KEY_SHA256:
        `SHA256:${digest.toString('base64').replace(/=+$/, '')}`,
      RITHMIC_IB_ID: 'test-ib',
      RITHMIC_PASSWORD_ENCRYPTION_KEY: 'b'.repeat(64),
    })

    expect(() => assertTradeseaVendorWriteCapability('risk_containment_write'))
      .not.toThrow()
  })

  it('refuses a production vendor write without the full attested configuration', () => {
    env.VERCEL_ENV = 'production'
    env.RITHMIC_TARGET_ENV = 'production'

    expect(() => assertTradeseaVendorWriteCapability('risk_containment_write'))
      .toThrow(TradeseaReleaseDeniedError)
  })

  it('accepts a containment write only with the complete production target identity', () => {
    const digest = createHash('sha256').update('production-host-key').digest()
    Object.assign(env, {
      VERCEL_ENV: 'production',
      RITHMIC_TARGET_ENV: 'production',
      RITHMIC_OPS_PREFIX: '',
      RITHMIC_ENV_SUFFIX: '',
      RITHMIC_PRODUCTION_SFTP_HOST: 'approved.example.test',
      RITHMIC_PRODUCTION_SFTP_PORT: '22',
      RITHMIC_PRODUCTION_SFTP_USER: 'production-user',
      RITHMIC_PRODUCTION_SFTP_HOST_KEY_SHA256:
        `SHA256:${digest.toString('base64').replace(/=+$/, '')}`,
      RITHMIC_PRODUCTION_IB_ID: 'approved-ib',
      RITHMIC_SFTP_HOST: 'approved.example.test',
      RITHMIC_SFTP_PORT: '22',
      RITHMIC_SFTP_HOST_KEY_SHA256:
        `SHA256:${digest.toString('base64').replace(/=+$/, '')}`,
      RITHMIC_SFTP_USER: 'production-user',
      RITHMIC_SFTP_PASSWORD: 'production-password',
      RITHMIC_IB_ID: 'approved-ib',
      RITHMIC_PASSWORD_ENCRYPTION_KEY: 'a'.repeat(64),
    })

    expect(() => assertTradeseaVendorWriteCapability('risk_containment_write'))
      .not.toThrow()
  })

  it('never lets a non-production deployment point at the production target', () => {
    env.VERCEL_ENV = 'preview'
    env.RITHMIC_TARGET_ENV = 'production'

    expect(() => assertTradeseaVendorWriteCapability('risk_containment_write'))
      .toThrow(TradeseaReleaseDeniedError)
  })

  it('fails closed on an unknown vendor target label', () => {
    env.VERCEL_ENV = 'preview'
    env.RITHMIC_TARGET_ENV = 'prod'

    expect(() => assertTradeseaVendorWriteCapability('risk_containment_write'))
      .toThrow(TradeseaReleaseDeniedError)
  })

  it('verifies the SSH handshake hash against the configured OpenSSH fingerprint', () => {
    const hostKey = Buffer.from('fixture-rithmic-host-public-key')
    const digest = createHash('sha256').update(hostKey).digest()
    const fingerprint = `SHA256:${digest.toString('base64').replace(/=+$/, '')}`
    const verifier = createRithmicHostVerifier(fingerprint)

    expect(verifier).not.toBeNull()
    expect(verifier?.(digest.toString('hex'))).toBe(true)
    expect(verifier?.(Buffer.alloc(32, 7).toString('hex'))).toBe(false)
    expect(verifier?.('not-a-sha256-hash')).toBe(false)
    expect(createRithmicHostVerifier('SHA256:not-valid')).toBeNull()
  })
})
