import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getUserByEmail: vi.fn(),
  ensureSchema: vi.fn(),
  addPowerupInventoryItem: vi.fn(),
  logWebhook: vi.fn(),
  getAccountByIdStrict: vi.fn(),
  ensureSchemaStrict: vi.fn(),
  mutateExactAdminAccountPowerupStrict: vi.fn(),
  getPowerup: vi.fn(),
  isSessionBoostSlug: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getUserByEmail: mocks.getUserByEmail,
  ensureSchema: mocks.ensureSchema,
  addPowerupInventoryItem: mocks.addPowerupInventoryItem,
  logWebhook: mocks.logWebhook,
  getAccountByIdStrict: mocks.getAccountByIdStrict,
  ensureSchemaStrict: mocks.ensureSchemaStrict,
  mutateExactAdminAccountPowerupStrict:
    mocks.mutateExactAdminAccountPowerupStrict,
}))

vi.mock('@/lib/powerups', () => ({
  getPowerup: mocks.getPowerup,
}))

vi.mock('@/lib/session-boosts', () => ({
  isSessionBoostSlug: mocks.isSessionBoostSlug,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getTradeseaReleaseDecision,
  TRADESEA_INTERNAL_ACTION_DISABLED: {
    error:
      'TradeSea expansive actions are disabled until the internal-canary controls are approved.',
    code: 'tradesea_internal_action_disabled',
  },
}))

import { POST as grantPowerup } from '@/app/api/admin/powerups/grant/route'
import { POST as revokePowerup } from '@/app/api/admin/powerups/revoke/route'
import {
  mutateAdminAccountPowerupExact,
} from '@/lib/admin-powerup-account-mutation'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}

const DIRECT_ROUTES = [
  {
    label: 'grant',
    path: '/api/admin/powerups/grant',
    handler: grantPowerup,
    body: { accountId: 'account-1', powerupType: 'mae' },
  },
  {
    label: 'revoke',
    path: '/api/admin/powerups/revoke',
    handler: revokePowerup,
    body: { accountId: 'account-1', powerupType: 'mae' },
  },
] as const

type ExactResult = {
  account: {
    id: string
    userId: string
    volumetricaAccountId: string | null
    accountType: string
    accountSize: number
    provider: string | null
    externalAccountId: string | null
    externalUserId: string | null
  }
  beforePowerups: Record<string, Record<string, unknown>>
  powerups: Record<string, Record<string, unknown>>
  wasPresent: boolean
}

function storedAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'account-1',
    userId: 'trader-1',
    provider: 'volumetrica',
    volumetricaAccountId: 'vol-account-1',
    externalAccountId: null,
    externalUserId: null,
    accountType: 'evaluation',
    accountSize: 50_000,
    ...overrides,
  }
}

function exactResult(overrides: Partial<ExactResult> = {}): ExactResult {
  return {
    account: storedAccount() as ExactResult['account'],
    beforePowerups: {},
    powerups: {
      mae: {
        purchasedAt: '2026-08-01T12:00:00.000Z',
        orderRef: 'admin-grant',
      },
    },
    wasPresent: false,
    ...overrides,
  }
}

function serviceInput(
  overrides: Partial<Parameters<typeof mutateAdminAccountPowerupExact>[0]> = {},
): Parameters<typeof mutateAdminAccountPowerupExact>[0] {
  return {
    operation: 'grant',
    accountId: 'account-1',
    powerupType: 'mae',
    adminId: ADMIN.id,
    adminEmail: ADMIN.email,
    reason: 'customer care',
    powerupLabel: 'MAE Reset',
    ruleKey: 'mae',
    noOp: false,
    ...overrides,
  }
}

