import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ensureSchema: vi.fn(),
  sqlQuery: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/db', () => ({ ensureSchema: mocks.ensureSchema }))

import { resolveTradeseaAccount } from '@/lib/admin-tradesea'

const originalIbId = process.env.RITHMIC_IB_ID

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RITHMIC_IB_ID = 'PILOT-IB'
  mocks.ensureSchema.mockResolvedValue(undefined)
})

afterEach(() => {
  if (originalIbId === undefined) delete process.env.RITHMIC_IB_ID
  else process.env.RITHMIC_IB_ID = originalIbId
})

describe('dedicated TradeSea admin provider attribution', () => {
  it('accepts a legacy TradeSea sentinel and returns a canonical provider', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        id: 'account-1',
        user_id: 'user-1',
        provider: null,
        volumetrica_account_id: 'tradesea:PFM0001',
        external_account_id: 'PFM0001',
        external_user_id: 'PFMUSER1',
        account_type: 'evaluation',
        account_size: 50_000,
        status: 'active',
        billing_style: 'standard',
        created_at: new Date(),
        updated_at: new Date(),
      }],
    })

    const result = await resolveTradeseaAccount('account-1')

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.account).toMatchObject({
        provider: 'tradesea',
        externalAccountId: 'PFM0001',
      })
    }
  })

  it('fails closed on conflicting provider signals', async () => {
    mocks.sqlQuery.mockResolvedValue({
      rows: [{
        id: 'account-1',
        provider: 'volumetrica',
        volumetrica_account_id: 'vol-1',
        external_account_id: 'PFM0001',
      }],
    })

    const result = await resolveTradeseaAccount('account-1')

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(409)
      await expect(result.response.json()).resolves.toMatchObject({
        error: expect.stringContaining('external_id_on_volumetrica'),
      })
    }
  })
})
