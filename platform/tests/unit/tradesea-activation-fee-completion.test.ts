import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  getAccountById: vi.fn(),
  getUserById: vi.fn(),
  markInvoicePaid: vi.fn(),
  completeActivationOrder: vi.fn(),
  createActivationPayment: vi.fn(),
  createPayment: vi.fn(),
  enqueueActivationTask: vi.fn(),
  enqueueTask: vi.fn(),
  updateOrderStatus: vi.fn(),
  updateActivationInvoice: vi.fn(),
  refreshBilling: vi.fn(),
  resolveProvider: vi.fn(),
  loadActivationContract: vi.fn(),
  assertReleaseCapability: vi.fn(),
  createAccount: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))

vi.mock('@/lib/db', () => ({
  getAccountById: mocks.getAccountById,
  getUserById: mocks.getUserById,
  markActivationInvoicePaidForOrderStrict: mocks.markInvoicePaid,
  completeTradeseaActivationOrderStrict: mocks.completeActivationOrder,
  createTradeseaActivationPaymentForOrderStrict:
    mocks.createActivationPayment,
  createPayment: mocks.createPayment,
  enqueueTradeseaActivationTaskStrict: mocks.enqueueActivationTask,
  enqueueProvisioningTask: mocks.enqueueTask,
  updateInstasettleOrderStatus: mocks.updateOrderStatus,
  updateActivationInvoice: mocks.updateActivationInvoice,
  refreshUserBillingState: mocks.refreshBilling,
  createAccount: mocks.createAccount,
}))

vi.mock('@/lib/volumetrica', () => ({
  numericToSizeKey: vi.fn(() => '50k'),
  normalizeAccountStyle: vi.fn(() => 'track'),
}))

vi.mock('@/lib/wealthcharts/grant', () => ({
  provisionWealthchartsAccount: vi.fn(),
}))

vi.mock('@/lib/crypto-payments', () => ({
  getProductType: vi.fn(),
  getOneTimePrice: vi.fn(() => 0),
}))

vi.mock('@/lib/accountRules', () => ({
  DEFAULT_COMMISSION_RATE: 0.15,
  DIESEL_COMMISSION_RATE: 0.1,
  OVERRIDE_COMMISSION_RATE: 0.01,
}))

vi.mock('@/lib/authnet', () => ({ refundTransaction: vi.fn() }))
vi.mock('@/lib/order-provider-routing', () => ({
  assertGenericOrderProvider: vi.fn(),
  assertVolumetricaRepairOrderProvider: vi.fn(),
}))
vi.mock('@/lib/tradesea-release-policy', () => ({
  assertTradeseaReleaseCapability: mocks.assertReleaseCapability,
}))
vi.mock('@/lib/account-provider-attribution', () => ({
  resolveStoredAccountProvider: mocks.resolveProvider,
}))
vi.mock('@/lib/tradesea-activation-contract', () => ({
  loadTradeseaActivationContract: mocks.loadActivationContract,
}))

import { completeActivationFee } from '@/lib/order-completion'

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
}

const OWNER = {
  id: 'user-1',
  email: 'trader@example.com',
  name: 'Test',
  surname: 'Trader',
  rithmicUserId: 'PFMTrader',
  rithmicPassword: 'secret',
}

const ORDER = {
  id: 'order-1',
  userId: OWNER.id,
  email: OWNER.email,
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
  status: 'pending',
  createdAt: '2026-07-31T00:00:00.000Z',
  updatedAt: '2026-07-31T00:00:00.000Z',
} as any

function contract(requirePaymentEvidence: boolean) {
  return {
    evalAccount: EVAL,
    owner: OWNER,
    invoice: {
      id: 'invoice-1',
      evalAccountId: EVAL.id,
      userId: OWNER.id,
      amount: 12_900,
      status: requirePaymentEvidence ? 'paid' : 'pending',
    },
    payment: requirePaymentEvidence
      ? { id: 'payment-1' }
      : null,
    evalAccountId: EVAL.id,
    userId: OWNER.id,
    accountSize: 50_000,
    accountStyle: 'track',
    billingStyle: 'activation',
    externalUserId: OWNER.rithmicUserId,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAccountById.mockResolvedValue(EVAL)
  mocks.resolveProvider.mockReturnValue({
    kind: 'resolved',
    provider: 'tradesea',
    source: 'explicit',
  })
  mocks.sqlQuery.mockResolvedValue({ rows: [] })
  mocks.loadActivationContract.mockImplementation(
    async (input: { requirePaymentEvidence: boolean }) =>
      contract(input.requirePaymentEvidence),
  )
  mocks.markInvoicePaid.mockResolvedValue({ id: 'invoice-1' })
  mocks.completeActivationOrder.mockResolvedValue(undefined)
  mocks.createActivationPayment.mockResolvedValue({
    id: 'payment-1',
  })
  mocks.enqueueActivationTask.mockResolvedValue('task-1')
  mocks.updateOrderStatus.mockResolvedValue(undefined)
  mocks.refreshBilling.mockResolvedValue(undefined)
})