function post(
  path: string,
  body: Record<string, unknown>,
  token: string | null = 'valid-admin-token',
): NextRequest {
  return new NextRequest(`https://pilot.test${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { cookie: `token=${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
}

function expectNoPowerupWork() {
  expect(mocks.getPowerup).not.toHaveBeenCalled()
  expect(mocks.isSessionBoostSlug).not.toHaveBeenCalled()
  expect(mocks.getUserByEmail).not.toHaveBeenCalled()
  expect(mocks.ensureSchema).not.toHaveBeenCalled()
  expect(mocks.addPowerupInventoryItem).not.toHaveBeenCalled()
  expect(mocks.logWebhook).not.toHaveBeenCalled()
  expect(mocks.getAccountByIdStrict).not.toHaveBeenCalled()
  expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
  expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
  expect(mocks.mutateExactAdminAccountPowerupStrict).not.toHaveBeenCalled()
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()

  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})

  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockResolvedValue(ADMIN)
  mocks.getUserByEmail.mockResolvedValue({
    id: 'trader-1',
    email: 'trader@example.com',
  })
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.addPowerupInventoryItem.mockResolvedValue(undefined)
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.getAccountByIdStrict.mockResolvedValue(storedAccount())
  mocks.ensureSchemaStrict.mockResolvedValue(undefined)
  mocks.mutateExactAdminAccountPowerupStrict.mockResolvedValue(exactResult())
  mocks.getPowerup.mockImplementation((slug: string) => (
    slug === 'retired_conduct_waiver'
      ? undefined
      : {
          type: slug,
          label: `Power-up ${slug}`,
          ruleKey: `rule:${slug}`,
          bonusPct: 0.1,
        }
  ))
  mocks.isSessionBoostSlug.mockImplementation(
    (slug: string) => slug.startsWith('session_boost_'),
  )
  mocks.getTradeseaReleaseDecision.mockReturnValue({
    allowed: false,
    capability: 'admin_expansive_write',
    ceiling: 'coming_soon',
    reason: 'runtime_control_missing',
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('admin power-up route authorization and inventory isolation', () => {
  it.each(DIRECT_ROUTES)(
    '$label rejects anonymous requests before parsing or doing any power-up work',
    async ({ path, body, handler }) => {
      const request = post(path, body, null)
      const jsonSpy = vi.spyOn(request, 'json')

      const response = await handler(request)

      expect(response.status).toBe(401)
      expect(jsonSpy).not.toHaveBeenCalled()
      expect(mocks.verifyToken).not.toHaveBeenCalled()
      expect(mocks.getUserById).not.toHaveBeenCalled()
      expectNoPowerupWork()
    },
  )

  it.each(DIRECT_ROUTES)(
    '$label rejects a non-admin before parsing or doing any power-up work',
    async ({ path, body, handler }) => {
      mocks.getUserById.mockResolvedValue({
        id: 'trader-1',
        email: 'trader@example.com',
        isAdmin: false,
      })
      const request = post(path, body)
      const jsonSpy = vi.spyOn(request, 'json')

      const response = await handler(request)

      expect(response.status).toBe(403)
      expect(jsonSpy).not.toHaveBeenCalled()
      expect(mocks.verifyToken).toHaveBeenCalledWith('valid-admin-token')
      expect(mocks.getUserById).toHaveBeenCalledWith(ADMIN.id)
      expectNoPowerupWork()
    },
  )

  it('keeps an inventory grant provider-neutral and outside every strict account/release boundary', async () => {
    const response = await grantPowerup(post(
      '/api/admin/powerups/grant',
      {
        userEmail: ' Trader@Example.COM ',
        powerupType: 'session_boost_ny',
        reason: 'make-good',
      },
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      mode: 'inventory',
      userEmail: 'trader@example.com',
      userId: 'trader-1',
      powerupType: 'session_boost_ny',
    })
    expect(mocks.getUserByEmail).toHaveBeenCalledWith('trader@example.com')
    expect(mocks.ensureSchema).toHaveBeenCalledTimes(1)
    expect(mocks.addPowerupInventoryItem).toHaveBeenCalledWith(
      'trader-1',
      expect.objectContaining({
        id: expect.stringMatching(/^admin_grant_/),
        type: 'session_boost_ny',
        orderRef: `admin-grant:${ADMIN.email}`,
      }),
    )
    expect(mocks.logWebhook).toHaveBeenCalledWith(expect.objectContaining({
      source: 'admin-powerup-grant',
      entityId: 'trader-1',
      entityType: 'user',
      payload: expect.objectContaining({
        mode: 'inventory',
        powerupType: 'session_boost_ny',
      }),
    }))
    expect(mocks.isSessionBoostSlug).not.toHaveBeenCalled()
    expect(mocks.getAccountByIdStrict).not.toHaveBeenCalled()
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.mutateExactAdminAccountPowerupStrict).not.toHaveBeenCalled()
  })
})

describe('TradeSea provider and release admission', () => {
  it.each([
    {
      label: 'grant/explicit',
      path: '/api/admin/powerups/grant',
      handler: grantPowerup,
      body: { accountId: 'account-1', powerupType: 'mae' },
      account: storedAccount({
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:TS-1',
        externalAccountId: 'TS-1',
        externalUserId: 'TS-USER-1',
      }),
    },
    {
      label: 'grant/sentinel',
      path: '/api/admin/powerups/grant',
      handler: grantPowerup,
      body: { accountId: 'account-1', powerupType: 'mae' },
      account: storedAccount({
        provider: null,
        volumetricaAccountId: ' TradeSea:TS-2 ',
        externalAccountId: 'ts-2',
        externalUserId: 'TS-USER-2',
      }),
    },
    {
      label: 'revoke/explicit',
      path: '/api/admin/powerups/revoke',
      handler: revokePowerup,
      body: { accountId: 'account-1', powerupType: 'mae' },
      account: storedAccount({
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:TS-3',
        externalAccountId: 'TS-3',
        externalUserId: 'TS-USER-3',
      }),
    },
    {
      label: 'revoke/sentinel',
      path: '/api/admin/powerups/revoke',
      handler: revokePowerup,
      body: { accountId: 'account-1', powerupType: 'mae' },
      account: storedAccount({
        provider: null,
        volumetricaAccountId: ' TradeSea:TS-4 ',
        externalAccountId: 'ts-4',
        externalUserId: 'TS-USER-4',
      }),
    },
  ])(
    '$label is denied before strict schema or the exact mutation/audit',
    async ({ path, handler, body: requestBody, account }) => {
      mocks.getAccountByIdStrict.mockResolvedValue(account)

      const response = await handler(post(path, requestBody))
      const body = await response.json()

      expect(response.status).toBe(503)
      expect(body).toMatchObject({
        code: 'tradesea_internal_action_disabled',
        provider: 'tradesea',
        reason: 'runtime_control_missing',
      })
      expect(mocks.getTradeseaReleaseDecision)
        .toHaveBeenCalledWith('admin_expansive_write')
      expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
      expect(mocks.mutateExactAdminAccountPowerupStrict).not.toHaveBeenCalled()
      expect(mocks.logWebhook).not.toHaveBeenCalled()
    },
  )

  it.each([
    [
      'unknown explicit provider',
      storedAccount({ provider: 'invented-provider' }),
    ],
    [
      'conflicting explicit provider and sentinel',
      storedAccount({
        provider: 'volumetrica',
        volumetricaAccountId: 'tradesea:TS-CONFLICT',
        externalAccountId: 'TS-CONFLICT',
      }),
    ],
    [
      'external-user-only legacy attribution',
      storedAccount({
        provider: null,
        volumetricaAccountId: 'pending',
        externalAccountId: null,
        externalUserId: 'TS-USER-ONLY',
      }),
    ],
  ])('returns 409 for %s before release or mutation work', async (_label, account) => {
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    const outcome = await mutateAdminAccountPowerupExact(serviceInput())

    expect(outcome).toMatchObject({
      ok: false,
      status: 409,
      body: { code: 'account_provider_attribution_invalid' },
    })
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.mutateExactAdminAccountPowerupStrict).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: 'explicit Volumetrica',
      account: storedAccount(),
      expected: {
        expectedProvider: 'volumetrica',
        expectedVolumetricaAccountId: 'vol-account-1',
        expectedExternalAccountId: null,
        expectedExternalUserId: null,
        resolvedProvider: 'volumetrica',
      },
    },
    {
      label: 'explicit WealthCharts',
      account: storedAccount({
        provider: 'wealthcharts',
        volumetricaAccountId: 'wealthcharts:WC-1',
        externalAccountId: 'WC-1',
        externalUserId: 'WC-USER-1',
      }),
      expected: {
        expectedProvider: 'wealthcharts',
        expectedVolumetricaAccountId: 'wealthcharts:WC-1',
        expectedExternalAccountId: 'WC-1',
        expectedExternalUserId: 'WC-USER-1',
        resolvedProvider: 'wealthcharts',
      },
    },
    {
      label: 'legacy Volumetrica',
      account: storedAccount({
        provider: null,
        volumetricaAccountId: 'legacy-vol-account-1',
      }),
      expected: {
        expectedProvider: null,
        expectedVolumetricaAccountId: 'legacy-vol-account-1',
        expectedExternalAccountId: null,
        expectedExternalUserId: null,
        resolvedProvider: 'volumetrica',
      },
    },
  ])('allows $label with its exact frozen attribution', async ({ account, expected }) => {
    mocks.getAccountByIdStrict.mockResolvedValue(account)

    const outcome = await mutateAdminAccountPowerupExact(serviceInput())

    expect(outcome).toMatchObject({ ok: true })
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.ensureSchemaStrict).toHaveBeenCalledTimes(1)
    expect(mocks.mutateExactAdminAccountPowerupStrict).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'account-1',
        expectedUserId: 'trader-1',
        ...expected,
      }),
    )
    expect(mocks.ensureSchemaStrict.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.mutateExactAdminAccountPowerupStrict.mock.invocationCallOrder[0],
    )
  })

  it('allows a release-permitted TradeSea mutation to reach the exact atomic mutation', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue(storedAccount({
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:TS-ALLOWED',
      externalAccountId: 'TS-ALLOWED',
      externalUserId: 'TS-USER-ALLOWED',
    }))
    mocks.getTradeseaReleaseDecision.mockReturnValue({
      allowed: true,
      capability: 'admin_expansive_write',
      ceiling: 'internal_canary',
      reason: 'allowed_internal_release',
    })

    const outcome = await mutateAdminAccountPowerupExact(serviceInput())

    expect(outcome).toMatchObject({ ok: true })
    expect(mocks.mutateExactAdminAccountPowerupStrict).toHaveBeenCalledWith(
      expect.objectContaining({
        resolvedProvider: 'tradesea',
        expectedProvider: 'tradesea',
        expectedVolumetricaAccountId: 'tradesea:TS-ALLOWED',
        expectedExternalAccountId: 'TS-ALLOWED',
        expectedExternalUserId: 'TS-USER-ALLOWED',
      }),
    )
    expect(
      mocks.getTradeseaReleaseDecision.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.ensureSchemaStrict.mock.invocationCallOrder[0])
    expect(mocks.ensureSchemaStrict.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.mutateExactAdminAccountPowerupStrict.mock.invocationCallOrder[0],
    )
  })
})

