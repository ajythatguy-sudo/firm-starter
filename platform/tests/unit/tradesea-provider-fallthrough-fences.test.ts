import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyBearerSecret: vi.fn(),
  verifyCronAuth: vi.fn(),
  query: vi.fn(),
  ensureSchema: vi.fn(),
  getActiveAccountsForProximity: vi.fn(),
  upsertPayoutProximity: vi.fn(),
  computeProximity: vi.fn(),
  updateAccount: vi.fn(),
  getUserById: vi.fn(),
  claimProfitBonusCredit: vi.fn(),
  markProfitBonusCredit: vi.fn(),
  getRetryableProfitBonusCredits: vi.fn(),
  getActiveSessionBoosts: vi.fn(),
  markSessionBoostActive: vi.fn(),
  markSessionBoostConsumed: vi.fn(),
  getWealthchartsClosedFillsInWindow: vi.fn(),
  getAccount: vi.fn(),
  enableAccount: vi.fn(),
  reactivateUserSubscription: vi.fn(),
  getAccountConfig: vi.fn(),
  numericToSizeKey: vi.fn(),
  getHistoricalTrades: vi.fn(),
  getSymbolMap: vi.fn(),
  normalizeTradeRow: vi.fn(),
  updateAccountBalanceOnce: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.query },
}))
vi.mock('@/lib/cron-auth', () => ({
  verifyBearerSecret: mocks.verifyBearerSecret,
  verifyCronAuth: mocks.verifyCronAuth,
}))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getActiveAccountsForProximity: mocks.getActiveAccountsForProximity,
  upsertPayoutProximity: mocks.upsertPayoutProximity,
  updateAccount: mocks.updateAccount,
  getUserById: mocks.getUserById,
  claimProfitBonusCredit: mocks.claimProfitBonusCredit,
  markProfitBonusCredit: mocks.markProfitBonusCredit,
  getRetryableProfitBonusCredits: mocks.getRetryableProfitBonusCredits,
  getActiveSessionBoosts: mocks.getActiveSessionBoosts,
  markSessionBoostActive: mocks.markSessionBoostActive,
  markSessionBoostConsumed: mocks.markSessionBoostConsumed,
  getWealthchartsClosedFillsInWindow:
    mocks.getWealthchartsClosedFillsInWindow,
}))
vi.mock('@/lib/payout-proximity', () => ({
  computeProximity: mocks.computeProximity,
}))
vi.mock('@/lib/volumetrica', () => ({
  getAccount: mocks.getAccount,
  enableAccount: mocks.enableAccount,
  reactivateUserSubscription: mocks.reactivateUserSubscription,
  getAccountConfig: mocks.getAccountConfig,
  numericToSizeKey: mocks.numericToSizeKey,
  getHistoricalTrades: mocks.getHistoricalTrades,
  getSymbolMap: mocks.getSymbolMap,
  normalizeTradeRow: mocks.normalizeTradeRow,
  updateAccountBalanceOnce: mocks.updateAccountBalanceOnce,
}))
vi.mock('@/lib/email', () => ({
  sendFundedAccountActivatedEmail: mocks.sendFundedAccountActivatedEmail,
}))
vi.mock('@/lib/accountRules', () => ({
  VOL_STATUS: {
    CHALLENGE_FAILED: 4,
    DISABLED: 2,
    EXPIRED: 5,
  },
  classifyGeneration: vi.fn(() => 'current'),
  LEGACY_MIGRATION_BONUS_ORDER_REF: 'legacy-migration',
}))

import { GET as COMPUTE_PROXIMITY } from '@/app/api/cron/compute-payout-proximity/route'
import { GET as REPAIR_INITIALIZED } from '@/app/api/cron/repair-stuck-initialized/route'
import { GET as CREDIT_PROFIT_BONUS } from '@/app/api/cron/profit-bonus-credit/route'
import { GET as CLOSE_INACTIVE } from '@/app/api/cron/close-inactive-accounts/route'

const cronRequest = (path: string) =>
  new NextRequest(`https://pilot.test${path}`, {
    headers: { authorization: 'Bearer test' },
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyBearerSecret.mockReturnValue(true)
  mocks.verifyCronAuth.mockReturnValue(true)
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.upsertPayoutProximity.mockResolvedValue(0)
  mocks.updateAccount.mockResolvedValue(undefined)
  mocks.getRetryableProfitBonusCredits.mockResolvedValue([])
  mocks.markSessionBoostActive.mockResolvedValue(undefined)
  mocks.markSessionBoostConsumed.mockResolvedValue(undefined)
  mocks.getWealthchartsClosedFillsInWindow.mockResolvedValue([])
  mocks.getSymbolMap.mockResolvedValue(new Map())
})

