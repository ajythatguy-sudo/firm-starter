import { describe, it, expect, beforeEach, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getUserByEmail: vi.fn(),
  getAccountsByUserId: vi.fn(),
  getLastRequestedPayoutDate: vi.fn(),
  getLastPaidPayoutDate: vi.fn(),
  ensureSchema: vi.fn(),
  computeCycleDayCount: vi.fn(),
  maybeGetTradeseaEligibility: vi.fn(),
  maybeGetWealthchartsEligibility: vi.fn(),
  logSupportAudit: vi.fn(),
  sqlQuery: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserById: mocks.getUserById,
  getUserByEmail: mocks.getUserByEmail,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getLastRequestedPayoutDate: mocks.getLastRequestedPayoutDate,
  getLastPaidPayoutDate: mocks.getLastPaidPayoutDate,
}))
vi.mock('@/lib/payout-day-count', () => ({ computeCycleDayCount: mocks.computeCycleDayCount }))
vi.mock('@/lib/account-providers', () => ({
  maybeGetTradeseaEligibility: mocks.maybeGetTradeseaEligibility,
  maybeGetWealthchartsEligibility: mocks.maybeGetWealthchartsEligibility,
}))
vi.mock('@/lib/support-audit', () => ({ logSupportAudit: mocks.logSupportAudit }))

import { GET } from '@/app/api/support/account-diagnostics/route'

const SUPPORT = { id: 'u_support', email: 'support@example.com', name: 'S', isAdmin: false, staffRole: 'support' }
const TRADER = { id: 'u_trader', email: 'trader@example.com', name: 'T', surname: 'R' }

const VOL_ACCOUNT = {
  id: 'acc_vol', provider: 'volumetrica', volumetricaAccountId: 'vol-1',
  accountType: 'funded', accountSize: 50000, status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z', tradingDaysOverride: null, winningDaysOverride: null,
}
const WC_ACCOUNT = {
  id: 'acc_wc', provider: 'wealthcharts', volumetricaAccountId: 'wealthcharts:ext-9',
  externalAccountId: 'ext-9', accountType: 'funded', accountSize: 50000, status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z', tradingDaysOverride: null, winningDaysOverride: null,
}
const TS_ACCOUNT = {
  id: 'acc_ts', provider: 'tradesea', volumetricaAccountId: 'tradesea:red001',
  externalAccountId: 'red001', accountType: 'funded', accountSize: 50000, status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z', tradingDaysOverride: null, winningDaysOverride: null,
}

function req(url = 'https://pilot.test/api/support/account-diagnostics?email=trader@example.com'): any {
  return {
    cookies: { get: () => ({ value: 'valid-token' }) },
    headers: new Headers(),
    url,
  }
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.verifyToken.mockReturnValue({ userId: 'u_support', email: 'support@example.com' })
  mocks.getUserById.mockResolvedValue(SUPPORT)
  mocks.getUserByEmail.mockResolvedValue(TRADER)
  mocks.getLastRequestedPayoutDate.mockResolvedValue(null)
  mocks.getLastPaidPayoutDate.mockResolvedValue(null)
  mocks.maybeGetTradeseaEligibility.mockResolvedValue(null)
  mocks.maybeGetWealthchartsEligibility.mockResolvedValue(null)
  mocks.computeCycleDayCount.mockResolvedValue({ tradingDays: 0, winningDays: 0, source: 'empty', tradeCount: 0, trades: [] })
  mocks.logSupportAudit.mockResolvedValue(undefined)
})

describe('account diagnostics — provider dispatch', () => {
  it('routes a WealthCharts account to the WC provider, not the Vol trade tables', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([WC_ACCOUNT])
    mocks.maybeGetWealthchartsEligibility.mockResolvedValue({ tradingDays: 9, winningDays: 4 })

    const body = await (await GET(req())).json()

    expect(mocks.maybeGetWealthchartsEligibility).toHaveBeenCalled()
    expect(mocks.computeCycleDayCount).not.toHaveBeenCalled()
    expect(body.accounts[0].authoritative).toMatchObject({ tradingDays: 9, winningDays: 4, source: 'wealthcharts' })

    expect(body.accounts[0].breakdownAvailable).toBe(false)
    expect(body.accounts[0].calendar).toBeNull()
    expect(body.accounts[0].straddleCount).toBeNull()
  })

  it('routes a Tradesea account to the Tradesea provider and never consults WC', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([TS_ACCOUNT])
    mocks.maybeGetTradeseaEligibility.mockResolvedValue({ tradingDays: 7, winningDays: 3 })

    const body = await (await GET(req())).json()

    expect(mocks.maybeGetWealthchartsEligibility).not.toHaveBeenCalled()
    expect(mocks.computeCycleDayCount).not.toHaveBeenCalled()
    expect(body.accounts[0].authoritative).toMatchObject({ tradingDays: 7, winningDays: 3, source: 'tradesea' })
  })

  it('still uses the unified Vol engine for a Volumetrica account', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([VOL_ACCOUNT])
    mocks.computeCycleDayCount.mockResolvedValue({
      tradingDays: 11, winningDays: 6, source: 'local_vol_id', tradeCount: 30, trades: [],
    })

    const body = await (await GET(req())).json()

    expect(mocks.computeCycleDayCount).toHaveBeenCalledTimes(1)
    expect(body.accounts[0].authoritative).toMatchObject({ tradingDays: 11, winningDays: 6, source: 'local_vol_id' })
  })
})

