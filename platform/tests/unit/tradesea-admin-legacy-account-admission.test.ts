import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAccountByIdStrict: vi.fn(),
  listAccountsByVolumetricaIdsStrict: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  listAccountsByVolumetricaIdsStrict:
    mocks.listAccountsByVolumetricaIdsStrict,
}))

import type { Account } from '@/lib/db'
import {
  admitLegacyAdminAccountStrict,
  freezeAdminAccountIdentity,
  revalidateExactAdminAccountStrict,
} from '@/lib/admin-legacy-account-admission'

const OPERATION = 'Legacy Volumetrica account operation'

function storedAccount(
  overrides: Partial<Account> = {},
): Account {
  return {
    id: 'account-1',
    userId: 'user-1',
    provider: 'volumetrica',
    volumetricaAccountId: 'VOL-1',
    externalAccountId: null,
    externalUserId: null,
    accountType: 'evaluation',
    accountSize: 50_000,
    status: 'active',
    createdAt: '2026-01-02T03:04:05.000Z',
    updatedAt: '2026-01-02T03:04:05.000Z',
    ...overrides,
  }
}

function admitLocal(
  overrides: {
    id?: string
    supportedProviders?: readonly (
      'volumetrica' | 'wealthcharts' | 'tradesea'
    )[]
    requireVendorTarget?: boolean
  } = {},
) {
  return admitLegacyAdminAccountStrict({
    lookup: {
      kind: 'local_id',
      id: overrides.id ?? 'account-1',
    },
    operation: OPERATION,
    supportedProviders:
      overrides.supportedProviders ?? ['volumetrica'],
    requireVendorTarget: overrides.requireVendorTarget ?? true,
  })
}

function admitVendor(
  overrides: {
    id?: string
    supportedProviders?: readonly (
      'volumetrica' | 'wealthcharts' | 'tradesea'
    )[]
    requireVendorTarget?: boolean
  } = {},
) {
  return admitLegacyAdminAccountStrict({
    lookup: {
      kind: 'volumetrica_id',
      id: overrides.id ?? 'VOL-1',
    },
    operation: OPERATION,
    supportedProviders:
      overrides.supportedProviders ?? ['volumetrica'],
    requireVendorTarget: overrides.requireVendorTarget ?? true,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAccountByIdStrict.mockResolvedValue(storedAccount())
  mocks.listAccountsByVolumetricaIdsStrict.mockResolvedValue([
    storedAccount(),
  ])
})

describe('strict local and vendor account lookup', () => {
  it('trims and performs one throwing local-id lookup', async () => {
    const account = storedAccount()
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal({ id: '  account-1  ' })).resolves.toMatchObject({
      ok: true,
      account,
      provider: 'volumetrica',
      vendorAccountId: 'VOL-1',
    })
    expect(mocks.getAccountByIdStrict).toHaveBeenCalledTimes(1)
    expect(mocks.getAccountByIdStrict).toHaveBeenCalledWith('account-1')
    expect(mocks.listAccountsByVolumetricaIdsStrict).not.toHaveBeenCalled()
  })

  it('trims and performs one global vendor-id lookup', async () => {
    const account = storedAccount()
    mocks.listAccountsByVolumetricaIdsStrict.mockResolvedValue([account])

    await expect(admitVendor({ id: '  VOL-1  ' })).resolves.toMatchObject({
      ok: true,
      account,
      provider: 'volumetrica',
      vendorAccountId: 'VOL-1',
    })
    expect(mocks.listAccountsByVolumetricaIdsStrict)
      .toHaveBeenCalledTimes(1)
    expect(mocks.listAccountsByVolumetricaIdsStrict)
      .toHaveBeenCalledWith(['VOL-1'])
    expect(mocks.getAccountByIdStrict).not.toHaveBeenCalled()
  })

  it.each([
    ['local', () => admitLocal({ id: '   ' })],
    ['vendor', () => admitVendor({ id: '   ' })],
  ])('returns 404 for a blank %s lookup without touching the database', async (
    _label,
    run,
  ) => {
    const outcome = await run()

    expect(outcome).toMatchObject({
      ok: false,
      status: 404,
      body: { error: expect.stringContaining('not found') },
    })
    expect(mocks.getAccountByIdStrict).not.toHaveBeenCalled()
    expect(mocks.listAccountsByVolumetricaIdsStrict).not.toHaveBeenCalled()
  })

  it('returns 404 only when a successful local lookup reports absence', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue(null)

    await expect(admitLocal()).resolves.toMatchObject({
      ok: false,
      status: 404,
      body: { error: 'Account account-1 not found' },
    })
  })

  it('returns 404 only when a successful vendor lookup reports absence', async () => {
    mocks.listAccountsByVolumetricaIdsStrict.mockResolvedValue([])

    await expect(admitVendor()).resolves.toMatchObject({
      ok: false,
      status: 404,
      body: { error: 'Account VOL-1 not found' },
    })
  })

  it('quarantines a duplicate global vendor identity', async () => {
    mocks.listAccountsByVolumetricaIdsStrict.mockResolvedValue([
      storedAccount({ id: 'account-1' }),
      storedAccount({ id: 'account-2' }),
    ])

    await expect(admitVendor()).resolves.toMatchObject({
      ok: false,
      status: 409,
      body: { code: 'account_provider_attribution_invalid' },
    })
  })

  it.each([
    [
      'local',
      () => admitLocal(),
      () => mocks.getAccountByIdStrict.mockRejectedValue(
        new Error('local strict read failed'),
      ),
      'local strict read failed',
    ],
    [
      'vendor',
      () => admitVendor(),
      () => mocks.listAccountsByVolumetricaIdsStrict.mockRejectedValue(
        new Error('vendor strict read failed'),
      ),
      'vendor strict read failed',
    ],
  ])('preserves a %s database failure instead of returning false absence', async (
    _label,
    run,
    arrange,
    message,
  ) => {
    arrange()

    await expect(run()).rejects.toThrow(message)
  })
})

