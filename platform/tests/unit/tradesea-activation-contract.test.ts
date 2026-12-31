import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getOwner: vi.fn(),
  getInvoiceById: vi.fn(),
  getInvoiceByEval: vi.fn(),
  getPayment: vi.fn(),
  getOrder: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getAccountByIdStrict: mocks.getAccount,
  getUserByIdStrict: mocks.getOwner,
  getActivationInvoiceByIdStrict: mocks.getInvoiceById,
  getActivationInvoiceByEvalAccountStrict: mocks.getInvoiceByEval,
  getActivationPaymentByOrderIdStrict: mocks.getPayment,
  getInstasettleOrderByIdStrict: mocks.getOrder,
}))

import {
  classifyTradeseaActivationEvidence,
  loadTradeseaActivationContract,
  TradeseaActivationContractError,
} from '@/lib/tradesea-activation-contract'

const EVAL = {
  id: 'eval-1',
  userId: 'user-1',
  provider: 'tradesea',
  volumetricaAccountId: 'tradesea:red00000001',
  externalAccountId: 'red00000001',
  externalUserId: 'PFMTrader',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'activation',
  status: 'awaiting_activation',
  provisioningStatus: 'completed',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-31T00:00:00.000Z',
}

const OWNER = {
  id: 'user-1',
  email: 'current@example.com',
  name: 'Test',
  surname: 'Trader',
  rithmicUserId: 'PFMTrader',
  rithmicPassword: 'secret',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-31T00:00:00.000Z',
}

const INVOICE = {
  id: 'invoice-1',
  userId: OWNER.id,
  evalAccountId: EVAL.id,
  token: 'token',
  amount: 12_900,
  status: 'paid',
  stripePaymentIntentId: 'order-1',
  fundedAccountId: null,
  paidAt: '2026-07-31T00:01:00.000Z',
  createdAt: '2026-07-31T00:00:00.000Z',
  updatedAt: '2026-07-31T00:01:00.000Z',
}

const PAYMENT = {
  id: 'payment-1',
  orderId: 'order-1',
  userId: OWNER.id,
  accountId: null,
  amount: 12_900,
  currency: 'usd',
  status: 'succeeded',
  paymentType: 'activation_fee',
  provider: 'tradesea',
  whopPaymentId: 'order-1',
  createdAt: '2026-07-31T00:01:00.000Z',
}

const ORDER = {
  id: 'order-1',
  userId: OWNER.id,
  email: 'captured-email@example.com',
  nonce: 'nonce',
  amountUsd: 129,
  productId: 'activation_fee:eval-1:invoice-1',
  accountSize: '50000',
  billingStyle: 'activation',
  provider: 'tradesea',
  platform: 0,
  addressIn: 'card_payment',
  paymentMethod: 'card',
  authnetTransId: 'authnet-1',
  refundedAmount: 0,
  status: 'pending',
  createdAt: '2026-07-31T00:00:00.000Z',
  updatedAt: '2026-07-31T00:01:00.000Z',
}

