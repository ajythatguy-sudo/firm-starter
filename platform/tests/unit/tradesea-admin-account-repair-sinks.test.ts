import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  updateAccount: vi.fn(),
  logWebhook: vi.fn(),
  sqlQuery: vi.fn(),
  admitLegacyAdminAccountStrict: vi.fn(),
  revalidateExactAdminAccountStrict: vi.fn(),
  getAccountsByUserId: vi.fn(),
  numericToSizeKey: vi.fn(),
  normalizeAccountStyle: vi.fn(),
  getAccountConfig: vi.fn(),
  getAccount: vi.fn(),
  accountMatchesRuleId: vi.fn(),
  createTradingAccount: vi.fn(),
  enableAccount: vi.fn(),
  disableAccount: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  updateAccount: mocks.updateAccount,
  logWebhook: mocks.logWebhook,
}))

vi.mock('@vercel/postgres', () => ({
  sql: {
    query: mocks.sqlQuery,
  },
}))

vi.mock('@/lib/admin-legacy-account-admission', () => ({
  admitLegacyAdminAccountStrict: mocks.admitLegacyAdminAccountStrict,
  revalidateExactAdminAccountStrict: mocks.revalidateExactAdminAccountStrict,
  ADMIN_ACCOUNT_IDENTITY_CHANGED: {
    error: 'Account identity changed after provider admission; refresh and retry',
    code: 'account_provider_attribution_changed',
  },
}))

vi.mock('@/lib/volumetrica', () => ({
  getAccountsByUserId: mocks.getAccountsByUserId,
  numericToSizeKey: mocks.numericToSizeKey,
  normalizeAccountStyle: mocks.normalizeAccountStyle,
  getAccountConfig: mocks.getAccountConfig,
  getAccount: mocks.getAccount,
  accountMatchesRuleId: mocks.accountMatchesRuleId,
  createTradingAccount: mocks.createTradingAccount,
  enableAccount: mocks.enableAccount,
  disableAccount: mocks.disableAccount,
}))

import { POST as relinkVolumetrica } from '@/app/api/admin/accounts/relink-volumetrica/route'
import { POST as reprovisionVolFunded } from '@/app/api/admin/accounts/reprovision-vol-funded/route'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}

const OWNER = {
  id: 'trader-1',
  email: 'trader@pilot.test',
  volumetricaUserId: 'vol-user-1',
}

function storedVolAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'account-1',
    userId: OWNER.id,
    provider: 'volumetrica',
    volumetricaAccountId: 'vol-old',
    externalAccountId: null,
    externalUserId: null,
    accountType: 'funded',
    accountSize: 50_000,
    accountStyle: 'track',
    status: 'active',
    ...overrides,
  }
}

function frozenIdentity(
  account = storedVolAccount(),
): Record<string, string | null> {
  return {
    accountId: String(account.id),
    expectedUserId: String(account.userId),
    expectedProvider: account.provider == null
      ? null
      : String(account.provider),
    expectedVolumetricaAccountId: account.volumetricaAccountId == null
      ? null
      : String(account.volumetricaAccountId),
    expectedExternalAccountId: account.externalAccountId == null
      ? null
      : String(account.externalAccountId),
    expectedExternalUserId: account.externalUserId == null
      ? null
      : String(account.externalUserId),
  }
}

function admittedVol(account = storedVolAccount()) {
  return {
    ok: true as const,
    account,
    identity: frozenIdentity(account),
    provider: 'volumetrica' as const,
    vendorAccountId: String(account.volumetricaAccountId),
  }
}

function deniedTradesea(overrides: Record<string, unknown> = {}) {
  const account = {
    ...storedVolAccount(),
    provider: 'tradesea',
    volumetricaAccountId: 'tradesea:red0001',
    externalAccountId: 'red0001',
    externalUserId: 'rithmic-user-1',
    ...overrides,
  }
  return {
    ok: false as const,
    status: 409 as const,
    body: {
      error:
        'Legacy Volumetrica operation does not support TradeSea accounts; use the dedicated TradeSea admin controls',
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    },

    account,
  }
}

function deniedCorrupt(overrides: Record<string, unknown> = {}) {
  const account = {
    ...storedVolAccount(),
    externalUserId: 'foreign-user-on-vol-row',
    ...overrides,
  }
  return {
    ok: false as const,
    status: 409 as const,
    body: {
      error:
        'Legacy Volumetrica operation refused because the account provider attribution is invalid',
      code: 'account_provider_attribution_invalid',
    },
    account,
  }
}