describe('permanent provider attribution fence', () => {
  it.each([
    [
      'explicit TradeSea',
      storedAccount({
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:TS-1',
        externalAccountId: 'TS-1',
        externalUserId: 'TS-USER-1',
      }),
    ],
    [
      'legacy TradeSea sentinel',
      storedAccount({
        provider: null,
        volumetricaAccountId: ' TradeSea:TS-2 ',
        externalAccountId: 'ts-2',
        externalUserId: 'TS-USER-2',
      }),
    ],
  ])('rejects %s with the uniform permanent legacy-route response', async (
    _label,
    account,
  ) => {
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal()).resolves.toMatchObject({
      ok: false,
      status: 409,
      body: {
        code: 'admin_account_provider_not_supported',
        provider: 'tradesea',
      },
    })
  })

  it.each([
    [
      'explicit TradeSea',
      storedAccount({
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:TS-3',
        externalAccountId: 'TS-3',
        externalUserId: 'TS-USER-3',
      }),
    ],
    [
      'legacy TradeSea sentinel',
      storedAccount({
        provider: null,
        volumetricaAccountId: 'tradesea:TS-4',
        externalAccountId: 'TS-4',
        externalUserId: 'TS-USER-4',
      }),
    ],
  ])('cannot admit %s even if a caller includes TradeSea as supported', async (
    _label,
    account,
  ) => {
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal({
      supportedProviders: ['volumetrica', 'wealthcharts', 'tradesea'],
    })).resolves.toMatchObject({
      ok: false,
      status: 409,
      body: {
        code: 'admin_account_provider_not_supported',
        provider: 'tradesea',
      },
    })
  })

  it.each([
    [
      'unknown explicit provider',
      storedAccount({ provider: 'invented-provider' }),
    ],
    [
      'explicit Vol provider with a TradeSea sentinel',
      storedAccount({
        provider: 'volumetrica',
        volumetricaAccountId: 'tradesea:TS-CONFLICT',
        externalAccountId: null,
        externalUserId: null,
      }),
    ],
    [
      'providerless external account identity',
      storedAccount({
        provider: null,
        volumetricaAccountId: 'pending',
        externalAccountId: 'TS-ACCOUNT-ONLY',
        externalUserId: null,
      }),
    ],
    [
      'providerless external user identity',
      storedAccount({
        provider: null,
        volumetricaAccountId: 'pending',
        externalAccountId: null,
        externalUserId: 'TS-USER-ONLY',
      }),
    ],
    [
      'external account identity on explicit Vol',
      storedAccount({
        provider: 'volumetrica',
        externalAccountId: 'FOREIGN-ACCOUNT',
      }),
    ],
    [
      'external user identity on explicit Vol',
      storedAccount({
        provider: 'volumetrica',
        externalUserId: 'FOREIGN-USER',
      }),
    ],
    [
      'empty provider sentinel',
      storedAccount({
        provider: null,
        volumetricaAccountId: 'tradesea:',
      }),
    ],
    [
      'sentinel/external account mismatch',
      storedAccount({
        provider: null,
        volumetricaAccountId: 'tradesea:TS-EXPECTED',
        externalAccountId: 'TS-DIFFERENT',
      }),
    ],
  ])('quarantines %s', async (_label, account) => {
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal()).resolves.toMatchObject({
      ok: false,
      status: 409,
      body: {
        code: 'account_provider_attribution_invalid',
      },
    })
  })

  it('admits a clean explicit Vol account with its canonical target', async () => {
    const account = storedAccount()
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal()).resolves.toEqual({
      ok: true,
      account,
      identity: {
        accountId: 'account-1',
        expectedUserId: 'user-1',
        expectedProvider: 'volumetrica',
        expectedVolumetricaAccountId: 'VOL-1',
        expectedExternalAccountId: null,
        expectedExternalUserId: null,
      },
      provider: 'volumetrica',
      vendorAccountId: 'VOL-1',
    })
  })

  it('admits only the unambiguous legacy NULL-provider Vol fallback', async () => {
    const account = storedAccount({
      provider: null,
      volumetricaAccountId: 'LEGACY-VOL-1',
      externalAccountId: null,
      externalUserId: null,
    })
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal()).resolves.toMatchObject({
      ok: true,
      account,
      identity: {
        expectedProvider: null,
        expectedVolumetricaAccountId: 'LEGACY-VOL-1',
        expectedExternalAccountId: null,
        expectedExternalUserId: null,
      },
      provider: 'volumetrica',
      vendorAccountId: 'LEGACY-VOL-1',
    })
  })

  it('admits a legacy WC sentinel only for a route that explicitly supports WC', async () => {
    const account = storedAccount({
      provider: null,
      volumetricaAccountId: 'wealthcharts:WC-1',
      externalAccountId: 'wc-1',
      externalUserId: 'WC-USER-1',
    })
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal({
      supportedProviders: ['volumetrica', 'wealthcharts'],
    })).resolves.toMatchObject({
      ok: true,
      account,
      identity: {
        expectedProvider: null,
        expectedVolumetricaAccountId: 'wealthcharts:WC-1',
        expectedExternalAccountId: 'wc-1',
        expectedExternalUserId: 'WC-USER-1',
      },
      provider: 'wealthcharts',
      vendorAccountId: 'wc-1',
    })
  })

  it('rejects that same WC sentinel from a Vol-only route', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue(storedAccount({
      provider: null,
      volumetricaAccountId: 'wealthcharts:WC-2',
      externalAccountId: 'WC-2',
      externalUserId: 'WC-USER-2',
    }))

    await expect(admitLocal()).resolves.toMatchObject({
      ok: false,
      status: 409,
      body: {
        code: 'admin_account_provider_not_supported',
        provider: 'wealthcharts',
      },
    })
  })
})

