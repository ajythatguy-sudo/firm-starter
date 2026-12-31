import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  refundTransaction: vi.fn(),
  getAccountById: vi.fn(),
  updateAccount: vi.fn(),
  shipAdminOp: vi.fn(),
  modifyAccountStatus: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/authnet', () => ({ refundTransaction: mocks.refundTransaction }))
vi.mock('@/lib/db', () => ({
  getAccountById: mocks.getAccountById,
  updateAccount: mocks.updateAccount,
}))
vi.mock('@/lib/rithmic/admin-ops', () => ({ shipAdminOp: mocks.shipAdminOp }))
vi.mock('@/lib/rithmic/composer', () => ({
  modifyAccountStatus: mocks.modifyAccountStatus,
}))

import { refundTradeseaPurchase } from '@/lib/tradesea-refund'

const ACCOUNT = {
  id: 'account-1',
  userId: 'user-1',
  provider: 'tradesea',
  externalAccountId: 'PFM0001',
  externalUserId: 'PFMUSER1',
  stripePaymentId: 'order-1',
  status: 'active',
}

const originalIbId = process.env.RITHMIC_IB_ID

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RITHMIC_IB_ID = 'PILOT-IB'
  mocks.getAccountById.mockResolvedValue(ACCOUNT)
  mocks.updateAccount.mockResolvedValue({ ...ACCOUNT, status: 'cancelled' })
  mocks.refundTransaction.mockResolvedValue({ transId: 'refund-1' })
  mocks.modifyAccountStatus.mockReturnValue({ kind: 'modify-account-inactive' })
  mocks.shipAdminOp.mockResolvedValue({
    ok: true,
    batchId: 'batch-1',
    filename: 'refund.csv',
  })
  mocks.sqlQuery.mockImplementation(async (query: string) => {
    if (query.includes('SELECT refunded_at')) {
      return { rows: [{ refunded_at: null }] }
    }
    if (query.includes('SELECT authnet_trans_id')) {
      return {
        rows: [{
          authnet_trans_id: 'charge-1',
          amount_usd: 129,
          created_at: new Date(),
        }],
      }
    }
    return { rows: [], rowCount: 1 }
  })
})

afterEach(() => {
  if (originalIbId === undefined) delete process.env.RITHMIC_IB_ID
  else process.env.RITHMIC_IB_ID = originalIbId
})

describe('TradeSea refund containment', () => {
  it('disables only the refunded account and trusts only ship ok=true', async () => {
    mocks.shipAdminOp.mockResolvedValue({
      ok: false,
      batchId: 'batch-1',
      filename: '',
      error: 'SFTP unavailable',
    })

    const result = await refundTradeseaPurchase({
      accountId: ACCOUNT.id,
      reason: 'duplicate purchase',
    })

    expect(mocks.modifyAccountStatus).toHaveBeenCalledWith(
      'PILOT-IB',
      ACCOUNT.externalAccountId,
      'Inactive',
    )
    expect(mocks.shipAdminOp).toHaveBeenCalledWith(expect.objectContaining({
      releaseCapability: 'risk_containment_write',
      opType: 'tradesea_refund_disable',
      ops: [{ kind: 'modify-account-inactive' }],
      payload: expect.objectContaining({ scope: 'account' }),
    }))
    expect(result).toMatchObject({
      ok: true,
      accountFlippedToCancelled: true,
      userDisabledOnRithmic: false,
    })
  })

  it('reports a partial refund when the local cancellation update returns no row', async () => {
    mocks.updateAccount.mockResolvedValue(null)

    const result = await refundTradeseaPurchase({
      accountId: ACCOUNT.id,
      reason: 'duplicate purchase',
    })

    expect(result).toMatchObject({
      ok: false,
      refundTransId: 'refund-1',
      accountFlippedToCancelled: false,
    })
    expect(result.reason).toContain('account update returned no row')
  })

  it('recognizes a legacy TradeSea sentinel without routing it to Volumetrica', async () => {
    mocks.getAccountById.mockResolvedValue({
      ...ACCOUNT,
      provider: null,
      volumetricaAccountId: `tradesea:${ACCOUNT.externalAccountId}`,
    })

    const result = await refundTradeseaPurchase({
      accountId: ACCOUNT.id,
      reason: 'legacy sentinel refund',
    })

    expect(result.ok).toBe(true)
    expect(mocks.refundTransaction).toHaveBeenCalledTimes(1)
    expect(mocks.shipAdminOp).toHaveBeenCalledWith(expect.objectContaining({
      account: expect.objectContaining({ provider: 'tradesea' }),
      releaseCapability: 'risk_containment_write',
    }))
  })
})
