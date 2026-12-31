import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  getAccountByVolumetricaId: vi.fn(),
  updateAccount: vi.fn(),
  deleteAccount: vi.fn(),
  createTrade: vi.fn(),
  logWebhook: vi.fn(),
  sqlTag: vi.fn(),
  sqlQuery: vi.fn(),
  admitLegacyAdminAccountStrict: vi.fn(),
  revalidateExactAdminAccountStrict: vi.fn(),
  changeAccountSchedule: vi.fn(),
  disableAccount: vi.fn(),
  disableAccountOnce: vi.fn(),
  deleteTradingAccount: vi.fn(),
  getHistoricalTrades: vi.fn(),
  getSymbolMap: vi.fn(),
  normalizeTradeRow: vi.fn(),
  getAccountReport: vi.fn(),
  getAccountDailySnapshots: vi.fn(),
  classifyAdminAccountVendorError: vi.fn(),
  classifyAdminAccountVendorResult: vi.fn(),
  finalizeExactAdminAccountOperationStrict: vi.fn(),
  prepareExactAdminAccountOperationStrict: vi.fn(),
  recordAdminAccountVendorOutcomeStrict: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  getAccountByVolumetricaId: mocks.getAccountByVolumetricaId,
  updateAccount: mocks.updateAccount,
  deleteAccount: mocks.deleteAccount,
  createTrade: mocks.createTrade,
  logWebhook: mocks.logWebhook,
}))

vi.mock('@vercel/postgres', () => ({
  sql: Object.assign(mocks.sqlTag, {
    query: mocks.sqlQuery,
  }),
}))

vi.mock('@/lib/admin-legacy-account-admission', () => ({
  admitLegacyAdminAccountStrict: mocks.admitLegacyAdminAccountStrict,
  revalidateExactAdminAccountStrict: mocks.revalidateExactAdminAccountStrict,
  ADMIN_ACCOUNT_IDENTITY_CHANGED: {
    error: 'Account identity changed after provider admission; refresh and retry',
    code: 'account_provider_attribution_changed',
  },
}))

vi.mock('@/lib/admin-account-destructive-operations', () => ({
  classifyAdminAccountVendorError:
    mocks.classifyAdminAccountVendorError,
  classifyAdminAccountVendorResult:
    mocks.classifyAdminAccountVendorResult,
  finalizeExactAdminAccountOperationStrict:
    mocks.finalizeExactAdminAccountOperationStrict,
  prepareExactAdminAccountOperationStrict:
    mocks.prepareExactAdminAccountOperationStrict,
  recordAdminAccountVendorOutcomeStrict:
    mocks.recordAdminAccountVendorOutcomeStrict,
}))

vi.mock('@/lib/volumetrica', () => ({
  changeAccountSchedule: mocks.changeAccountSchedule,
  disableAccount: mocks.disableAccount,
  disableAccountOnce: mocks.disableAccountOnce,
  deleteTradingAccount: mocks.deleteTradingAccount,
  getHistoricalTrades: mocks.getHistoricalTrades,
  getSymbolMap: mocks.getSymbolMap,
  normalizeTradeRow: mocks.normalizeTradeRow,
  getAccountReport: mocks.getAccountReport,
  getAccountDailySnapshots: mocks.getAccountDailySnapshots,
}))

import { POST as changeSchedule } from '@/app/api/admin/accounts/schedule/route'
import { POST as cancelAccount } from '@/app/api/admin/accounts/cancel/route'
import { DELETE as deleteAccount } from '@/app/api/admin/accounts/delete/route'
import { POST as backfillTrades } from '@/app/api/admin/accounts/backfill-trades/route'
import { POST as fetchReport } from '@/app/api/admin/accounts/report/route'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}

function storedVolAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'account-1',
    userId: 'trader-1',
    provider: 'volumetrica',
    volumetricaAccountId: 'vol-account-1',
    externalAccountId: null,
    externalUserId: null,
    accountType: 'evaluation',
    accountSize: 50_000,
    status: 'active',
    billingStyle: 'standard',
    accountStyle: 'track',
    fundedEvalAccountId: null,
    provisioningError: null,
    cycleStartedAt: null,
    splitBasisAt: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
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
    provider: 'volumetrica',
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
  body: Record<string, unknown>,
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