describe('canonical vendor targets and frozen raw identity', () => {
  it.each([
    ['empty', ''],
    ['whitespace-padded', ' VOL-1 '],
    ['pending placeholder', 'pending'],
    ['namespaced pending placeholder', 'pending:account-1'],
    ['dedupe pending placeholder', 'pending_deduped_account-1'],
    ['hyphenated pending placeholder', 'PENDING-account-1'],
  ])('rejects an %s Vol vendor target when one is required', async (
    _label,
    volumetricaAccountId,
  ) => {
    mocks.getAccountByIdStrict.mockResolvedValue(storedAccount({
      volumetricaAccountId,
    }))

    await expect(admitLocal()).resolves.toMatchObject({
      ok: false,
      status: 409,
      body: { code: 'account_provider_attribution_invalid' },
    })
  })

  it('allows a provider-safe local-only operation to admit without a vendor target', async () => {
    const account = storedAccount({
      provider: null,
      volumetricaAccountId: 'pending',
    })
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    await expect(admitLocal({
      requireVendorTarget: false,
    })).resolves.toMatchObject({
      ok: true,
      account,
      provider: 'volumetrica',
      vendorAccountId: null,
    })
  })

  it.each([
    [
      'missing',
      null,
    ],
    [
      'whitespace-padded',
      ' WC-3 ',
    ],
  ])('rejects a WC %s external target when one is required', async (
    _label,
    externalAccountId,
  ) => {
    mocks.getAccountByIdStrict.mockResolvedValue(storedAccount({
      provider: 'wealthcharts',
      volumetricaAccountId: 'wealthcharts:WC-3',
      externalAccountId,
      externalUserId: 'WC-USER-3',
    }))

    await expect(admitLocal({
      supportedProviders: ['volumetrica', 'wealthcharts'],
    })).resolves.toMatchObject({
      ok: false,
      status: 409,
      body: { code: 'account_provider_attribution_invalid' },
    })
  })

  it('preserves raw nullable identity fields instead of canonicalizing them', () => {
    const account = storedAccount({
      provider: ' Volumetrica ',
      volumetricaAccountId: 'VOL-RAW-1',
      externalAccountId: '',
      externalUserId: undefined,
    })

    expect(freezeAdminAccountIdentity(account)).toEqual({
      accountId: 'account-1',
      expectedUserId: 'user-1',
      expectedProvider: ' Volumetrica ',
      expectedVolumetricaAccountId: 'VOL-RAW-1',
      expectedExternalAccountId: '',
      expectedExternalUserId: null,
    })
  })
})

