import { describe, expect, it } from 'vitest'

import {
  payoutSnapshotAccountIdentityConflicts,
  resolvePayoutProviderContext,
  resolveStrictPayoutProviderAttribution,
} from '@/lib/payout-provider-context'

describe('payoutSnapshotAccountIdentityConflicts', () => {
  it('rejects a present snapshot bound to another internal account', () => {
    expect(payoutSnapshotAccountIdentityConflicts({
      payoutAccountId: 'acct-current',
      snapshotDatabaseAccountId: 'acct-other',
    })).toBe(true)
  })

  it('allows a matching snapshot and legacy snapshots without the binding field', () => {
    expect(payoutSnapshotAccountIdentityConflicts({
      payoutAccountId: 'acct-current',
      snapshotDatabaseAccountId: 'acct-current',
    })).toBe(false)
    expect(payoutSnapshotAccountIdentityConflicts({
      payoutAccountId: 'acct-current',
      snapshotDatabaseAccountId: null,
    })).toBe(false)
  })
})

describe('resolvePayoutProviderContext', () => {
  it('uses immutable WealthCharts snapshot identity ahead of mutable account fields', () => {
    expect(resolvePayoutProviderContext({
      accountId: 'internal-id',
      provider: 'volumetrica',
      tradeDataSnapshot: { provider: 'wealthcharts', accountId: 'WC-123' },
    }, {
      provider: 'volumetrica',
      volumetricaAccountId: 'DEEP-NEW',
    })).toEqual({ provider: 'wealthcharts', accountReference: 'WC-123' })
  })

  it('identifies DeepCharts as volumetrica and uses its provider account id', () => {
    expect(resolvePayoutProviderContext({
      accountId: 'internal-id',
      provider: 'volumetrica',
    }, {
      provider: 'volumetrica',
      volumetricaAccountId: 'RED01234',
    })).toEqual({ provider: 'volumetrica', accountReference: 'RED01234' })
  })

  it('falls back to the internal account id only when no provider reference exists', () => {
    expect(resolvePayoutProviderContext({ accountId: 'internal-id' }, null)).toEqual({
      provider: 'volumetrica',
      accountReference: 'internal-id',
    })
  })
})

describe('resolveStrictPayoutProviderAttribution', () => {
  it('requires every present provider signal to agree', () => {
    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
      provider: 'tradesea',
      tradeDataSnapshot: { provider: 'tradesea' },
    }, {
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED1001',
      externalAccountId: 'RED1001',
    })).toEqual({ kind: 'resolved', provider: 'tradesea' })

    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
      provider: 'volumetrica',
      tradeDataSnapshot: { provider: 'tradesea' },
    }, {
      provider: 'volumetrica',
      volumetricaAccountId: 'RED1001',
    })).toEqual({ kind: 'invalid', reason: 'provider_signals_conflict' })
  })

  it('rejects a payout snapshot bound to a different database account', () => {
    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
      provider: 'tradesea',
      tradeDataSnapshot: {
        provider: 'tradesea',
        databaseAccountId: 'different-internal-id',
      },
    }, {
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED1001',
      externalAccountId: 'RED1001',
    })).toEqual({ kind: 'invalid', reason: 'snapshot_account_conflict' })
  })

  it('recognizes a legacy TradeSea sentinel and rejects partial account identity', () => {
    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
    }, {
      provider: null,
      volumetricaAccountId: 'tradesea:RED1001',
      externalAccountId: 'RED1001',
    })).toEqual({ kind: 'resolved', provider: 'tradesea' })

    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
    }, {
      provider: null,
      externalAccountId: 'RED1001',
    })).toEqual({ kind: 'invalid', reason: 'account_provider_invalid' })
  })

  it('retains the documented all-absent legacy Volumetrica default', () => {
    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
    }, {
      provider: null,
      volumetricaAccountId: null,
      externalAccountId: null,
    })).toEqual({ kind: 'resolved', provider: 'volumetrica' })
  })

  it('rejects malformed or missing attribution inputs', () => {
    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
      provider: 'rithmic',
    }, {
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED1001',
      externalAccountId: 'RED1001',
    })).toEqual({ kind: 'invalid', reason: 'payout_provider_invalid' })

    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
      tradeDataSnapshot: { provider: 'not-a-provider' },
    }, {
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:RED1001',
      externalAccountId: 'RED1001',
    })).toEqual({ kind: 'invalid', reason: 'snapshot_provider_invalid' })

    expect(resolveStrictPayoutProviderAttribution({
      accountId: 'internal-id',
    }, null)).toEqual({ kind: 'invalid', reason: 'account_missing' })
  })
})