describe('strict-read and exact-mutation outcomes', () => {
  it('returns 404 only when the strict read successfully reports no account', async () => {
    mocks.getAccountByIdStrict.mockResolvedValue(null)

    const outcome = await mutateAdminAccountPowerupExact(serviceInput())

    expect(outcome).toMatchObject({
      ok: false,
      status: 404,
      body: { error: 'Account account-1 not found' },
    })
    expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.mutateExactAdminAccountPowerupStrict).not.toHaveBeenCalled()
  })

  it.each(DIRECT_ROUTES)(
    '$label turns a strict-read failure into 500, never a false 404',
    async ({ path, body: requestBody, handler }) => {
      mocks.getAccountByIdStrict.mockRejectedValue(
        new Error('strict account lookup failed'),
      )

      const response = await handler(post(path, requestBody))
      const body = await response.json()

      expect(response.status).toBe(500)
      expect(response.status).not.toBe(404)
      expect(body).toEqual({ error: 'strict account lookup failed' })
      expect(mocks.getTradeseaReleaseDecision).not.toHaveBeenCalled()
      expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
      expect(mocks.mutateExactAdminAccountPowerupStrict).not.toHaveBeenCalled()
    },
  )

  it('returns 409 when the exact locked identity is stale after admission', async () => {
    mocks.mutateExactAdminAccountPowerupStrict.mockResolvedValue(null)

    const outcome = await mutateAdminAccountPowerupExact(serviceInput())

    expect(outcome).toMatchObject({
      ok: false,
      status: 409,
      body: { code: 'account_provider_attribution_changed' },
    })
    expect(mocks.ensureSchemaStrict).toHaveBeenCalledTimes(1)
    expect(mocks.mutateExactAdminAccountPowerupStrict).toHaveBeenCalledTimes(1)
  })
})