describe('exact provider-identity revalidation', () => {
  const admitted = storedAccount()
  const identity = freezeAdminAccountIdentity(admitted)

  it('returns the current account only when every raw identity field still matches', async () => {
    const current = {
      ...admitted,
      status: 'disabled',
      updatedAt: '2026-02-03T04:05:06.000Z',
    }
    mocks.getAccountByIdStrict.mockResolvedValue(current)

    await expect(
      revalidateExactAdminAccountStrict(identity),
    ).resolves.toBe(current)
    expect(mocks.getAccountByIdStrict).toHaveBeenCalledWith('account-1')
  })

  it.each([
    ['local account id', { id: 'account-other' }],
    ['owner', { userId: 'user-other' }],
    ['raw provider', { provider: 'Volumetrica' }],
    ['Vol vendor id', { volumetricaAccountId: 'VOL-OTHER' }],
    ['external account id', { externalAccountId: 'EXTERNAL-OTHER' }],
    ['external user id', { externalUserId: 'USER-EXTERNAL-OTHER' }],
  ])('returns null after %s drift', async (_label, drift) => {
    mocks.getAccountByIdStrict.mockResolvedValue(storedAccount(drift))

    await expect(
      revalidateExactAdminAccountStrict(identity),
    ).resolves.toBeNull()
  })

  it('returns null when the admitted account was deleted', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue(null)

    await expect(
      revalidateExactAdminAccountStrict(identity),
    ).resolves.toBeNull()
  })

  it('preserves a revalidation database failure', async () => {
    mocks.getAccountByIdStrict.mockRejectedValue(
      new Error('exact revalidation failed'),
    )

    await expect(
      revalidateExactAdminAccountStrict(identity),
    ).rejects.toThrow('exact revalidation failed')
  })
})
