import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  getInstasettleOrderById: vi.fn(),
  submitCryptoTxHash: vi.fn(),
  verifyTransaction: vi.fn(),
  completePlanPurchase: vi.fn(),
  completeActivationFee: vi.fn(),
  completeMultiAccountPurchase: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  getInstasettleOrderById: mocks.getInstasettleOrderById,
  submitCryptoTxHash: mocks.submitCryptoTxHash,
}))
vi.mock('@/lib/crypto-payments', () => ({
  verifyTransaction: mocks.verifyTransaction,
}))
vi.mock('@/lib/order-completion', () => ({
  completePlanPurchase: mocks.completePlanPurchase,
  completeActivationFee: mocks.completeActivationFee,
  completeMultiAccountPurchase: mocks.completeMultiAccountPurchase,
}))

import { POST } from '@/app/api/admin/crypto-verify/route'
import { POST as CONFIRM } from '@/app/api/admin/confirm-instasettle/route'

const TX_HASH = `0x${'a'.repeat(64)}`
const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}
const ORDER = {
  id: 'order-1',
  userId: 'user-1',
  email: 'trader@pilot.test',
  productId: 'activation_fee:eval-1:invoice-1',
  billingStyle: 'activation',
  provider: 'volumetrica',
  status: 'pending',
  amountUsd: 129,
  cryptoType: 'usdt',
  network: 'ethereum',
  cartItems: null,
}
const VOLUMETRICA_EVAL = {
  id: 'eval-1',
  userId: ORDER.userId,
  provider: 'volumetrica',
  volumetricaAccountId: 'vol-eval-1',
  externalAccountId: null,
}

function request(): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/crypto-verify',
    {
      method: 'POST',
      headers: {
        cookie: 'token=valid-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        orderId: ORDER.id,
        txHash: TX_HASH,
      }),
    },
  )
}

function confirmRequest(): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/confirm-instasettle',
    {
      method: 'POST',
      headers: {
        cookie: 'token=valid-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ orderId: ORDER.id }),
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockResolvedValue(ADMIN)
  mocks.getInstasettleOrderById.mockResolvedValue(ORDER)
  mocks.getAccountById.mockResolvedValue(VOLUMETRICA_EVAL)
  mocks.submitCryptoTxHash.mockResolvedValue(undefined)
  mocks.verifyTransaction.mockResolvedValue({
    verified: true,
    actualAmount: 129,
    confirmations: 20,
  })
  mocks.completeActivationFee.mockResolvedValue({
    paymentId: 'payment-1',
  })
})

describe('admin crypto activation provider fence', () => {
  it.each([
    {
      label: 'account attribution',
      order: ORDER,
      account: {
        ...VOLUMETRICA_EVAL,
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:red00000001',
        externalAccountId: 'red00000001',
      },
    },
    {
      label: 'order attribution',
      order: { ...ORDER, provider: 'tradesea' },
      account: VOLUMETRICA_EVAL,
    },
  ])(
    'refuses TradeSea from $label before any crypto or completion mutation',
    async ({ order, account }) => {
      mocks.getInstasettleOrderById.mockResolvedValue(order)
      mocks.getAccountById.mockResolvedValue(account)

      const response = await POST(request())

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({
        code: 'tradesea_activation_legacy_rail_unsupported',
        manualReconciliationRequired: true,
      })
      expect(mocks.submitCryptoTxHash).not.toHaveBeenCalled()
      expect(mocks.verifyTransaction).not.toHaveBeenCalled()
      expect(mocks.completeActivationFee).not.toHaveBeenCalled()
    },
  )

  it('preserves the existing non-TradeSea activation recovery path', async () => {
    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(mocks.submitCryptoTxHash).toHaveBeenCalledWith(
      ORDER.id,
      TX_HASH,
    )
    expect(mocks.verifyTransaction).toHaveBeenCalledOnce()
    expect(mocks.completeActivationFee).toHaveBeenCalledWith(
      ORDER,
      TX_HASH,
      129,
    )
  })
})

describe('admin manual confirmation provider fence', () => {
  it.each([
    {
      label: 'account attribution',
      order: ORDER,
      account: {
        ...VOLUMETRICA_EVAL,
        provider: 'tradesea',
        volumetricaAccountId: 'tradesea:red00000001',
        externalAccountId: 'red00000001',
      },
    },
    {
      label: 'order attribution',
      order: { ...ORDER, provider: 'tradesea' },
      account: VOLUMETRICA_EVAL,
    },
  ])(
    'refuses TradeSea activation from $label before completion',
    async ({ order, account }) => {
      mocks.getInstasettleOrderById.mockResolvedValue(order)
      mocks.getAccountById.mockResolvedValue(account)

      const response = await CONFIRM(confirmRequest())

      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({
        code: 'tradesea_activation_legacy_rail_unsupported',
        manualReconciliationRequired: true,
      })
      expect(mocks.completeActivationFee).not.toHaveBeenCalled()
      expect(mocks.completePlanPurchase).not.toHaveBeenCalled()
      expect(mocks.completeMultiAccountPurchase).not.toHaveBeenCalled()
    },
  )

  it('refuses a TradeSea evaluation product before generic completion', async () => {
    mocks.getInstasettleOrderById.mockResolvedValue({
      ...ORDER,
      productId: 'tradesea:50k',
      billingStyle: 'standard',
      provider: 'tradesea',
    })

    const response = await CONFIRM(confirmRequest())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_customer_purchase_disabled',
    })
    expect(mocks.completePlanPurchase).not.toHaveBeenCalled()
    expect(mocks.completeMultiAccountPurchase).not.toHaveBeenCalled()
  })

  it('preserves the existing non-TradeSea activation confirmation path', async () => {
    const response = await CONFIRM(confirmRequest())

    expect(response.status).toBe(200)
    expect(mocks.completeActivationFee).toHaveBeenCalledWith(
      ORDER,
      undefined,
      undefined,
    )
  })
})
