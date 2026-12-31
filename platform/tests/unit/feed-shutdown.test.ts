import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FEEDS_DISABLED, FEED_SHUTDOWN_MESSAGE, isFeedActivationBlocked } from '@/lib/feed-shutdown'

const mocks = vi.hoisted(() => {
  process.env.WEALTHCHARTS_API_KEY = 'test-key'
  process.env.WEALTHCHARTS_API_BASE = 'https://wealthcharts.test'
  return { withLease: vi.fn(), fetch: vi.fn() }
})
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: mocks.withLease,
  withWealthchartsUserSeatMutationLease: mocks.withLease,
}))
import * as vol from '@/lib/volumetrica'
import * as wc from '@/lib/wealthcharts'
import { ensureExactVolumetricaSubscriptionActive } from '@/lib/vol-subscription-lifecycle'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.withLease.mockImplementation(async (_id: string, work: () => Promise<unknown>) => work())
  mocks.fetch.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { message: 'ok' } }), { status: 200 }))
  vi.stubGlobal('fetch', mocks.fetch)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('company feed shutdown classifier', () => {
  it('is on independently of the earlier sales shutdown', () => expect(FEEDS_DISABLED).toBe(true))

  it.each([
    '/user', '/User/Invite', '/tradingAccount', '/TradingAccount/Enable',
    '/TradingAccount/EnableBulk', '/TradingAccount/Reset', '/TradingAccount/ChangeSchedule',
    '/Subscription', '/subscription/active', '/subscription/confirm',
  ])('blocks Volumetrica activation POST %s', path => {
    expect(isFeedActivationBlocked('volumetrica', 'POST', path)).toBe(true)
  })
  it.each([0, 1, 2, undefined])('blocks nonterminal Volumetrica status %s', status => {
    expect(isFeedActivationBlocked('volumetrica', 'POST', '/TradingAccount/ChangeStatus', { status })).toBe(true)
  })
  it('blocks subscription onboarding and adding data products', () => {
    expect(isFeedActivationBlocked('volumetrica', 'PUT', '/Subscription?subscriptionId=s1', { dataFeedProducts: [0] })).toBe(true)
  })
  it.each([0, undefined])('blocks trading or unknown Volumetrica permission %s', tradingPermission => {
    expect(isFeedActivationBlocked('volumetrica', 'POST', '/TradingAccount/ChangePermission', { tradingPermission })).toBe(true)
  })
  it.each([
    ['POST', '/v2/vendors/users', {}],
    ['POST', '/v2/vendors/accounts', {}],
    ['PUT', '/v2/vendors/users', { userStatus: 'enabled' }],
    ['PUT', '/v2/vendors/accounts', { accountStatus: 'enabled' }],
    ['PUT', '/v2/vendors/users/permissions', { items: [{ productExchangeStatus: 'enabled' }] }],
    ['PUT', '/v2/vendors/users/permissions', { items: [{ productExchangeDepth: 'enabled' }] }],
    ['PATCH', '/v2/vendors/accounts/a1/liquidate-only', { liquidateOnlyStatus: 'disabled' }],
  ])('blocks WealthCharts activation %s %s', (method, path, body) => {
    expect(isFeedActivationBlocked('wealthcharts', String(method), String(path), body)).toBe(true)
  })
  it('normalizes method, route casing, query strings and trailing slashes', () => {
    expect(isFeedActivationBlocked('volumetrica', 'post', '/SUBSCRIPTION/ACTIVE/?x=1')).toBe(true)
    expect(isFeedActivationBlocked('wealthcharts', 'put', '/V2/VENDORS/USERS/', { userStatus: ' ENABLED ' })).toBe(true)
  })

  it.each([
    ['volumetrica', 'GET', '/subscription/active', undefined],
    ['volumetrica', 'HEAD', '/TradingAccount/List', undefined],
    ['volumetrica', 'POST', '/TradingAccount/Disable', {}],
    ['volumetrica', 'POST', '/TradingAccount/DisableBulk', {}],
    ['volumetrica', 'POST', '/subscription/deactive', {}],
    ['volumetrica', 'POST', '/Subscription/BulkDeactive', {}],
    ['volumetrica', 'POST', '/TradingAccount/ChangeStatus', { status: 4 }],
    ['volumetrica', 'POST', '/TradingAccount/ChangeStatus', { status: 8 }],
    ['volumetrica', 'POST', '/TradingAccount/ChangePermission', { tradingPermission: 1 }],
    ['volumetrica', 'POST', '/TradingAccount/ChangePermission', { tradingPermission: 2 }],
    ['volumetrica', 'POST', '/TradingAccount/ChangePermission', { tradingPermission: 3 }],
    ['volumetrica', 'POST', '/TradingAccount/UpdateBalance', { action: 3, value: 100 }],
    ['volumetrica', 'POST', '/Trading/CancelOrder', {}],
    ['volumetrica', 'POST', '/Trading/FlatPosition', {}],
    ['wealthcharts', 'GET', '/v2/vendors/accounts/a1', undefined],
    ['wealthcharts', 'PUT', '/v2/vendors/users', { userStatus: 'disabled' }],
    ['wealthcharts', 'PUT', '/v2/vendors/accounts', { accountStatus: 'disabled' }],
    ['wealthcharts', 'PUT', '/v2/vendors/accounts', { autoLiquidateValue: 47000 }],
    ['wealthcharts', 'PUT', '/v2/vendors/users/permissions', { items: [{ productExchangeStatus: 'disabled', productExchangeDepth: 'disabled' }] }],
    ['wealthcharts', 'PATCH', '/v2/vendors/accounts/a1/liquidate', {}],
    ['wealthcharts', 'PATCH', '/v2/vendors/accounts/a1/liquidate-only', { liquidateOnlyStatus: 'enabled' }],
    ['wealthcharts', 'POST', '/v2/vendors/equity-run', { command: 'debit', value: 100 }],
  ] as const)('preserves %s %s %s', (provider, method, path, body) => {
    expect(isFeedActivationBlocked(provider, method, path, body)).toBe(false)
  })
})

