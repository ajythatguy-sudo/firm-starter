import { describe, expect, it } from 'vitest'

import {
  isExactMaterializedTradeseaFundedAccount,
  isExactTradeseaFundedAccount,
  isExactTradeseaFundedGrantPayload,
  type TradeseaFundedAccountIdentity,
  type TradeseaFundedGrantIdentity,
} from '@/lib/tradesea-grant-identity'

const expected: TradeseaFundedGrantIdentity = {
  evalAccountId: 'eval-1',
  accountSize: 50_000,
  billingStyle: 'activation',
  accountStyle: 'street',
  releaseCapability: 'activation_purchase',
  externalUserId: 'PFMTrader',
}

const exactPayload = {
  externalUserId: 'PFMTrader',
  externalAccountId: 'red0000002',
  filename: 'rithmic_batch_eval_1.csv',
  sizeKey: '50k',
  accountSize: 50_000,
  accountType: 'funded',
  billingStyle: 'activation',
  releaseCapability: 'activation_purchase',
  accountStyle: 'street',
  evalAccountId: 'eval-1',
}

const expectedAccount: TradeseaFundedAccountIdentity = {
  userId: 'owner-1',
  evalAccountId: 'eval-1',
  accountSize: 50_000,
  billingStyle: 'activation',
  accountStyle: 'street',
  externalUserId: 'PFMTrader',
}

const exactAccount = {
  id: 'funded-1',
  userId: 'owner-1',
  provider: 'tradesea',
  volumetricaAccountId: 'tradesea:red0000002',
  externalUserId: 'PFMTrader',
  externalAccountId: 'red0000002',
  accountType: 'funded',
  fundedEvalAccountId: 'eval-1',
  accountSize: 50_000,
  billingStyle: 'activation',
  accountStyle: 'street',
  status: 'active',
  provisioningStatus: 'completed',
}

describe('TradeSea funded grant identity', () => {
  it('accepts a fully composed exact funded conversion', () => {
    expect(
      isExactTradeseaFundedGrantPayload(exactPayload, expected),
    ).toBe(true)
  })

  it.each([
    ['evalAccountId', 'eval-2'],
    ['accountType', 'evaluation'],
    ['sizeKey', '100k'],
    ['accountSize', 100_000],
    ['billingStyle', 'standard'],
    ['accountStyle', 'track'],
    ['releaseCapability', 'funded_auto_grant'],
    ['externalUserId', 'PFMOther'],
    ['externalAccountId', ''],
    ['filename', ''],
  ])('rejects a mismatched or incomplete %s', (field, value) => {
    expect(
      isExactTradeseaFundedGrantPayload(
        { ...exactPayload, [field]: value },
        expected,
      ),
    ).toBe(false)
  })

  it('rejects malformed payload containers', () => {
    expect(isExactTradeseaFundedGrantPayload(null, expected)).toBe(false)
    expect(isExactTradeseaFundedGrantPayload([], expected)).toBe(false)
    expect(isExactTradeseaFundedGrantPayload('batch', expected)).toBe(false)
  })

  it('accepts the exact local TradeSea funded-account materialization', () => {
    expect(
      isExactTradeseaFundedAccount(exactAccount, expectedAccount),
    ).toBe(true)
  })

  it.each([
    'active',
    'awaiting_agreement',
    'waiting_slot',
  ])('accepts an exact completed funded row in %s', status => {
    expect(
      isExactMaterializedTradeseaFundedAccount(
        { ...exactAccount, status },
        expectedAccount,
      ),
    ).toBe(true)
  })

  it.each([
    ['provisioning', 'pending'],
    ['inactive', 'completed'],
    ['breached', 'completed'],
    ['expired', 'completed'],
    ['failed_terminal', 'completed'],
    ['refunded', 'completed'],
    ['terminal', 'completed'],
    ['upgraded', 'completed'],
    ['active', 'pending'],
  ])(
    'rejects a non-materialized funded row in %s/%s',
    (status, provisioningStatus) => {
      expect(
        isExactMaterializedTradeseaFundedAccount(
          { ...exactAccount, status, provisioningStatus },
          expectedAccount,
        ),
      ).toBe(false)
    },
  )

  it.each([
    ['owner', { userId: 'owner-2' }],
    ['provider', { provider: 'wealthcharts' }],
    ['account type', { accountType: 'evaluation' }],
    ['eval lineage', { fundedEvalAccountId: 'eval-2' }],
    ['account size', { accountSize: 100_000 }],
    ['billing style', { billingStyle: 'standard' }],
    ['account style', { accountStyle: 'track' }],
    ['external user id', { externalUserId: 'PFMOther' }],
    ['blank external user id', { externalUserId: '  ' }],
    ['external account id', { externalAccountId: 'red0000999' }],
    ['blank external account id', { externalAccountId: '' }],
    [
      'provider-sentinel external id',
      { volumetricaAccountId: 'tradesea:red0000999' },
    ],
  ])('rejects a local funded account with mismatched %s', (_label, patch) => {
    expect(
      isExactTradeseaFundedAccount(
        { ...exactAccount, ...patch },
        expectedAccount,
      ),
    ).toBe(false)
  })

  it('requires a nonblank external user id even when none is preselected', () => {
    expect(
      isExactTradeseaFundedAccount(
        { ...exactAccount, externalUserId: '' },
        { ...expectedAccount, externalUserId: null },
      ),
    ).toBe(false)
  })

  it('rejects malformed local account containers', () => {
    expect(isExactTradeseaFundedAccount(null, expectedAccount)).toBe(false)
    expect(isExactTradeseaFundedAccount([], expectedAccount)).toBe(false)
    expect(
      isExactTradeseaFundedAccount('funded', expectedAccount),
    ).toBe(false)
  })
})
