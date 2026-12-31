import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  class ContractError extends Error {
    readonly code: string

    constructor(code: string, message: string) {
      super(message)
      this.name = 'TradeseaActivationContractError'
      this.code = code
    }
  }

  return {
    ContractError,
    verifyToken: vi.fn(),
    getUserById: vi.fn(),
    getAccountById: vi.fn(),
    getAccountsByUserId: vi.fn(),
    getActivationInvoiceByEvalAccount: vi.fn(),
    enqueueProvisioningTask: vi.fn(),
    enqueueTradeseaActivationTaskStrict: vi.fn(),
    logWebhook: vi.fn(),
    sqlQuery: vi.fn(),
    loadTradeseaActivationContract: vi.fn(),
    isLiveFundedAccount: vi.fn(),
    numericToSizeKey: vi.fn(),
  }
})

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))
vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  getAccountsByUserId: mocks.getAccountsByUserId,
  getActivationInvoiceByEvalAccount:
    mocks.getActivationInvoiceByEvalAccount,
  enqueueProvisioningTask: mocks.enqueueProvisioningTask,
  enqueueTradeseaActivationTaskStrict:
    mocks.enqueueTradeseaActivationTaskStrict,
  logWebhook: mocks.logWebhook,
}))
vi.mock('@/lib/accountRules', () => ({
  isLiveFundedAccount: mocks.isLiveFundedAccount,
}))
vi.mock('@/lib/volumetrica', () => ({
  numericToSizeKey: mocks.numericToSizeKey,
}))
vi.mock('@/lib/tradesea-activation-contract', () => ({
  loadTradeseaActivationContract:
    mocks.loadTradeseaActivationContract,
  TradeseaActivationContractError: mocks.ContractError,
}))

import { POST } from '@/app/api/admin/accounts/repair-stuck-paid/route'

const ADMIN = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}
const OWNER = {
  id: 'user-1',
  email: 'trader@pilot.test',
  name: 'Test Trader',
  volumetricaUserId: undefined,
  rithmicUserId: 'PFMTrader',
  rithmicPassword: 'secret',
}
const EVAL = {
  id: 'eval-1',
  userId: OWNER.id,
  provider: 'tradesea',
  volumetricaAccountId: 'tradesea:red00000001',
  externalAccountId: 'red00000001',
  externalUserId: OWNER.rithmicUserId,
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'activation',
  status: 'awaiting_activation',
  provisioningStatus: 'completed',
}
const INVOICE = {
  id: 'invoice-1',
  status: 'paid',
}
const CONTRACT = {
  evalAccount: EVAL,
  owner: OWNER,
  invoice: {
    id: INVOICE.id,
    stripePaymentIntentId: 'order-1',
  },
  payment: {
    id: 'payment-1',
  },
  evalAccountId: EVAL.id,
  userId: OWNER.id,
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'activation',
  externalUserId: OWNER.rithmicUserId,
}

function request(): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/accounts/repair-stuck-paid',
    {
      method: 'POST',
      headers: {
        cookie: 'token=valid-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ evalAccountId: EVAL.id }),
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyToken.mockReturnValue({ userId: ADMIN.id })
  mocks.getUserById.mockImplementation(async (userId: string) =>
    userId === ADMIN.id ? ADMIN : OWNER,
  )
  mocks.getAccountById.mockResolvedValue(EVAL)
  mocks.getAccountsByUserId.mockResolvedValue([])
  mocks.getActivationInvoiceByEvalAccount.mockResolvedValue(INVOICE)
  mocks.isLiveFundedAccount.mockReturnValue(false)
  mocks.loadTradeseaActivationContract.mockResolvedValue(CONTRACT)
  mocks.sqlQuery.mockResolvedValue({ rows: [] })
  mocks.enqueueTradeseaActivationTaskStrict.mockResolvedValue('task-1')
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.numericToSizeKey.mockReturnValue('50k')
})

describe('TradeSea STUCK-PAID repair', () => {
  it('loads exact Authnet proof and uses only the strict enqueue path', async () => {
    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      action: 'enqueue',
      taskId: 'task-1',
    })
    expect(mocks.loadTradeseaActivationContract).toHaveBeenCalledWith({
      evalAccountId: EVAL.id,
      expectedUserId: OWNER.id,
      expectedInvoiceId: INVOICE.id,
      phase: 'dispatch',
      requirePaymentEvidence: true,
    })
    expect(mocks.enqueueTradeseaActivationTaskStrict).toHaveBeenCalledWith({
      accountId: EVAL.id,
      userId: OWNER.id,
      payload: expect.objectContaining({
        evalAccountId: EVAL.id,
        activationInvoiceId: INVOICE.id,
        activationOrderId: 'order-1',
        activationPaymentId: 'payment-1',
      }),
    })
    expect(mocks.enqueueProvisioningTask).not.toHaveBeenCalled()
    expect(mocks.sqlQuery).toHaveBeenCalledOnce()
    expect(mocks.sqlQuery.mock.calls[0][0]).toContain(
      'SELECT id, status',
    )
  })

  it('returns a manual-reconciliation conflict when exact proof is absent', async () => {
    mocks.loadTradeseaActivationContract.mockRejectedValue(
      new mocks.ContractError(
        'payment_missing',
        'activation invoice has no successful payment proof',
      ),
    )

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_activation_repair_evidence_invalid',
      evidenceCode: 'payment_missing',
      manualReconciliationRequired: true,
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.enqueueTradeseaActivationTaskStrict).not.toHaveBeenCalled()
    expect(mocks.enqueueProvisioningTask).not.toHaveBeenCalled()
  })

  it('refuses a conflicting active task without resetting or generic enqueue', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        id: 'legacy-task-1',
        status: 'pending',
        last_error: null,
      }],
    })
    mocks.enqueueTradeseaActivationTaskStrict.mockRejectedValue(
      new Error(
        'active activation task for eval-1 has conflicting payment evidence',
      ),
    )

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_activation_repair_task_conflict',
      manualReconciliationRequired: true,
    })
    expect(mocks.sqlQuery).toHaveBeenCalledOnce()
    expect(mocks.enqueueProvisioningTask).not.toHaveBeenCalled()
  })
})