describe('TradeSea scheduled-job provider fallthrough fences', () => {
  it('executes both inactivity selectors with exact Volumetrica attribution fences', async () => {
    const previousLive = process.env.CLOSE_INACTIVE_LIVE
    delete process.env.CLOSE_INACTIVE_LIVE
    const selectors: string[] = []
    mocks.query.mockImplementation(async (statement: unknown) => {
      const sql = String(statement)
      if (sql.includes('ALTER TABLE accounts')) return { rows: [] }
      if (
        sql.includes("a.status = 'disabled'")
        || sql.includes("a.status = 'active'")
      ) {
        selectors.push(sql)
        return { rows: [] }
      }
      throw new Error(`unexpected query: ${sql}`)
    })

    try {
      const response = await CLOSE_INACTIVE(
        cronRequest('/api/cron/close-inactive-accounts'),
      )

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        mode: 'DRY_RUN',
        scanned: 0,
        selfHealed: [],
        wouldClose: 0,
      })
      expect(selectors).toHaveLength(2)
      for (const selector of selectors) {
        expect(selector).toContain(
          "LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'",
        )
        expect(selector).toContain('a.external_account_id IS NULL')
        expect(selector).toContain(
          "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
        )
        expect(selector).toContain(
          "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
        )
      }
      expect(mocks.getHistoricalTrades).not.toHaveBeenCalled()
      expect(mocks.enableAccount).not.toHaveBeenCalled()
    } finally {
      if (previousLive === undefined) {
        delete process.env.CLOSE_INACTIVE_LIVE
      } else {
        process.env.CLOSE_INACTIVE_LIVE = previousLive
      }
    }
  })

  it('never sends a TradeSea proximity row to the Volumetrica live-status API', async () => {
    const account = {
      id: 'account-ts-1',
      userId: 'user-1',
      volumetricaAccountId: 'tradesea:red00000001',
      externalAccountId: 'red00000001',
      provider: 'tradesea',
      accountType: 'funded',
      accountSize: 50_000,
      status: 'active',
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
    }
    mocks.getActiveAccountsForProximity.mockResolvedValue([
      { account, email: 'trader@example.com', name: 'Trader' },
    ])
    mocks.computeProximity.mockResolvedValue({
      accountId: account.id,
      userId: account.userId,
      accountType: 'funded',
      accountSize: account.accountSize,
      volAccountId: account.volumetricaAccountId,
      goal: 'funded_payout',
      tradingDays: 8,
      winningDays: 6,
      cycleProfitCents: 100_000,
      profitTargetCents: 0,
      daysToGo: 0,
      amountToGoCents: null,
      pace: 6,
      estEligibleDate: '2026-07-31',
      eligibleNow: true,
      flags: [],
      countSource: 'tradesea_fills',
    })

    const response = await COMPUTE_PROXIMITY(
      cronRequest('/api/cron/compute-payout-proximity'),
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      scanned: 1,
      computed: 1,
      volChecked: 0,
    })
    expect(mocks.getAccount).not.toHaveBeenCalled()
    expect(mocks.upsertPayoutProximity).toHaveBeenCalledOnce()
  })

  it('defensively rejects a TradeSea row even if the repair SQL returned it', async () => {
    mocks.query.mockImplementation(async (statement: unknown) => {
      const sql = String(statement)
      expect(sql).toContain(
        "COALESCE(LOWER(BTRIM(a.provider)), 'volumetrica') = 'volumetrica'",
      )
      expect(sql).toContain(
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'",
      )
      expect(sql).toContain(
        "LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'",
      )
      return {
        rows: [{
          id: 'account-ts-1',
          user_id: 'user-1',
          provider: 'tradesea',
          volumetrica_account_id: 'tradesea:red00000001',
          external_account_id: 'red00000001',
        }],
      }
    })

    const response = await REPAIR_INITIALIZED(
      cronRequest('/api/cron/repair-stuck-initialized'),
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      processed: 1,
      enabled: 0,
      failed: 1,
    })
    expect(mocks.enableAccount).not.toHaveBeenCalled()
    expect(mocks.reactivateUserSubscription).not.toHaveBeenCalled()
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      'account-ts-1',
      { status: 'initialized' },
    )
  })

  it('does not fetch or credit TradeSea boost rows through either supported provider', async () => {
    const previous = process.env.POWERUPS_PROFIT_BONUS_ENABLED
    process.env.POWERUPS_PROFIT_BONUS_ENABLED = 'true'
    mocks.getActiveSessionBoosts.mockResolvedValue([{
      id: 'boost-ts-1',
      accountId: 'account-ts-1',
      userId: 'user-1',
      volAccountId: 'tradesea:red00000001',
      externalAccountId: 'red00000001',
      provider: 'tradesea',
      sessionVariant: 'full_session',
      windowStart: '2026-07-31T00:00:00.000Z',
      windowEnd: '2026-07-31T23:00:00.000Z',
      status: 'scheduled',
      orderRef: 'order-ts-1',
      inventoryItemId: null,
      activatedAt: '2026-07-30T00:00:00.000Z',
      lastScanAt: null,
    }])

    try {
      const response = await CREDIT_PROFIT_BONUS(
        cronRequest('/api/cron/profit-bonus-credit'),
      )

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        enabled: true,
        boostsProcessed: 1,
        consumed: 0,
        tradesCredited: 0,
        wcAccrued: 0,
        errors: ['boost-ts-1: unsupported provider tradesea'],
      })
      expect(mocks.getSymbolMap).not.toHaveBeenCalled()
      expect(mocks.getHistoricalTrades).not.toHaveBeenCalled()
      expect(mocks.getWealthchartsClosedFillsInWindow).not.toHaveBeenCalled()
      expect(mocks.updateAccountBalanceOnce).not.toHaveBeenCalled()
      expect(mocks.claimProfitBonusCredit).not.toHaveBeenCalled()
      expect(mocks.markSessionBoostActive).not.toHaveBeenCalled()
      expect(mocks.markSessionBoostConsumed).not.toHaveBeenCalled()
    } finally {
      if (previous === undefined) {
        delete process.env.POWERUPS_PROFIT_BONUS_ENABLED
      } else {
        process.env.POWERUPS_PROFIT_BONUS_ENABLED = previous
      }
    }
  })

  it('does not credit a boost with conflicting provider identity signals', async () => {
    const previous = process.env.POWERUPS_PROFIT_BONUS_ENABLED
    process.env.POWERUPS_PROFIT_BONUS_ENABLED = 'true'
    mocks.getActiveSessionBoosts.mockResolvedValue([{
      id: 'boost-conflict-1',
      accountId: 'account-conflict-1',
      userId: 'user-1',
      volAccountId: 'tradesea:red00000001',
      externalAccountId: 'red00000001',
      provider: 'volumetrica',
      sessionVariant: 'full_session',
      windowStart: '2026-07-31T00:00:00.000Z',
      windowEnd: '2026-07-31T23:00:00.000Z',
      status: 'scheduled',
      orderRef: 'order-conflict-1',
      inventoryItemId: null,
      activatedAt: '2026-07-30T00:00:00.000Z',
      lastScanAt: null,
    }])

    try {
      const response = await CREDIT_PROFIT_BONUS(
        cronRequest('/api/cron/profit-bonus-credit'),
      )

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        enabled: true,
        boostsProcessed: 1,
        consumed: 0,
        tradesCredited: 0,
        wcAccrued: 0,
        errors: [
          'boost-conflict-1: invalid provider attribution conflicting_provider_signals',
        ],
      })
      expect(mocks.getSymbolMap).not.toHaveBeenCalled()
      expect(mocks.getHistoricalTrades).not.toHaveBeenCalled()
      expect(mocks.getWealthchartsClosedFillsInWindow).not.toHaveBeenCalled()
      expect(mocks.updateAccountBalanceOnce).not.toHaveBeenCalled()
      expect(mocks.claimProfitBonusCredit).not.toHaveBeenCalled()
      expect(mocks.markSessionBoostActive).not.toHaveBeenCalled()
      expect(mocks.markSessionBoostConsumed).not.toHaveBeenCalled()
    } finally {
      if (previous === undefined) {
        delete process.env.POWERUPS_PROFIT_BONUS_ENABLED
      } else {
        process.env.POWERUPS_PROFIT_BONUS_ENABLED = previous
      }
    }
  })
})