describe('account diagnostics — cycle anchor', () => {
  it('anchors on the last payout REQUEST when one exists', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([VOL_ACCOUNT])
    mocks.getLastRequestedPayoutDate.mockResolvedValue('2026-06-15T00:00:00.000Z')
    mocks.getLastPaidPayoutDate.mockResolvedValue('2026-05-01T00:00:00.000Z')

    const body = await (await GET(req())).json()

    const opts = mocks.computeCycleDayCount.mock.calls[0][0]
    expect(opts.cycleStartIso).toBe('2026-06-15T00:00:00.000Z')
    expect(opts.cycleStartDt).toBe('2026-06-15')
    expect(body.accounts[0].cycleAnchor).toBe('last_payout_request')
  })

  it('falls back to the last PAID payout, then to account creation', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([VOL_ACCOUNT])
    mocks.getLastPaidPayoutDate.mockResolvedValue('2026-05-01T00:00:00.000Z')
    let body = await (await GET(req())).json()
    expect(mocks.computeCycleDayCount.mock.calls[0][0].cycleStartIso).toBe('2026-05-01T00:00:00.000Z')
    expect(body.accounts[0].cycleAnchor).toBe('last_paid_payout')

    mocks.computeCycleDayCount.mockClear()
    mocks.getLastPaidPayoutDate.mockResolvedValue(null)
    body = await (await GET(req())).json()
    expect(mocks.computeCycleDayCount.mock.calls[0][0].cycleStartIso).toBe(VOL_ACCOUNT.createdAt)
    expect(body.accounts[0].cycleAnchor).toBe('account_created')
  })

  it('never passes an undefined anchor, which would silently mean "lifetime"', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([VOL_ACCOUNT])
    await GET(req())
    const opts = mocks.computeCycleDayCount.mock.calls[0][0]
    expect(opts.cycleStartIso).toBeDefined()
    expect(opts.cycleStartDt).toBeDefined()
  })
})

describe('account diagnostics — overrides and truncation', () => {
  it('applies admin day overrides as a FLOOR, matching the payout gate', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([
      { ...VOL_ACCOUNT, tradingDaysOverride: 15, winningDaysOverride: 2 },
    ])
    mocks.computeCycleDayCount.mockResolvedValue({
      tradingDays: 11, winningDays: 6, source: 'local_vol_id', tradeCount: 30, trades: [],
    })

    const body = await (await GET(req())).json()

    expect(body.accounts[0].authoritative.tradingDays).toBe(15)
    expect(body.accounts[0].authoritative.winningDays).toBe(6)
    expect(body.accounts[0].overrides).toEqual({ tradingDaysOverride: 15, winningDaysOverride: 2 })
  })

  it('signals truncation instead of silently dropping accounts past the cap', async () => {
    mocks.getAccountsByUserId.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({ ...VOL_ACCOUNT, id: `acc_${i}` })),
    )
    const body = await (await GET(req())).json()
    expect(body.accountsExamined).toBe(10)
    expect(body.accountsMatched).toBe(12)
    expect(body.truncated).toBe(true)
  })
})

describe('account diagnostics — access control', () => {
  it('refuses a trader', async () => {
    mocks.getUserById.mockResolvedValue({ id: 'u_trader', email: 't@x.com', isAdmin: false, staffRole: null })
    const res = await GET(req())
    expect(res.status).toBe(403)
    expect(mocks.getAccountsByUserId).not.toHaveBeenCalled()
  })

  it('audit logs the lookup against the acting support member', async () => {
    mocks.getAccountsByUserId.mockResolvedValue([VOL_ACCOUNT])
    await GET(req())
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(expect.objectContaining({
      actorUserId: 'u_support',
      actorRole: 'support',
      action: 'support.account_diagnostics',
      targetEmail: 'trader@example.com',
      result: 'success',
    }))
  })
})