function deleteRequest(
  accountId = 'vol-account-1',
  options: { force?: boolean; reason?: string } = {},
): NextRequest {
  const params = new URLSearchParams({ accountId })
  return new NextRequest(
    `https://pilot.test/api/admin/accounts/delete?${params.toString()}`,
    {
      method: 'DELETE',
      headers: {
        cookie: 'token=valid-admin-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        force: options.force === true,
        reason: options.reason,
      }),
    },
  )
}

function expectNoAccountSinkWork() {
  expect(mocks.getAccountById).not.toHaveBeenCalled()
  expect(mocks.getAccountByVolumetricaId).not.toHaveBeenCalled()
  expect(mocks.revalidateExactAdminAccountStrict).not.toHaveBeenCalled()
  expect(mocks.sqlTag).not.toHaveBeenCalled()
  expect(mocks.sqlQuery).not.toHaveBeenCalled()
  expect(mocks.changeAccountSchedule).not.toHaveBeenCalled()
  expect(mocks.disableAccount).not.toHaveBeenCalled()
  expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
  expect(mocks.deleteTradingAccount).not.toHaveBeenCalled()
  expect(mocks.getHistoricalTrades).not.toHaveBeenCalled()
  expect(mocks.getSymbolMap).not.toHaveBeenCalled()
  expect(mocks.normalizeTradeRow).not.toHaveBeenCalled()
  expect(mocks.getAccountReport).not.toHaveBeenCalled()
  expect(mocks.getAccountDailySnapshots).not.toHaveBeenCalled()
  expect(mocks.updateAccount).not.toHaveBeenCalled()
  expect(mocks.deleteAccount).not.toHaveBeenCalled()
  expect(mocks.createTrade).not.toHaveBeenCalled()
  expect(mocks.logWebhook).not.toHaveBeenCalled()
  expect(
    mocks.prepareExactAdminAccountOperationStrict,
  ).not.toHaveBeenCalled()
  expect(
    mocks.recordAdminAccountVendorOutcomeStrict,
  ).not.toHaveBeenCalled()
  expect(
    mocks.finalizeExactAdminAccountOperationStrict,
  ).not.toHaveBeenCalled()
}

