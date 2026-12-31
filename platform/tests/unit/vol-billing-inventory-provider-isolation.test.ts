import { describe, expect, it } from 'vitest'

import {
  isCanonicalVolBillingOwnerId,
  resolveStrictVolOrderProvider,
  selectStrictVolBillingRows,
} from '@/lib/vol-billing-inventory'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'vol-account',
    provider: 'volumetrica',
    volumetrica_account_id: 'vol-vendor-account',
    external_account_id: null,
    external_user_id: null,
    reconcile_vendor_owner_count: 1,
    ...overrides,
  }
}

describe('strict Vol billing account inventory', () => {
  it('selects explicit and legacy Vol while excluding proven foreign rows', () => {
    const explicit = row()
    const legacy = row({
      id: 'legacy-vol',
      provider: null,
      volumetrica_account_id: 'legacy-vol-vendor',
    })
    const tradesea = row({
      id: 'tradesea',
      provider: 'tradesea',
      volumetrica_account_id: 'tradesea:TS-1',
      external_account_id: 'TS-1',
      external_user_id: 'TS-U1',
    })
    const wealthcharts = row({
      id: 'wealthcharts',
      provider: 'wealthcharts',
      volumetrica_account_id: 'wealthcharts:WC-1',
      external_account_id: 'WC-1',
      external_user_id: 'WC-U1',
    })

    expect(
      selectStrictVolBillingRows([
        explicit,
        tradesea,
        legacy,
        wealthcharts,
      ]),
    ).toEqual([explicit, legacy])
  })

  it.each([
    ['pending link', {
      volumetrica_account_id: 'pending_account',
    }],
    ['untrimmed link', {
      volumetrica_account_id: ' vol-vendor-account ',
    }],
    ['duplicate link', {
      reconcile_vendor_owner_count: 2,
    }],
    ['external user on Vol', {
      external_user_id: 'foreign-user',
    }],
    ['unknown provider', {
      provider: 'future-provider',
    }],
    ['external account with legacy provider', {
      provider: null,
      external_account_id: 'foreign-account',
    }],
  ])('blocks %s instead of treating it as empty', (_label, overrides) => {
    expect(() => selectStrictVolBillingRows([
      row(overrides),
    ])).toThrow(/billing inventory/)
  })
})

describe('strict Vol billing owner identity', () => {
  it.each([
    'vol-user',
    'VOL-USER-123',
  ])('accepts canonical owner ID %s', (value) => {
    expect(isCanonicalVolBillingOwnerId(value)).toBe(true)
  })

  it.each([
    '',
    ' vol-user ',
    'pending',
    'pending_vol-user',
    'tradesea:TS-U1',
    'wealthcharts:WC-U1',
  ])('rejects unsafe owner ID %s', (value) => {
    expect(isCanonicalVolBillingOwnerId(value)).toBe(false)
  })
})

describe('strict Vol billing paid-order attribution', () => {
  it.each([
    [null, '50k', 'volumetrica'],
    ['volumetrica', '50k', 'volumetrica'],
    ['wealthcharts', '50k', 'foreign'],
    ['tradesea', 'tradesea:50k', 'foreign'],
    ['volumetrica', 'tradesea:50k', 'foreign'],
    ['future-provider', '50k', 'invalid'],
    ['', '50k', 'invalid'],
  ])('resolves provider=%j product=%j as %s', (
    provider,
    product,
    expected,
  ) => {
    expect(resolveStrictVolOrderProvider(provider, product)).toBe(expected)
  })
})