function load(
  overrides: Partial<Parameters<typeof loadTradeseaActivationContract>[0]> = {},
) {
  return loadTradeseaActivationContract({
    evalAccountId: EVAL.id,
    expectedUserId: OWNER.id,
    expectedInvoiceId: INVOICE.id,
    expectedOrderId: ORDER.id,
    expectedPaymentId: PAYMENT.id,
    phase: 'dispatch',
    requirePaymentEvidence: true,
    ...overrides,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAccount.mockResolvedValue({ ...EVAL })
  mocks.getOwner.mockResolvedValue({ ...OWNER })
  mocks.getInvoiceById.mockResolvedValue({ ...INVOICE })
  mocks.getInvoiceByEval.mockResolvedValue({ ...INVOICE })
  mocks.getPayment.mockResolvedValue({ ...PAYMENT })
  mocks.getOrder.mockResolvedValue({ ...ORDER })
})

describe('TradeSea paid activation contract', () => {
  it('recovers only an entirely absent legacy evidence triplet', () => {
    expect(classifyTradeseaActivationEvidence({
      evalAccountId: EVAL.id,
    })).toEqual({ kind: 'absent' })
    expect(classifyTradeseaActivationEvidence({
      activationInvoiceId: null,
      activationOrderId: null,
      activationPaymentId: null,
    })).toEqual({ kind: 'absent' })
    expect(classifyTradeseaActivationEvidence({
      activationInvoiceId: ' invoice-1 ',
      activationOrderId: ' order-1 ',
      activationPaymentId: ' payment-1 ',
    })).toEqual({
      kind: 'complete',
      evidence: {
        invoiceId: 'invoice-1',
        orderId: 'order-1',
        paymentId: 'payment-1',
      },
    })
    for (const payload of [
      { activationInvoiceId: 'invoice-1' },
      {
        activationInvoiceId: '',
        activationOrderId: '',
        activationPaymentId: '',
      },
      {
        activationInvoiceId: 'invoice-1',
        activationOrderId: 17,
        activationPaymentId: 'payment-1',
      },
    ]) {
      expect(classifyTradeseaActivationEvidence(payload)).toEqual({
        kind: 'partial',
      })
    }
  })

  it('proves exact captured order, invoice, payment, owner, and eval identity', async () => {
    await expect(load()).resolves.toMatchObject({
      evalAccountId: EVAL.id,
      userId: OWNER.id,
      accountSize: 50_000,
      accountStyle: 'track',
      billingStyle: 'activation',
      externalUserId: OWNER.rithmicUserId,
      invoice: { id: INVOICE.id },
      payment: { id: PAYMENT.id },
    })
  })

  it('normalizes the live legacy activation_fee billing value', async () => {
    mocks.getAccount.mockResolvedValue({
      ...EVAL,
      billingStyle: 'activation_fee',
    })

    await expect(load()).resolves.toMatchObject({
      billingStyle: 'activation',
    })
  })

  it.each(['standard', 'instant', null])(
    'rejects non-activation billing %s',
    async (billingStyle) => {
      mocks.getAccount.mockResolvedValue({ ...EVAL, billingStyle })

      await expect(load()).rejects.toMatchObject({
        code: 'billing_mismatch',
      })
    },
  )

  it('enforces the sold Activation SKU catalog', async () => {
    mocks.getAccount.mockResolvedValue({
      ...EVAL,
      accountSize: 25_000,
    })
    await expect(load()).rejects.toMatchObject({
      code: 'size_mismatch',
    })

    mocks.getAccount.mockResolvedValue({
      ...EVAL,
      accountStyle: 'street',
    })
    await expect(load()).rejects.toMatchObject({
      code: 'style_mismatch',
    })
  })

  it('rejects an unmaterialized eval or mismatched Rithmic owner', async () => {
    mocks.getAccount.mockResolvedValue({
      ...EVAL,
      provisioningStatus: 'pending',
    })
    await expect(load()).rejects.toMatchObject({
      code: 'external_account_missing',
    })

    mocks.getAccount.mockResolvedValue({
      ...EVAL,
      externalUserId: 'OtherRithmicUser',
    })
    await expect(load()).rejects.toMatchObject({
      code: 'external_user_mismatch',
    })
  })

  it('rejects uncaptured, refunded, or cross-provider orders', async () => {
    for (const order of [
      { ...ORDER, authnetTransId: undefined },
      { ...ORDER, status: 'refunded' },
      {
        ...ORDER,
        refundedAt: '2026-07-31T00:02:00.000Z',
      },
      { ...ORDER, provider: 'volumetrica' },
    ]) {
      mocks.getOrder.mockResolvedValue(order)
      await expect(load()).rejects.toMatchObject({
        code: 'payment_mismatch',
      })
    }
  })

  it('rejects a partially refunded order whose status is still pending', async () => {
    mocks.getOrder.mockResolvedValue({
      ...ORDER,
      refundedAmount: 1,
    })

    await expect(load()).rejects.toMatchObject({
      code: 'payment_mismatch',
    })
  })

  it('rejects payment proof that does not exactly match the invoice', async () => {
    mocks.getPayment.mockResolvedValue({
      ...PAYMENT,
      amount: 12_899,
    })
    await expect(load()).rejects.toMatchObject({
      code: 'payment_mismatch',
    })

    mocks.getPayment.mockResolvedValue({
      ...PAYMENT,
      status: 'refunded',
    })
    await expect(load()).rejects.toMatchObject({
      code: 'payment_mismatch',
    })
  })

  it('allows an acknowledged bound account only during replay convergence', async () => {
    mocks.getAccount.mockImplementation(async (id: string) =>
      id === 'funded-1'
        ? {
            id: 'funded-1',
            userId: OWNER.id,
            provider: 'tradesea',
            volumetricaAccountId: 'tradesea:red00000002',
            externalAccountId: 'red00000002',
            externalUserId: OWNER.rithmicUserId,
            accountType: 'funded',
            accountSize: 50_000,
            accountStyle: 'track',
            billingStyle: 'activation',
            fundedEvalAccountId: EVAL.id,
            stripePaymentId: ORDER.id,
            status: 'awaiting_agreement',
          }
        : { ...EVAL, status: 'upgraded' },
    )
    mocks.getInvoiceById.mockResolvedValue({
      ...INVOICE,
      fundedAccountId: 'funded-1',
    })
    mocks.getPayment.mockResolvedValue({
      ...PAYMENT,
      accountId: 'funded-1',
    })

    await expect(load({ phase: 'replay' })).resolves.toMatchObject({
      evalAccountId: EVAL.id,
    })
    await expect(load({ phase: 'dispatch' })).rejects.toBeInstanceOf(
      TradeseaActivationContractError,
    )
  })

  it('rejects partial or conflicting funded bindings', async () => {
    mocks.getInvoiceById.mockResolvedValue({
      ...INVOICE,
      fundedAccountId: 'funded-1',
    })
    mocks.getPayment.mockResolvedValue({
      ...PAYMENT,
      accountId: null,
    })
    await expect(load({ phase: 'acknowledgement' }))
      .rejects.toMatchObject({ code: 'payment_mismatch' })

    mocks.getPayment.mockResolvedValue({
      ...PAYMENT,
      accountId: 'funded-2',
    })
    await expect(load({ phase: 'acknowledgement' }))
      .rejects.toMatchObject({ code: 'payment_mismatch' })
  })
})