const DENIED_ROUTES = [
  {
    label: 'schedule',
    invoke: () => changeSchedule(jsonRequest(
      '/api/admin/accounts/schedule',
      {
        accountId: 'account-1',
        startDate: '2026-08-04T00:00:00.000Z',
        dryRun: true,
      },
    )),
    lookup: { kind: 'local_id', id: 'account-1' },
  },
  {
    label: 'cancel with force and vendor disable requested',
    invoke: () => cancelAccount(jsonRequest(
      '/api/admin/accounts/cancel',
      {
        accountId: 'account-1',
        reason: 'support repair',
        disableInVol: true,
        force: true,
        dryRun: true,
      },
    )),
    lookup: { kind: 'local_id', id: 'account-1' },
  },
  {
    label: 'delete of an otherwise terminal account',
    invoke: () => deleteAccount(deleteRequest('tradesea:red0001')),
    lookup: { kind: 'volumetrica_id', id: 'tradesea:red0001' },
  },
  {
    label: 'trade backfill',
    invoke: () => backfillTrades(jsonRequest(
      '/api/admin/accounts/backfill-trades',
      {
        accountId: 'account-1',
        startDt: '2026-07-01T00:00:00.000Z',
        endDt: '2026-08-01T00:00:00.000Z',
        dryRun: true,
      },
    )),
    lookup: { kind: 'local_id', id: 'account-1' },
  },
  {
    label: 'report and daily snapshots',
    invoke: () => fetchReport(jsonRequest(
      '/api/admin/accounts/report',
      {
        accountId: 'account-1',
        startDt: '2026-07-01T00:00:00.000Z',
        endDt: '2026-08-01T00:00:00.000Z',
        dryRun: true,
      },
    )),
    lookup: { kind: 'local_id', id: 'account-1' },
  },
] as const

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()

  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const account = storedVolAccount()
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockResolvedValue(ADMIN)
  mocks.getAccountById.mockResolvedValue(account)
  mocks.getAccountByVolumetricaId.mockResolvedValue(account)
  mocks.admitLegacyAdminAccountStrict.mockResolvedValue(admittedVol(account))
  mocks.revalidateExactAdminAccountStrict.mockResolvedValue(account)
  mocks.sqlTag.mockResolvedValue({ rows: [{ n: 0 }] })
  mocks.sqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
  mocks.changeAccountSchedule.mockResolvedValue({ success: true })
  mocks.disableAccount.mockResolvedValue({ success: true, message: 'disabled' })
  mocks.disableAccountOnce.mockResolvedValue({
    success: true,
    message: 'disabled',
  })
  mocks.deleteTradingAccount.mockResolvedValue({ success: true })
  mocks.updateAccount.mockResolvedValue({
    ...account,
    status: 'cancelled',
  })
  mocks.deleteAccount.mockResolvedValue(true)
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.getHistoricalTrades.mockResolvedValue({
    success: true,
    data: [],
  })
  mocks.getSymbolMap.mockResolvedValue(new Map())
  mocks.normalizeTradeRow.mockReturnValue({
    tradeId: 'trade-1',
    symbol: 'ES',
    side: 'long',
    quantity: 1,
    entryPrice: 5_000,
    exitPrice: 5_010,
    pnl: 500,
    commission: 4,
    netPnl: 496,
    openedAt: '2026-07-31T15:00:00.000Z',
    closedAt: '2026-07-31T15:05:00.000Z',
    durationSeconds: 300,
    maxAdverseExcursion: -50,
    maxFavorableExcursion: 550,
  })
  mocks.createTrade.mockResolvedValue('trade-local-1')
  mocks.getAccountReport.mockResolvedValue({
    success: true,
    data: { balance: 50_500 },
  })
  mocks.getAccountDailySnapshots.mockResolvedValue({
    success: true,
    data: [{ date: '2026-07-31', balance: 50_500 }],
  })
  mocks.prepareExactAdminAccountOperationStrict.mockImplementation(
    async (input: any) => ({
      kind: 'prepared',
      operation: {
        id: `aado-${input.operation}`,
        accountId: input.account.id,
        operation: input.operation,
        vendorTarget: input.vendorAccountId,
        vendorAction: input.vendorAction,
        vendorOutcome: input.vendorAction ? 'pending' : 'not_requested',
        vendorStatusCode: null,
        vendorMessage: null,
        localOutcome: 'pending',
        forceRequested: input.force,
      },
    }),
  )
  mocks.classifyAdminAccountVendorResult.mockImplementation(
    (operation: string, result: any) => ({
      outcome: result?.success
        ? 'succeeded'
        : operation === 'delete' && result?.statusCode === 404
          ? 'already_absent'
          : 'failed',
      statusCode: result?.statusCode ?? null,
      message: result?.message ?? null,
    }),
  )
  mocks.classifyAdminAccountVendorError.mockReturnValue({
    outcome: 'ambiguous',
    statusCode: null,
    message: 'vendor threw',
  })
  mocks.recordAdminAccountVendorOutcomeStrict.mockImplementation(
    async ({ operationId, result }: any) => ({
      id: operationId,
      accountId: 'account-1',
      operation: operationId.includes('delete') ? 'delete' : 'cancel',
      vendorTarget: 'vol-account-1',
      vendorAction: operationId.includes('delete') ? 'delete' : 'disable',
      vendorOutcome: result.outcome,
      vendorStatusCode: result.statusCode,
      vendorMessage: result.message,
      localOutcome: 'pending',
      forceRequested: true,
    }),
  )
  mocks.finalizeExactAdminAccountOperationStrict.mockImplementation(
    async (operationId: string) => ({
      kind: 'applied',
      operationId,
      replay: false,
      account: {
        id: 'account-1',
        userId: 'trader-1',
        status: 'cancelled',
        provider: 'volumetrica',
        volumetricaAccountId: 'vol-account-1',
        externalAccountId: null,
        externalUserId: null,
        provisioningError: 'retired',
      },
    }),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('legacy Vol admin account sink provider admission', () => {
  it.each(DENIED_ROUTES)(
    '$label permanently rejects TradeSea before every sink',
    async ({ invoke, lookup }) => {
      const terminalOverrides = lookup.kind === 'volumetrica_id'
        ? { status: 'failed' }
        : lookup.id === 'account-1'
          ? { status: 'cancelled' }
          : {}
      mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
        deniedTradesea(terminalOverrides),
      )

      const response = await invoke()

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({
        code: 'admin_account_provider_not_supported',
        provider: 'tradesea',
      })
      expect(mocks.admitLegacyAdminAccountStrict).toHaveBeenCalledTimes(1)
      expect(mocks.admitLegacyAdminAccountStrict).toHaveBeenCalledWith(
        expect.objectContaining({
          lookup,
          supportedProviders: ['volumetrica'],
        }),
      )
      expectNoAccountSinkWork()
    },
  )

  it.each(DENIED_ROUTES)(
    '$label rejects corrupt attribution before every sink',
    async ({ invoke, lookup }) => {
      mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
        deniedCorrupt({ status: 'cancelled' }),
      )

      const response = await invoke()

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({
        code: 'account_provider_attribution_invalid',
      })
      expect(mocks.admitLegacyAdminAccountStrict).toHaveBeenCalledTimes(1)
      expect(mocks.admitLegacyAdminAccountStrict).toHaveBeenCalledWith(
        expect.objectContaining({
          lookup,
          supportedProviders: ['volumetrica'],
        }),
      )
      expectNoAccountSinkWork()
    },
  )

  it('preserves a clean Volumetrica schedule change', async () => {
    const response = await changeSchedule(jsonRequest(
      '/api/admin/accounts/schedule',
      {
        accountId: 'account-1',
        startDate: '2026-08-04T00:00:00.000Z',
        endDate: '2026-08-30T00:00:00.000Z',
      },
    ))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true })
    expect(mocks.changeAccountSchedule).toHaveBeenCalledWith(
      'vol-account-1',
      '2026-08-04T00:00:00.000Z',
      '2026-08-30T00:00:00.000Z',
    )
  })

  it('preserves a forced clean Volumetrica cancellation with vendor disable', async () => {
    const account = storedVolAccount({ accountType: 'funded' })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(admittedVol(account))
    mocks.revalidateExactAdminAccountStrict.mockResolvedValue(account)
    mocks.updateAccount.mockResolvedValue({ ...account, status: 'cancelled' })

    const response = await cancelAccount(jsonRequest(
      '/api/admin/accounts/cancel',
      {
        accountId: 'account-1',
        reason: 'duplicate funded repair',
        disableInVol: true,
        force: true,
      },
    ))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      account: { status: 'cancelled' },
      vol: { attempted: true, success: true },
    })
    expect(mocks.sqlTag).not.toHaveBeenCalled()
    expect(mocks.disableAccountOnce).toHaveBeenCalledWith(
      'vol-account-1',
      expect.stringContaining('Cancelled by admin'),
    )
    expect(
      mocks.prepareExactAdminAccountOperationStrict,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'cancel',
        account,
        vendorAccountId: 'vol-account-1',
        vendorAction: 'disable',
        force: true,
      }),
    )
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
    expect(
      mocks.recordAdminAccountVendorOutcomeStrict,
    ).toHaveBeenCalledTimes(1)
    expect(
      mocks.finalizeExactAdminAccountOperationStrict,
    ).toHaveBeenCalledWith('aado-cancel')
  })

  it('preserves deletion of a clean disabled Volumetrica account', async () => {
    const account = storedVolAccount({ status: 'disabled' })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(admittedVol(account))
    mocks.revalidateExactAdminAccountStrict.mockResolvedValue(account)

    const response = await deleteAccount(deleteRequest())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      account: { status: 'cancelled' },
      message: expect.stringContaining('evidence retained'),
    })
    expect(mocks.deleteTradingAccount).toHaveBeenCalledWith('vol-account-1')
    expect(mocks.deleteAccount).not.toHaveBeenCalled()
    expect(
      mocks.prepareExactAdminAccountOperationStrict,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'delete',
        account,
        vendorAccountId: 'vol-account-1',
        vendorAction: 'delete',
      }),
    )
    expect(
      mocks.finalizeExactAdminAccountOperationStrict,
    ).toHaveBeenCalledWith('aado-delete')
  })

  it('resumes a post-outcome force confirmation without repeating the vendor call', async () => {
    const account = storedVolAccount({
      accountType: 'funded',
      status: 'active',
    })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )
    mocks.prepareExactAdminAccountOperationStrict.mockResolvedValue({
      kind: 'resume',
      operation: {
        id: 'aado-existing-cancel',
        accountId: account.id,
        operation: 'cancel',
        vendorTarget: 'vol-account-1',
        vendorAction: 'disable',
        vendorOutcome: 'ambiguous',
        vendorStatusCode: 500,
        vendorMessage: 'unknown vendor result',
        localOutcome: 'pending',
        forceRequested: true,
        vendorOutcomeOverrideConfirmed: true,
      },
    })

    const response = await cancelAccount(jsonRequest(
      '/api/admin/accounts/cancel',
      {
        accountId: account.id,
        reason: 'manually verified vendor state',
        disableInVol: true,
        force: true,
      },
    ))

    expect(response.status).toBe(200)
    expect(
      mocks.prepareExactAdminAccountOperationStrict,
    ).toHaveBeenCalledWith(expect.objectContaining({
      force: true,
      vendorAction: 'disable',
    }))
    expect(mocks.disableAccountOnce).not.toHaveBeenCalled()
    expect(
      mocks.recordAdminAccountVendorOutcomeStrict,
    ).not.toHaveBeenCalled()
    expect(
      mocks.finalizeExactAdminAccountOperationStrict,
    ).toHaveBeenCalledWith('aado-existing-cancel')
  })

  it('leaves local state unchanged on a conclusive vendor-disable rejection', async () => {
    const account = storedVolAccount({ accountType: 'funded' })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )
    mocks.disableAccountOnce.mockResolvedValue({
      success: false,
      statusCode: 409,
      message: 'account has an open position',
    })
    mocks.finalizeExactAdminAccountOperationStrict.mockResolvedValue({
      kind: 'vendor_rejected',
      operationId: 'aado-cancel',
      vendorOutcome: 'failed',
    })

    const response = await cancelAccount(jsonRequest(
      '/api/admin/accounts/cancel',
      {
        accountId: account.id,
        reason: 'duplicate funded repair',
        disableInVol: true,
        force: false,
      },
    ))

    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({
      code: 'vendor_disable_rejected',
      operationId: 'aado-cancel',
    })
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
  })

  it('reports a late-trade cancel guard separately from vendor ambiguity', async () => {
    const account = storedVolAccount({
      accountType: 'funded',
      status: 'active',
    })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )
    mocks.finalizeExactAdminAccountOperationStrict.mockResolvedValue({
      kind: 'requires_force',
      operationId: 'aado-cancel',
      reason: 'trade_guard',
      tradeCount: 1,
      vendorOutcome: 'succeeded',
    })

    const response = await cancelAccount(jsonRequest(
      '/api/admin/accounts/cancel',
      {
        accountId: account.id,
        reason: 'duplicate funded repair',
        disableInVol: true,
        force: false,
      },
    ))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_trade_guard_requires_force',
      operationId: 'aado-cancel',
      tradeCount: 1,
      vendorOutcome: 'succeeded',
      vendorAlreadyHandled: true,
      requiresForce: true,
    })
  })

  it('requires force before any vendor call for a protected funded retirement', async () => {
    const account = storedVolAccount({
      accountType: 'funded',
      status: 'disabled',
    })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )
    mocks.prepareExactAdminAccountOperationStrict.mockResolvedValue({
      kind: 'requires_force',
      tradeCount: 12,
    })

    const response = await deleteAccount(deleteRequest(
      'vol-account-1',
      { reason: 'retire duplicate' },
    ))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      requiresForce: true,
      tradeCount: 12,
    })
    expect(mocks.deleteTradingAccount).not.toHaveBeenCalled()
    expect(
      mocks.finalizeExactAdminAccountOperationStrict,
    ).not.toHaveBeenCalled()
  })

  it('passes an explicit force confirmation into exact retirement preparation', async () => {
    const account = storedVolAccount({
      accountType: 'funded',
      status: 'disabled',
    })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )

    const response = await deleteAccount(deleteRequest(
      'vol-account-1',
      { force: true, reason: 'duplicate funded account' },
    ))

    expect(response.status).toBe(200)
    expect(
      mocks.prepareExactAdminAccountOperationStrict,
    ).toHaveBeenCalledWith(expect.objectContaining({
      force: true,
      reason: 'duplicate funded account',
    }))
  })

  it('marks a post-vendor retirement trade guard as local-only force', async () => {
    const account = storedVolAccount({
      accountType: 'funded',
      status: 'disabled',
    })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )
    mocks.finalizeExactAdminAccountOperationStrict.mockResolvedValue({
      kind: 'requires_force',
      operationId: 'aado-delete',
      reason: 'trade_guard',
      tradeCount: 3,
      vendorOutcome: 'succeeded',
    })

    const response = await deleteAccount(deleteRequest(
      'vol-account-1',
      { reason: 'retire duplicate funded account' },
    ))

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_trade_guard_requires_force',
      operationId: 'aado-delete',
      tradeCount: 3,
      vendorAlreadyHandled: true,
      requiresForce: true,
    })
    expect(mocks.deleteTradingAccount).toHaveBeenCalledTimes(1)
    expect(mocks.deleteAccount).not.toHaveBeenCalled()
  })

  it('never tombstones locally when the vendor conclusively rejects deletion', async () => {
    const account = storedVolAccount({ status: 'disabled' })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )
    mocks.deleteTradingAccount.mockResolvedValue({
      success: false,
      statusCode: 400,
      message: 'account is active',
    })
    mocks.finalizeExactAdminAccountOperationStrict.mockResolvedValue({
      kind: 'vendor_rejected',
      operationId: 'aado-delete',
      vendorOutcome: 'failed',
    })

    const response = await deleteAccount(deleteRequest())

    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({
      code: 'vendor_delete_rejected',
      operationId: 'aado-delete',
    })
    expect(mocks.deleteAccount).not.toHaveBeenCalled()
  })

  it('surfaces an unpersisted post-vendor result and forbids a blind retry', async () => {
    const account = storedVolAccount({ status: 'disabled' })
    mocks.admitLegacyAdminAccountStrict.mockResolvedValue(
      admittedVol(account),
    )
    mocks.recordAdminAccountVendorOutcomeStrict.mockRejectedValue(
      new Error('database unavailable'),
    )

    const response = await deleteAccount(deleteRequest())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'admin_account_vendor_outcome_persist_failed',
      operationId: 'aado-delete',
      requiresReview: true,
    })
    expect(
      mocks.finalizeExactAdminAccountOperationStrict,
    ).not.toHaveBeenCalled()
    expect(mocks.deleteAccount).not.toHaveBeenCalled()
  })

  it('preserves clean Volumetrica trade backfill evidence', async () => {
    const rawTrade = { TradeId: 42, ContractId: 1 }
    mocks.getHistoricalTrades.mockResolvedValue({
      success: true,
      data: [rawTrade],
    })

    const response = await backfillTrades(jsonRequest(
      '/api/admin/accounts/backfill-trades',
      {
        accountId: 'account-1',
        startDt: '2026-07-01T00:00:00.000Z',
        endDt: '2026-08-01T00:00:00.000Z',
      },
    ))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      total: 1,
      inserted: 1,
      skipped: 0,
    })
    expect(mocks.getHistoricalTrades).toHaveBeenCalledWith(
      'vol-account-1',
      '2026-07-01T00:00:00.000Z',
      '2026-08-01T00:00:00.000Z',
    )
    expect(mocks.createTrade).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'account-1',
        volumetricaAccountId: 'vol-account-1',
        webhookPayload: rawTrade,
      }),
    )
  })

  it('preserves clean Volumetrica report and snapshot reads', async () => {
    const response = await fetchReport(jsonRequest(
      '/api/admin/accounts/report',
      {
        accountId: 'account-1',
        startDt: '2026-07-01T00:00:00.000Z',
        endDt: '2026-08-01T00:00:00.000Z',
      },
    ))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      report: { balance: 50_500 },
      dailySnapshots: [{ date: '2026-07-31', balance: 50_500 }],
    })
    expect(mocks.getAccountReport).toHaveBeenCalledWith(
      'vol-account-1',
      '2026-07-01T00:00:00.000Z',
      '2026-08-01T00:00:00.000Z',
    )
    expect(mocks.getAccountDailySnapshots).toHaveBeenCalledWith(
      'vol-account-1',
      '2026-07-01T00:00:00.000Z',
    )
  })
})
