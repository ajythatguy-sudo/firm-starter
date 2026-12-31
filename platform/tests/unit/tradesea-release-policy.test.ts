import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import releasePermitConfig from '../../config/tradesea-release-permits.json'
import {
  assertTradeseaReleaseCapability,
  assertTradeseaVendorWriteCapability,
  canAcceptTradeseaCustomerPurchase,
  canFinalizeTradeseaCaseRelease,
  getTradeseaReleaseDecision,
  resolveCheckoutAccountProvider,
  resolvePayoutProviderAttribution,
  TRADESEA_PRODUCTION_TRANSPORT_ATTESTATION_READY,
  TradeseaReleaseDeniedError,
} from '@/lib/tradesea-release-policy'

const env = process.env as Record<string, string | undefined>
const CONTROL_KEYS = [
  'TRADESEA_RELEASE_CEILING',
  'TRADESEA_CUSTOMER_PURCHASE_ENABLED',
  'TRADESEA_PAYOUT_AUTOMATION_ENABLED',
  'TRADESEA_PAYOUT_DISPATCH_ENABLED',
  'TRADESEA_PAYOUT_MODE',
  'TRADESEA_CASE_RELEASE_FINALIZATION_ENABLED',
  'VERCEL_ENV',
  'NEXT_PUBLIC_VERCEL_ENV',
  'VERCEL_GIT_COMMIT_SHA',
  'GITHUB_SHA',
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
] as const
const original = Object.fromEntries(CONTROL_KEYS.map((key) => [key, env[key]]))

beforeEach(() => {
  for (const key of CONTROL_KEYS) delete env[key]
})

afterAll(() => {
  for (const key of CONTROL_KEYS) {
    const value = original[key]
    if (value === undefined) delete env[key]
    else env[key] = value
  }
})