describe('route responses use the atomic mutation result', () => {
  it.each([
    {
      label: 'grant',
      path: '/api/admin/powerups/grant',
      handler: grantPowerup,
      body: { accountId: 'account-1', powerupType: 'mae' },
      wasPresent: true,
      responsePresenceKey: 'alreadyOwned',
      powerups: {
        mae: { marker: 'atomic-grant-result' },
        profit_bonus: { marker: 'preserved' },
      },
    },
    {
      label: 'revoke',
      path: '/api/admin/powerups/revoke',
      handler: revokePowerup,
      body: { accountId: 'account-1', powerupType: 'mae' },
      wasPresent: false,
      responsePresenceKey: 'wasPresent',
      powerups: {
        profit_bonus: { marker: 'atomic-revoke-result' },
      },
    },
  ])(
    '$label maps returned wasPresent/powerups without a second read',
    async ({
      path,
      handler,
      body: requestBody,
      wasPresent,
      responsePresenceKey,
      powerups,
    }) => {
      mocks.mutateExactAdminAccountPowerupStrict.mockResolvedValue(exactResult({
        wasPresent,
        powerups,
      }))

      const response = await handler(post(path, requestBody))
      const body = await response.json()

      expect(response.status).toBe(200)
      expect(body).toMatchObject({
        success: true,
        accountId: 'account-1',
        powerupType: 'mae',
        [responsePresenceKey]: wasPresent,
        powerups,
      })
      expect(mocks.getAccountByIdStrict).toHaveBeenCalledTimes(1)
      expect(mocks.mutateExactAdminAccountPowerupStrict)
        .toHaveBeenCalledTimes(1)
      expect(mocks.logWebhook).not.toHaveBeenCalled()
    },
  )

  it('revokes a retired slug and passes nullable catalog metadata to the atomic mutation', async () => {
    const remainingPowerups = {
      mae: { marker: 'still-owned' },
    }
    mocks.mutateExactAdminAccountPowerupStrict.mockResolvedValue(exactResult({
      beforePowerups: {
        retired_conduct_waiver: { marker: 'legacy' },
        ...remainingPowerups,
      },
      powerups: remainingPowerups,
      wasPresent: true,
    }))

    const response = await revokePowerup(post(
      '/api/admin/powerups/revoke',
      {
        accountId: 'account-1',
        powerupType: 'retired_conduct_waiver',
        reason: 'retired cleanup',
      },
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      powerupType: 'retired_conduct_waiver',
      wasPresent: true,
      powerups: remainingPowerups,
    })
    expect(mocks.getPowerup).toHaveBeenCalledWith('retired_conduct_waiver')
    expect(mocks.mutateExactAdminAccountPowerupStrict).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'revoke',
        powerupType: 'retired_conduct_waiver',
        powerupLabel: null,
        ruleKey: null,
      }),
    )
  })
})
