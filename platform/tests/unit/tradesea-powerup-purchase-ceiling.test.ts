import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  getAccountsByUserId: vi.fn(),
  claimAccountPowerup: vi.fn(),
  releaseAccountPowerup: vi.fn(),
  createPayment: vi.fn(),
  logPowerupEvent: vi.fn(),
  addPowerupInventoryItem: vi.fn(),
  rateLimit: vi.fn(),
  chargeCooldownActive: vi.fn(),
  recordChargeDecline: vi.fn(),
  claimChargeDup: vi.fn(),
  releaseChargeDup: vi.fn(),
  chargeBudgetGuard: vi.fn(),
  recordChargeDeclineGlobal: vi.fn(),
  chargeWithNonce: vi.fn(),
  refundTransaction: vi.fn(),
  getAccount: vi.fn(),
  updateAccountBalanceOnce: vi.fn(),
  checkPowerupOpenPositions: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  getAccountsByUserId: mocks.getAccountsByUserId,
  claimAccountPowerup: mocks.claimAccountPowerup,
  releaseAccountPowerup: mocks.releaseAccountPowerup,
  createPayment: mocks.createPayment,
  logPowerupEvent: mocks.logPowerupEvent,
  addPowerupInventoryItem: mocks.addPowerupInventoryItem,
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  chargeCooldownActive: mocks.chargeCooldownActive,
  recordChargeDecline: mocks.recordChargeDecline,
  claimChargeDup: mocks.claimChargeDup,
  releaseChargeDup: mocks.releaseChargeDup,
}))

vi.mock('@/lib/charge-budget', () => ({
  chargeBudgetGuard: mocks.chargeBudgetGuard,
  recordChargeDeclineGlobal: mocks.recordChargeDeclineGlobal,
}))

vi.mock('@/lib/authnet', () => ({
  chargeWithNonce: mocks.chargeWithNonce,
  refundTransaction: mocks.refundTransaction,
}))

vi.mock('@/lib/volumetrica', () => ({
  getAccount: mocks.getAccount,
  updateAccountBalanceOnce: mocks.updateAccountBalanceOnce,
}))

vi.mock('@/lib/powerup-open-positions', () => ({
  checkPowerupOpenPositions: mocks.checkPowerupOpenPositions,
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED: {
    error: 'TradeSea is Coming Soon. Customer purchasing is not available yet.',
    code: 'tradesea_customer_purchase_disabled',
  },
}))

import { POST } from '@/app/api/powerups/purchase/route'

const USER_ID = 'tradesea-powerup-user'
const ACCOUNT_ID = 'tradesea-powerup-account'

function request(powerupType: 'session_boost_ny' | 'mae'): NextRequest {
  return new NextRequest('https://pilot.test/api/powerups/purchase', {
    method: 'POST',
    headers: {
      cookie: 'token=valid-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      accountId: ACCOUNT_ID,
      powerupType,
      dataDescriptor: 'COMMON.ACCEPT.INAPP.PAYMENT',
      dataValue: 'opaque-accept-js-token',
    }),
  })
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()

  vi.stubEnv('POWERUPS_PROFIT_BONUS_ENABLED', 'true')
  vi.stubEnv('POWERUPS_CONDUCT_WAIVERS_ENABLED', 'true')

  mocks.verifyToken.mockReturnValue({ userId: USER_ID })
  mocks.rateLimit.mockResolvedValue(null)
  mocks.getUserById.mockResolvedValue({
    id: USER_ID,
    email: 'tradesea-powerup@example.com',
    caseFrozenAt: null,
  })
  mocks.getTradeseaReleaseDecision.mockReturnValue({
    allowed: false,
    capability: 'powerup_purchase',
    ceiling: 'coming_soon',
    reason: 'checked_in_posture',
  })
})

describe('TradeSea power-up purchase ceiling', () => {
  it.each([
    ['session boost', 'session_boost_ny'],
    ['conduct waiver', 'mae'],
  ] as const)(
    'blocks a %s charge tied to an explicitly attributed TradeSea account',
    async (_label, powerupType) => {
      mocks.getAccountById.mockResolvedValue({
        id: ACCOUNT_ID,
        userId: USER_ID,
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:RED-POWERUP-1',
        externalAccountId: 'RED-POWERUP-1',
        accountType: 'funded',
        status: 'active',
      })

      const response = await POST(request(powerupType))

      expect(response.status).toBe(503)
      await expect(response.json()).resolves.toMatchObject({
        code: 'tradesea_customer_purchase_disabled',
      })
      expect(mocks.getTradeseaReleaseDecision)
        .toHaveBeenCalledWith('powerup_purchase')
      expect(mocks.chargeCooldownActive).not.toHaveBeenCalled()
      expect(mocks.chargeBudgetGuard).not.toHaveBeenCalled()
      expect(mocks.claimChargeDup).not.toHaveBeenCalled()
      expect(mocks.chargeWithNonce).not.toHaveBeenCalled()
      expect(mocks.addPowerupInventoryItem).not.toHaveBeenCalled()
      expect(mocks.createPayment).not.toHaveBeenCalled()
      expect(mocks.logPowerupEvent).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['session boost', 'session_boost_ny'],
    ['conduct waiver', 'mae'],
  ] as const)(
    'blocks a %s charge tied to a legacy TradeSea provider sentinel',
    async (_label, powerupType) => {
      mocks.getAccountById.mockResolvedValue({
        id: ACCOUNT_ID,
        userId: USER_ID,
        provider: null,
        volumetricaAccountId: ' TradeSea:RED-POWERUP-2 ',
        externalAccountId: 'red-powerup-2',
        accountType: 'funded',
        status: 'active',
      })

      const response = await POST(request(powerupType))

      expect(response.status).toBe(503)
      await expect(response.json()).resolves.toMatchObject({
        code: 'tradesea_customer_purchase_disabled',
      })
      expect(mocks.getTradeseaReleaseDecision)
        .toHaveBeenCalledWith('powerup_purchase')
      expect(mocks.claimChargeDup).not.toHaveBeenCalled()
      expect(mocks.chargeWithNonce).not.toHaveBeenCalled()
      expect(mocks.addPowerupInventoryItem).not.toHaveBeenCalled()
      expect(mocks.createPayment).not.toHaveBeenCalled()
      expect(mocks.logPowerupEvent).not.toHaveBeenCalled()
    },
  )
})