describe('TradeSea server release policy', () => {
  it('ships with a checked-in Coming Soon posture and no customer permits', () => {
    expect(releasePermitConfig).toEqual({
      posture: 'coming_soon',
      permits: [],
    })
    expect(TRADESEA_PRODUCTION_TRANSPORT_ATTESTATION_READY).toBe(true)
  })

  it('defaults to a Coming Soon ceiling and denies customer money', () => {
    expect(canAcceptTradeseaCustomerPurchase()).toBe(false)
    expect(getTradeseaReleaseDecision('new_eval_purchase')).toMatchObject({
      allowed: false,
      ceiling: 'coming_soon',
      reason: 'release_ceiling',
    })
    expect(getTradeseaReleaseDecision('activation_purchase').allowed).toBe(false)
    expect(getTradeseaReleaseDecision('reset_purchase').allowed).toBe(false)
    expect(getTradeseaReleaseDecision('powerup_purchase').allowed).toBe(false)
    expect(getTradeseaReleaseDecision('payout_request').allowed).toBe(false)
    expect(canFinalizeTradeseaCaseRelease()).toBe(false)
  })

  it('cannot enable case-release finalization from runtime configuration alone', () => {
    Object.assign(env, {
      TRADESEA_RELEASE_CEILING: 'customer',
      TRADESEA_CASE_RELEASE_FINALIZATION_ENABLED: 'true',
      VERCEL_ENV: 'production',
      VERCEL_GIT_COMMIT_SHA: 'deadbeef',
    })

    expect(getTradeseaReleaseDecision('case_release_finalize'))
      .toMatchObject({
        allowed: false,
        ceiling: 'customer',
        reason: 'checked_in_posture',
      })
    expect(canFinalizeTradeseaCaseRelease()).toBe(false)
  })

  it('cannot launch from environment flags and production-looking paths alone', () => {
    Object.assign(env, {
      TRADESEA_RELEASE_CEILING: 'customer',
      TRADESEA_CUSTOMER_PURCHASE_ENABLED: 'true',
      TRADESEA_PAYOUT_AUTOMATION_ENABLED: 'true',
      TRADESEA_PAYOUT_MODE: 'enabled',
      VERCEL_ENV: 'production',
      VERCEL_GIT_COMMIT_SHA: 'deadbeef',
      RITHMIC_TARGET_ENV: 'production',
      RITHMIC_OPS_PREFIX: '',
      RITHMIC_ENV_SUFFIX: '',
      RITHMIC_PRODUCTION_SFTP_HOST: 'approved.example.test',
      RITHMIC_PRODUCTION_SFTP_PORT: '22',
      RITHMIC_PRODUCTION_IB_ID: 'test-ib',
      RITHMIC_SFTP_HOST: 'approved.example.test',
      RITHMIC_SFTP_PORT: '22',
      RITHMIC_SFTP_HOST_KEY_SHA256: 'SHA256:test-only',
      RITHMIC_SFTP_USER: 'test-user',
      RITHMIC_SFTP_PASSWORD: 'test-password',
      RITHMIC_IB_ID: 'test-ib',
      RITHMIC_PASSWORD_ENCRYPTION_KEY: 'test-key',
    })

    expect(getTradeseaReleaseDecision('new_eval_purchase')).toMatchObject({
      allowed: false,
      ceiling: 'customer',
      reason: 'checked_in_posture',
    })
    expect(getTradeseaReleaseDecision('payout_auto_approve')).toMatchObject({
      allowed: false,
      ceiling: 'customer',
      reason: 'checked_in_posture',
    })
    expect(canAcceptTradeseaCustomerPurchase()).toBe(false)
  })

  it('throws at a low-level customer completion boundary', () => {
    expect(() => assertTradeseaReleaseCapability('new_eval_purchase'))
      .toThrow(TradeseaReleaseDeniedError)
  })

  it('keeps only read and containment classes available before runtime controls', () => {
    expect(getTradeseaReleaseDecision('background_vendor_read').allowed).toBe(true)
    expect(getTradeseaReleaseDecision('risk_containment_write').allowed).toBe(true)
    expect(getTradeseaReleaseDecision('case_control_write').allowed).toBe(true)
    expect(getTradeseaReleaseDecision('payout_auto_approve')).toMatchObject({
      allowed: false,
      reason: 'release_ceiling',
    })
    expect(getTradeseaReleaseDecision('vendor_reconciliation')).toMatchObject({
      allowed: false,
      reason: 'runtime_control_missing',
    })
    expect(getTradeseaReleaseDecision('admin_expansive_write').allowed).toBe(false)
    expect(getTradeseaReleaseDecision('eval_auto_transition').allowed).toBe(false)
    expect(getTradeseaReleaseDecision('funded_auto_grant').allowed).toBe(false)
  })

  it('admits conformance writes only from non-production to the fully attested test target', () => {
    const fingerprint = `SHA256:${Buffer.alloc(32, 7).toString('base64').replace(/=+$/, '')}`
    Object.assign(env, {
      VERCEL_ENV: 'preview',
      RITHMIC_TARGET_ENV: 'test',
      RITHMIC_TEST_SFTP_HOST: 'test.example.test',
      RITHMIC_TEST_SFTP_PORT: '22',
      RITHMIC_TEST_SFTP_USER: 'test-user',
      RITHMIC_TEST_SFTP_HOST_KEY_SHA256: fingerprint,
      RITHMIC_TEST_IB_ID: 'test-ib',
      RITHMIC_SFTP_HOST: 'test.example.test',
      RITHMIC_SFTP_PORT: '22',
      RITHMIC_SFTP_USER: 'test-user',
      RITHMIC_SFTP_PASSWORD: 'test-password',
      RITHMIC_SFTP_HOST_KEY_SHA256: fingerprint,
      RITHMIC_IB_ID: 'test-ib',
      RITHMIC_PASSWORD_ENCRYPTION_KEY: 'a'.repeat(64),
    })

    expect(() => assertTradeseaVendorWriteCapability('test_conformance_write'))
      .not.toThrow()

    env.VERCEL_ENV = 'production'
    expect(() => assertTradeseaVendorWriteCapability('test_conformance_write'))
      .toThrow(TradeseaReleaseDeniedError)
  })
})

