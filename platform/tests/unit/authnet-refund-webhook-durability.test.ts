import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getTransactionDetails: vi.fn(),
  resolveReversal: vi.fn(),
  getOrder: vi.fn(),
  getPayment: vi.fn(),
  updateReversal: vi.fn(),
  markOrderRefunded: vi.fn(),
  clawback: vi.fn(),
  voidGiveaway: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: vi.fn() },
}))

vi.mock('@/lib/authnet', () => ({
  verifyWebhookSignature: vi.fn(() => true),
  getTransactionDetails: mocks.getTransactionDetails,
}))

vi.mock('@/lib/authnet-webhook-reversal', () => ({
  resolveAuthnetWebhookReversal: mocks.resolveReversal,
}))

vi.mock('@/lib/db', () => ({
  getInstasettleOrderById: vi.fn(),
  getOrderByAuthnetRef: mocks.getOrder,
  setAuthnetTransId: vi.fn(),
  tryClaimAuthnetEvent: vi.fn(),
  releaseAuthnetEvent: vi.fn(),
  getPaymentForOrderReversalStrict: mocks.getPayment,
  clawbackCommission: mocks.clawback,
  voidGiveawayEntriesForPayment: mocks.voidGiveaway,
  updatePaymentReversalStatusStrict: mocks.updateReversal,
  markInstasettleOrderFullyRefunded: mocks.markOrderRefunded,
  ensureSchema: vi.fn(),
}))

vi.mock('@/lib/order-completion', () => ({
  completePlanPurchase: vi.fn(),
  completeActivationFee: vi.fn(),
  completeMultiAccountPurchase: vi.fn(),
  completeTradeseaPurchase: vi.fn(),
}))

vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: vi.fn(),
}))

import { POST } from '@/app/api/webhooks/authnet/route'

function reversalRequest(
  eventType = 'net.authorize.payment.refund.created',
) {
  return new NextRequest(
    'https://pilot.test/api/webhooks/authnet',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ANET-Signature': 'sha512=test',
      },
      body: JSON.stringify({
        notificationId: 'refund-notification-1',
        eventType,
        payload: {
          id: '60027744829',
        },
      }),
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getTransactionDetails.mockResolvedValue({
    amount: 129,
    refTransId: null,
  })
  mocks.resolveReversal.mockReturnValue({
    lookupReference: 'order-ref-1',
  })
  mocks.getOrder.mockResolvedValue({
    id: 'order-1',
    userId: 'user-1',
    amountUsd: 129,
    provider: 'tradesea',
  })
  mocks.getPayment.mockResolvedValue({
    id: 'payment-1',
    amount: 12_900,
  })
  mocks.updateReversal.mockResolvedValue(undefined)
  mocks.markOrderRefunded.mockResolvedValue(true)
  mocks.clawback.mockResolvedValue(undefined)
  mocks.voidGiveaway.mockResolvedValue(undefined)
})

describe('Authorize.Net reversal durability', () => {
  it('does not acknowledge when the mandatory payment reversal write fails', async () => {
    mocks.updateReversal.mockRejectedValue(new Error('database unavailable'))

    const response = await POST(reversalRequest())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      received: false,
      refund_error: 'database unavailable',
    })
    expect(mocks.markOrderRefunded).not.toHaveBeenCalled()
    expect(mocks.clawback).not.toHaveBeenCalled()
  })

  it('does not acknowledge an ambiguous or mismatched order payment proof', async () => {
    mocks.getPayment.mockRejectedValue(
      new Error('order order-1 has no unique payment proof for reversal'),
    )

    const response = await POST(reversalRequest())

    expect(response.status).toBe(503)
    expect(mocks.getPayment).toHaveBeenCalledWith({
      orderId: 'order-1',
      userId: 'user-1',
      amountCents: 12_900,
      provider: 'tradesea',
    })
    expect(mocks.updateReversal).not.toHaveBeenCalled()
  })

  it('acknowledges a full refund only after payment and order are durable', async () => {
    const response = await POST(reversalRequest())

    expect(response.status).toBe(200)
    expect(mocks.updateReversal).toHaveBeenCalledWith(
      'payment-1',
      'refunded',
    )
    expect(mocks.markOrderRefunded).toHaveBeenCalledWith('order-1')
    expect(
      mocks.updateReversal.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.markOrderRefunded.mock.invocationCallOrder[0])
  })

  it('retries when the full-refund order projection fails after payment blocks activation', async () => {
    mocks.markOrderRefunded.mockRejectedValue(
      new Error('order projection unavailable'),
    )

    const response = await POST(reversalRequest())

    expect(response.status).toBe(503)
    expect(mocks.updateReversal).toHaveBeenCalledOnce()
    await expect(response.json()).resolves.toMatchObject({
      received: false,
      refund_error: 'order projection unavailable',
    })
  })

  it('durably blocks a partial refund without falsely marking the order fully refunded', async () => {
    mocks.getTransactionDetails.mockResolvedValue({
      amount: 10,
      refTransId: null,
    })

    const response = await POST(reversalRequest())

    expect(response.status).toBe(200)
    expect(mocks.updateReversal).toHaveBeenCalledWith(
      'payment-1',
      'partially_refunded',
    )
    expect(mocks.markOrderRefunded).not.toHaveBeenCalled()
  })
})