describe('TradeSea activation fee completion', () => {
  it('persists one payment and durable task without direct vendor/account/eval mutation', async () => {
    await expect(completeActivationFee(ORDER)).resolves.toEqual({
      paymentId: 'payment-1',
    })

    expect(mocks.markInvoicePaid).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceId: 'invoice-1',
        evalAccountId: EVAL.id,
        userId: OWNER.id,
        orderId: ORDER.id,
        amountCents: 12_900,
      }),
    )
    expect(mocks.createActivationPayment).toHaveBeenCalledOnce()
    expect(mocks.enqueueActivationTask).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: EVAL.id,
        userId: OWNER.id,
        payload: expect.objectContaining({
          activationInvoiceId: 'invoice-1',
          activationOrderId: ORDER.id,
          activationPaymentId: 'payment-1',
        }),
      }),
    )
    expect(mocks.enqueueActivationTask.mock.invocationCallOrder[0])
      .toBeLessThan(
        mocks.completeActivationOrder.mock.invocationCallOrder[0],
      )
    expect(mocks.completeActivationOrder).toHaveBeenCalledWith({
      invoiceId: 'invoice-1',
      orderId: ORDER.id,
      paymentId: 'payment-1',
      evalAccountId: EVAL.id,
      userId: OWNER.id,
      amountCents: 12_900,
      txidOut: undefined,
      valueCoin: undefined,
    })
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled()
    expect(mocks.createAccount).not.toHaveBeenCalled()
    expect(mocks.assertReleaseCapability).not.toHaveBeenCalled()
  })

  it('does not acknowledge a paid replay when durable enqueue fails', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: 'payment-1' }],
    })
    mocks.enqueueActivationTask.mockRejectedValue(
      new Error('queue unavailable'),
    )

    await expect(completeActivationFee(ORDER))
      .rejects.toThrow('queue unavailable')

    expect(mocks.createActivationPayment).not.toHaveBeenCalled()
    expect(mocks.completeActivationOrder).not.toHaveBeenCalled()
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled()
  })

  it('repairs a payment-before-queue crash idempotently, then completes the order', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{ id: 'payment-1' }],
    })

    await expect(completeActivationFee(ORDER)).resolves.toEqual({
      paymentId: 'payment-1',
    })

    expect(mocks.createActivationPayment).not.toHaveBeenCalled()
    expect(mocks.enqueueActivationTask).toHaveBeenCalledOnce()
    expect(mocks.completeActivationOrder).toHaveBeenCalledWith({
      invoiceId: 'invoice-1',
      orderId: ORDER.id,
      paymentId: 'payment-1',
      evalAccountId: EVAL.id,
      userId: OWNER.id,
      amountCents: 12_900,
      txidOut: undefined,
      valueCoin: undefined,
    })
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled()
  })

  it('stops before ledger, queue, or order writes when the durable contract is invalid', async () => {
    mocks.loadActivationContract.mockRejectedValue(
      new Error('not activation billed'),
    )

    await expect(completeActivationFee(ORDER))
      .rejects.toThrow('not activation billed')

    expect(mocks.markInvoicePaid).not.toHaveBeenCalled()
    expect(mocks.createActivationPayment).not.toHaveBeenCalled()
    expect(mocks.enqueueActivationTask).not.toHaveBeenCalled()
    expect(mocks.completeActivationOrder).not.toHaveBeenCalled()
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled()
  })

  it('does not acknowledge completion when the locked no-refund CAS loses', async () => {
    mocks.completeActivationOrder.mockRejectedValue(
      new Error('lost captured no-refund authority'),
    )

    await expect(completeActivationFee(ORDER))
      .rejects.toThrow('lost captured no-refund authority')

    expect(mocks.enqueueActivationTask).toHaveBeenCalledOnce()
    expect(mocks.updateOrderStatus).not.toHaveBeenCalled()
    expect(mocks.refreshBilling).not.toHaveBeenCalled()
  })
})