describe('generic checkout provider canonicalization', () => {
  it('defaults only a completely absent provider to Volumetrica', () => {
    expect(resolveCheckoutAccountProvider({})).toEqual({
      kind: 'absent',
      provider: 'volumetrica',
    })
  })

  it.each([
    'tradesea',
    ' TradeSea ',
    'trade-sea',
    'trade sea',
    'RITHMIC',
    'TradeSea / Rithmic',
    'Rithmic_TradeSea',
  ])('recognizes the TradeSea alias %j before routing', (provider) => {
    expect(resolveCheckoutAccountProvider({ accountProvider: provider })).toEqual({
      kind: 'explicit',
      provider: 'tradesea',
    })
  })

  it.each([
    [' VOLUMETRICA ', 'volumetrica'],
    ['DeepCharts', 'volumetrica'],
    [' Wealth Charts ', 'wealthcharts'],
  ] as const)('canonicalizes supported provider %j to %j', (raw, provider) => {
    expect(resolveCheckoutAccountProvider({ accountProvider: raw })).toEqual({
      kind: 'explicit',
      provider,
    })
  })

  it.each([null, '', 'invented-provider', 7, false])(
    'rejects explicit invalid provider %j',
    (provider) => {
      expect(resolveCheckoutAccountProvider({ accountProvider: provider })).toEqual({
        kind: 'invalid',
        reason: 'invalid_provider',
      })
    },
  )

  it('rejects conflicting historical provider fields', () => {
    expect(resolveCheckoutAccountProvider({
      accountProvider: 'volumetrica',
      platformProvider: 'tradesea',
    })).toEqual({
      kind: 'invalid',
      reason: 'conflicting_providers',
    })
  })

  it.each([
    { body: { provider: 'tradesea' }, label: 'legacy payment-provider field' },
    { body: { platform: 'Rithmic' }, label: 'legacy platform field' },
    {
      body: { provider: 'whop', platform: 'TradeSea.ai' },
      label: 'processor plus platform sentinel',
    },
  ] as const)('recognizes TradeSea in the $label safety sentinel', ({ body }) => {
    expect(resolveCheckoutAccountProvider(body)).toEqual({
      kind: 'explicit',
      provider: 'tradesea',
    })
  })

  it('rejects a TradeSea safety sentinel that conflicts with an explicit live provider', () => {
    expect(resolveCheckoutAccountProvider({
      accountProvider: 'volumetrica',
      provider: 'tradesea',
    })).toEqual({
      kind: 'invalid',
      reason: 'conflicting_providers',
    })
  })

  it('preserves legacy processor and numeric platform fields when they do not name TradeSea', () => {
    expect(resolveCheckoutAccountProvider({ provider: 'whop', platform: 0 })).toEqual({
      kind: 'absent',
      provider: 'volumetrica',
    })
  })

  it('requires payout and live-account provider attribution to agree', () => {
    expect(resolvePayoutProviderAttribution('tradesea', 'tradesea')).toBe('tradesea')
    expect(resolvePayoutProviderAttribution(null, 'tradesea')).toBe('tradesea')
    expect(resolvePayoutProviderAttribution('volumetrica', null)).toBe('volumetrica')
    expect(resolvePayoutProviderAttribution(null, null)).toBe('volumetrica')
    expect(resolvePayoutProviderAttribution('tradesea', 'volumetrica')).toBeNull()
    expect(resolvePayoutProviderAttribution('invented', 'volumetrica')).toBeNull()
    expect(resolvePayoutProviderAttribution('tradesea', '')).toBeNull()
  })
})