function jsonRequest(
  path: string,
  body: unknown,
): NextRequest {
  return new NextRequest(`https://pilot.test${path}`, {
    method: 'POST',
    headers: {
      cookie: 'token=valid-admin-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

function relinkRequest(overrides: Record<string, unknown> = {}) {
  return jsonRequest('/api/admin/accounts/relink-volumetrica', {
    localAccountId: 'account-1',
    newVolumetricaAccountId: 'vol-new',
    reason: 'repair incorrect vendor link',
    dryRun: true,
    ...overrides,
  })
}

function reprovisionRequest(overrides: Record<string, unknown> = {}) {
  return jsonRequest('/api/admin/accounts/reprovision-vol-funded', {
    localFundedAccountId: 'account-1',
    dryRun: true,
    disableOldVolAccount: false,
    reuseOrphanIfFound: true,
    ...overrides,
  })
}

function expectNoRepairSinkWork() {
  expect(mocks.revalidateExactAdminAccountStrict).not.toHaveBeenCalled()
  expect(mocks.sqlQuery).not.toHaveBeenCalled()
  expect(mocks.getAccountsByUserId).not.toHaveBeenCalled()
  expect(mocks.getAccount).not.toHaveBeenCalled()
  expect(mocks.accountMatchesRuleId).not.toHaveBeenCalled()
  expect(mocks.createTradingAccount).not.toHaveBeenCalled()
  expect(mocks.enableAccount).not.toHaveBeenCalled()
  expect(mocks.disableAccount).not.toHaveBeenCalled()
  expect(mocks.updateAccount).not.toHaveBeenCalled()
  expect(mocks.logWebhook).not.toHaveBeenCalled()
  expect(mocks.numericToSizeKey).not.toHaveBeenCalled()
  expect(mocks.normalizeAccountStyle).not.toHaveBeenCalled()
  expect(mocks.getAccountConfig).not.toHaveBeenCalled()

  expect(mocks.getUserById).toHaveBeenCalledTimes(1)
  expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)
}

function expectNoVendorOrMutationWork() {
  expect(mocks.sqlQuery).not.toHaveBeenCalled()
  expect(mocks.getAccountsByUserId).not.toHaveBeenCalled()
  expect(mocks.getAccount).not.toHaveBeenCalled()
  expect(mocks.accountMatchesRuleId).not.toHaveBeenCalled()
  expect(mocks.createTradingAccount).not.toHaveBeenCalled()
  expect(mocks.enableAccount).not.toHaveBeenCalled()
  expect(mocks.disableAccount).not.toHaveBeenCalled()
  expect(mocks.updateAccount).not.toHaveBeenCalled()
  expect(mocks.logWebhook).not.toHaveBeenCalled()
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()

  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const account = storedVolAccount()
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockImplementation(async (userId: string) =>
    userId === ADMIN.id ? ADMIN : OWNER,
  )
  mocks.admitLegacyAdminAccountStrict.mockResolvedValue(admittedVol(account))
  mocks.revalidateExactAdminAccountStrict.mockResolvedValue(account)
  mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
  mocks.getAccountsByUserId.mockResolvedValue({
    success: true,
    data: [],
  })
  mocks.numericToSizeKey.mockReturnValue('50k')
  mocks.normalizeAccountStyle.mockReturnValue('track')
  mocks.getAccountConfig.mockReturnValue({
    size: 50_000,
    fundedRuleId: 'funded-rule-50',
  })
  mocks.getAccount.mockResolvedValue({
    success: true,
    data: {
      accountId: 'vol-old',
      tradingRuleId: 'funded-rule-50',
      accountHeader: 'RED-FUNDED',
    },
  })
  mocks.accountMatchesRuleId.mockReturnValue(false)
  mocks.createTradingAccount.mockResolvedValue({
    success: true,
    data: {
      accountId: 'vol-created',
      accountHeader: 'RED-NEW',
    },
  })
  mocks.enableAccount.mockResolvedValue({ success: true })
  mocks.disableAccount.mockResolvedValue({ success: true })
  mocks.updateAccount.mockResolvedValue(account)
  mocks.logWebhook.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('legacy Vol admin account repair sink provider admission', () => {
  it('rejects a TradeSea relink before same-target and dry-run shortcuts or any sink', async () => {
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      deniedTradesea(),
    )

    const response = await relinkVolumetrica(relinkRequest({
      newVolumetricaAccountId: 'tradesea:red0001',
      dryRun: false,
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    })
    expect(mocks.admitLegacyAdminAccountStrict).toHaveBeenCalledWith({
      lookup: { kind: 'local_id', id: 'account-1' },
      operation: 'Admin Volumetrica account relink',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    expectNoRepairSinkWork()
  })

  it.each([
    null,
    [],
    'not-an-object',
    7,
  ])('rejects a non-object relink body before provider admission or sinks: %j', async (body) => {
    const response = await relinkVolumetrica(jsonRequest(
      '/api/admin/accounts/relink-volumetrica',
      body,
    ))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'JSON object body required',
    })
    expect(mocks.admitLegacyAdminAccountStrict).not.toHaveBeenCalled()
    expectNoRepairSinkWork()
    expect(mocks.getUserById).toHaveBeenCalledTimes(1)
    expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)
  })

  it('rejects a string dryRun value instead of truthy-casting it', async () => {
    const response = await relinkVolumetrica(relinkRequest({
      dryRun: 'false',
    }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'dryRun must be a boolean when provided',
    })
    expect(mocks.admitLegacyAdminAccountStrict).not.toHaveBeenCalled()
    expectNoRepairSinkWork()
    expect(mocks.getUserById).toHaveBeenCalledTimes(1)
    expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)
  })

  it('rejects corrupt attribution before relink same-target, SQL, mutation, and audit work', async () => {
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      deniedCorrupt(),
    )

    const response = await relinkVolumetrica(relinkRequest({
      newVolumetricaAccountId: 'vol-old',
      dryRun: false,
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'account_provider_attribution_invalid',
    })
    expectNoRepairSinkWork()
  })

  it('rejects a TradeSea funded reprovision before no-drift, vendor, mutation, and audit work', async () => {
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      deniedTradesea({ accountType: 'funded' }),
    )

    const response = await reprovisionVolFunded(reprovisionRequest({
      dryRun: false,
      disableOldVolAccount: true,
      reuseOrphanIfFound: true,
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    })
    expect(mocks.admitLegacyAdminAccountStrict).toHaveBeenCalledWith({
      lookup: { kind: 'local_id', id: 'account-1' },
      operation: 'Admin Volumetrica funded-account reprovision',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    expectNoRepairSinkWork()
  })

  it('rejects corrupt attribution before funded-row validation and every reprovision sink', async () => {
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      deniedCorrupt({ accountType: 'evaluation' }),
    )

    const response = await reprovisionVolFunded(reprovisionRequest({
      dryRun: true,
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'account_provider_attribution_invalid',
    })
    expectNoRepairSinkWork()
  })

  it('returns 500 with no relink sinks when provider admission throws', async () => {
    mocks.admitLegacyAdminAccountStrict.mockRejectedValue(
      new Error('account lookup unavailable'),
    )

    const response = await relinkVolumetrica(relinkRequest({
      dryRun: false,
    }))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      error: 'account lookup unavailable',
    })
    expectNoRepairSinkWork()
  })

  it('returns 500 with no reprovision sinks when provider admission throws', async () => {
    mocks.admitLegacyAdminAccountStrict.mockRejectedValue(
      new Error('account lookup unavailable'),
    )

    const response = await reprovisionVolFunded(reprovisionRequest({
      dryRun: false,
      disableOldVolAccount: true,
    }))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      error: 'account lookup unavailable',
    })
    expectNoRepairSinkWork()
  })

  it('returns 409 when relink identity revalidation is lost before owner, vendor, or SQL work', async () => {
    mocks.revalidateExactAdminAccountStrict.mockResolvedValue(null)

    const response = await relinkVolumetrica(relinkRequest({
      dryRun: true,
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error: 'Account identity changed after provider admission; refresh and retry',
      code: 'account_provider_attribution_changed',
    })
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledTimes(1)
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledWith(
      frozenIdentity(),
    )
    expectNoVendorOrMutationWork()
    expect(mocks.getUserById).toHaveBeenCalledTimes(1)
  })

  it('keeps relink apply fail-closed after provider admission and before every downstream sink', async () => {
    const response = await relinkVolumetrica(relinkRequest({
      dryRun: false,
    }))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error:
        'Volumetrica relink apply is temporarily disabled while exact '
        + 'account-link generation fences are installed. Use dry-run for '
        + 'diagnostics; no account link was changed.',
      code: 'relink_apply_not_enabled',
      dryRunAvailable: true,
    })
    expect(mocks.admitLegacyAdminAccountStrict).toHaveBeenCalledWith({
      lookup: { kind: 'local_id', id: 'account-1' },
      operation: 'Admin Volumetrica account relink',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    expect(mocks.revalidateExactAdminAccountStrict).not.toHaveBeenCalled()
    expectNoVendorOrMutationWork()
    expect(mocks.getUserById).toHaveBeenCalledTimes(1)
    expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)
  })

  it('returns 409 when reprovision identity revalidation is lost before vendor or mutation work', async () => {
    mocks.revalidateExactAdminAccountStrict.mockResolvedValue(null)

    const response = await reprovisionVolFunded(reprovisionRequest({
      dryRun: false,
      disableOldVolAccount: true,
    }))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error: 'Account identity changed after provider admission; refresh and retry',
      code: 'account_provider_attribution_changed',
    })
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledTimes(1)
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledWith(
      frozenIdentity(),
    )
    expectNoVendorOrMutationWork()
    expect(mocks.getUserById).toHaveBeenCalledTimes(2)
    expect(mocks.numericToSizeKey).toHaveBeenCalledWith(50_000)
    expect(mocks.normalizeAccountStyle).toHaveBeenCalledWith('track')
    expect(mocks.getAccountConfig).toHaveBeenCalledWith('50k', 'track')
  })

  it('preserves a clean Volumetrica relink dry-run without applying or auditing it', async () => {
    mocks.getAccountsByUserId.mockResolvedValue({
      success: true,
      data: [{
        accountId: 'vol-new',
        balance: 50_600,
        initialBalance: 50_000,
        tradingRuleId: 'funded-rule-50',
        header: 'RED-NEW',
        description: 'Funded Account - $50K',
      }],
    })

    const response = await relinkVolumetrica(relinkRequest())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      dryRun: true,
      plan: {
        localAccountId: 'account-1',
        oldVolumetricaAccountId: 'vol-old',
        newVolumetricaAccountId: 'vol-new',
        newVolDetails: {
          balance: 50_600,
          initialBalance: 50_000,
          tradingRuleId: 'funded-rule-50',
          header: 'RED-NEW',
        },
        reason: 'repair incorrect vendor link',
      },
    })
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledTimes(1)
    expect(mocks.getAccountsByUserId).toHaveBeenCalledWith(OWNER.volumetricaUserId)
    expect(mocks.sqlQuery).toHaveBeenCalledTimes(1)
    expect(String(mocks.sqlQuery.mock.calls[0][0])).toMatch(
      /SELECT id\s+FROM accounts/,
    )
    const duplicateQuery = String(mocks.sqlQuery.mock.calls[0][0])
    expect(duplicateQuery).toMatch(
      /LOWER\(\s+BTRIM\(volumetrica_account_id::text\)\s+COLLATE "C"\s+\)/,
    )
    expect(duplicateQuery).toContain(
      'LOWER(BTRIM($1::text) COLLATE "C")',
    )
    expect(duplicateQuery.match(/COLLATE "C"/g)).toHaveLength(2)
    expect(duplicateQuery).toMatch(
      /NULLIF\(\s+BTRIM\(volumetrica_account_id::text\),\s+''\s+\) IS NOT NULL/,
    )
    expect(mocks.sqlQuery).toHaveBeenCalledWith(
      expect.any(String),
      ['vol-new', 'account-1'],
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
  })

  it('reports a normalized duplicate target during relink dry-run', async () => {
    mocks.getAccountsByUserId.mockResolvedValue({
      success: true,
      data: [{
        accountId: 'Vol-New',
        balance: 50_600,
        initialBalance: 50_000,
        tradingRuleId: 'funded-rule-50',
      }],
    })
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: 'account-2' }],
      rowCount: 1,
    })

    const response = await relinkVolumetrica(relinkRequest({
      newVolumetricaAccountId: 'Vol-New',
    }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error:
        'Another local account (account-2) already points at Vol Vol-New. '
        + 'Refusing — would create duplicate links.',
    })
    const duplicateQuery = String(mocks.sqlQuery.mock.calls[0][0])
    expect(duplicateQuery).toMatch(
      /LOWER\(\s+BTRIM\(volumetrica_account_id::text\)\s+COLLATE "C"\s+\)/,
    )
    expect(duplicateQuery).toContain(
      'LOWER(BTRIM($1::text) COLLATE "C")',
    )
    expect(duplicateQuery.match(/COLLATE "C"/g)).toHaveLength(2)
    expect(duplicateQuery).toMatch(
      /NULLIF\(\s+BTRIM\(volumetrica_account_id::text\),\s+''\s+\) IS NOT NULL/,
    )
    expect(mocks.sqlQuery).toHaveBeenCalledWith(
      expect.any(String),
      ['Vol-New', 'account-1'],
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
  })

  it('preserves a clean Volumetrica no-drift reprovision without listing or mutating', async () => {
    const response = await reprovisionVolFunded(reprovisionRequest({
      dryRun: false,
      disableOldVolAccount: true,
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      action: 'no-drift',
      dryRun: false,
      localAccountId: 'account-1',
      oldVolId: 'vol-old',
      currentVolRuleId: 'funded-rule-50',
      expectedFundedRuleId: 'funded-rule-50',
    })
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledTimes(1)
    expect(mocks.getAccount).toHaveBeenCalledWith('vol-old')
    expect(mocks.getAccountsByUserId).not.toHaveBeenCalled()
    expect(mocks.createTradingAccount).not.toHaveBeenCalled()
    expect(mocks.enableAccount).not.toHaveBeenCalled()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
  })

  it('keeps drifted funded reprovision apply closed before orphan, create, enable, repoint, disable, or audit work', async () => {
    mocks.getAccount.mockResolvedValue({
      success: true,
      data: {
        accountId: 'vol-old',
        tradingRuleId: 'evaluation-rule-50',
        accountHeader: 'RED-EVAL',
      },
    })

    const response = await reprovisionVolFunded(reprovisionRequest({
      dryRun: false,
      disableOldVolAccount: true,
      reuseOrphanIfFound: true,
    }))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error:
        'Volumetrica funded-account reprovision apply is temporarily '
        + 'disabled while exact account-link generation fences and the '
        + 'durable reprovision saga are installed. Use dry-run for '
        + 'diagnostics; no account link was changed.',
      code: 'reprovision_apply_not_enabled',
      dryRunAvailable: true,
      localAccountId: 'account-1',
      oldVolId: 'vol-old',
      currentVolRuleId: 'evaluation-rule-50',
      expectedFundedRuleId: 'funded-rule-50',
    })
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledTimes(1)
    expect(mocks.getAccount).toHaveBeenCalledWith('vol-old')
    expect(mocks.getAccountsByUserId).not.toHaveBeenCalled()
    expect(mocks.createTradingAccount).not.toHaveBeenCalled()
    expect(mocks.enableAccount).not.toHaveBeenCalled()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('preserves a clean Volumetrica drift dry-run without creating, updating, disabling, or auditing', async () => {
    mocks.getAccount.mockResolvedValue({
      success: true,
      data: {
        accountId: 'vol-old',
        tradingRuleId: 'evaluation-rule-50',
        accountHeader: 'RED-EVAL',
      },
    })
    mocks.getAccountsByUserId.mockResolvedValue({
      success: true,
      data: [],
    })

    const response = await reprovisionVolFunded(reprovisionRequest({
      dryRun: true,
      disableOldVolAccount: true,
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      action: 'would-create',
      dryRun: true,
      localAccountId: 'account-1',
      oldVolId: 'vol-old',
      currentVolRuleId: 'evaluation-rule-50',
      expectedFundedRuleId: 'funded-rule-50',
      plan: expect.arrayContaining([
        expect.stringContaining('createTradingAccount'),
        expect.stringContaining('disableAccount(vol-old'),
      ]),
    })
    expect(mocks.revalidateExactAdminAccountStrict).toHaveBeenCalledTimes(2)
    expect(mocks.getAccount).toHaveBeenCalledWith('vol-old')
    expect(mocks.getAccountsByUserId).toHaveBeenCalledWith(OWNER.volumetricaUserId)
    expect(mocks.createTradingAccount).not.toHaveBeenCalled()
    expect(mocks.enableAccount).not.toHaveBeenCalled()
    expect(mocks.disableAccount).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
  })
})