describe('feed shutdown at the actual provider transport boundary', () => {
  it('blocks direct Volumetrica activation, confirmation, creation and reset before fetch', async () => {
    const results = await Promise.all([
      vol.activateSubscription('s1'), vol.confirmSubscription('s1', 'c1'),
      vol.createSubscription({ userId: 'u1' }),
      vol.createTradingAccount({ userId: 'u1', accountRuleId: 'r1' }),
      vol.enableAccount('a1'), vol.enableAccountsBulk('r1'),
      vol.resetTradingAccount('a1'), vol.changeAccountStatus('a1', 1),
      vol.changeAccountPermission('a1', 0), vol.changeAccountSchedule('a1', undefined, '2030-01-01'),
    ])
    for (const result of results) expect(result).toMatchObject({ success: false, statusCode: 409, message: FEED_SHUTDOWN_MESSAGE })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it('blocks the legacy subscription reactivator after its read', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { subscriptionId: 's1', userId: 'u1', status: 0 } }), { status: 200 }))
    await expect(vol.reactivateUserSubscription('u1')).resolves.toBe(false)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.fetch.mock.calls[0][1].method).toBe('GET')
  })
  it('does not mistake the shutdown conflict for an existing-user success', async () => {
    await expect(vol.getOrCreateUser({ email: 'trader@example.test', name: 'Test', surname: 'Trader' }))
      .resolves.toMatchObject({ success: false, statusCode: 409, message: FEED_SHUTDOWN_MESSAGE })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it('blocks the strict subscription lifecycle helper after its read', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { subscriptionId: 's1', userId: 'u1', status: 0 } }), { status: 200 }))
    await expect(ensureExactVolumetricaSubscriptionActive('u1')).rejects.toThrow(FEED_SHUTDOWN_MESSAGE)
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.fetch.mock.calls[0][1].method).toBe('GET')
  })
  it('blocks leased and lock-held WealthCharts seat/account enable paths', async () => {
    const results = await Promise.all([
      wc.setWcUserStatus('u1', 'enabled'), wc.setWcUserStatusWithLeaseHeld('u1', 'enabled'),
      wc.modifyWcAccount('a1', { accountStatus: 'enabled' }),
      wc.modifyWcAccountWithLeaseHeld('a1', { accountStatus: 'enabled' }),
      wc.setWcUserPermissions('u1'),
    ])
    for (const result of results) expect(result).toMatchObject({ success: false, status: 409, message: FEED_SHUTDOWN_MESSAGE })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
  it('still sends provider disables and settlement debits', async () => {
    const results = await Promise.all([
      vol.disableAccountOnce('a1', 'Company shutdown'), vol.deactivateSubscription('s1'),
      vol.updateAccountBalanceOnce('a1', 100, 3),
      wc.setWcUserStatusWithLeaseHeld('u1', 'disabled'),
      wc.modifyWcAccountWithLeaseHeld('a1', { accountStatus: 'disabled' }),
      wc.wcEquityRunWithLeaseHeld('a1', 'debit', 100),
    ])
    for (const result of results) expect(result.success).toBe(true)
    expect(mocks.fetch).toHaveBeenCalledTimes(6)
  })
})
