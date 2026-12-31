import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getWcAccount: vi.fn(),
  modifyWcAccount: vi.fn(),
}))

vi.mock('@/lib/wealthcharts', () => ({

  applyWcAccountChangesWithLeaseHeld: async (id: string, changes: any) => {
    const before = await mocks.getWcAccount(id)
    if (
      before?.success !== true
      || String(before?.data?.account_id ?? '').trim() !== id
    ) {
      return { ok: false, error: `WC state read ${before?.status}: ${before?.message}` }
    }
    const applied = await mocks.modifyWcAccount(id, changes)
    if (applied?.success !== true) {
      return { ok: false, error: `WC apply ${applied?.status}: ${applied?.message}` }
    }
    await Promise.resolve(mocks.getWcAccount(id)).catch(() => null)
    return { ok: true, readToken: null }
  },
  wcAccountIdentity: (result: any, id: string) => ({
    matched: result?.success === true
      && String(result?.data?.account_id ?? '').trim() === id,
    token: String(result?.data?.status ?? '').trim() || null,
    balance: Number.isFinite(Number(result?.data?.current_balance))
      ? Number(result?.data?.current_balance)
      : null,
  }),
  recordWcReadVocabulary: () => {},
  getWcAccount: mocks.getWcAccount,
  modifyWcAccountWithLeaseHeld: mocks.modifyWcAccount,
}))
vi.mock('@/lib/wealthcharts-account-mutation-lease', () => ({
  withWealthchartsAccountMutationLease: async (
    _externalAccountId: string,
    work: () => Promise<unknown>,
  ) => work(),
}))

import { retireWealthchartsEvaluation } from '@/lib/wealthcharts-eval-retirement'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWcAccount.mockResolvedValue({
    success: true,
    status: 200,
    message: 'found',
    data: { account_id: 'PILOT-EVAL-123', current_balance: 50_000, status: 'enabled' },
  })
})

describe('WealthCharts passed-evaluation retirement', () => {
  it('contains no vendor delete path', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../../src/lib/wealthcharts-eval-retirement.ts'),
      'utf8',
    )
    expect(source).not.toContain('deleteWcAccount')
    expect(source).not.toContain("wcRequest('DELETE'")
  })

  it('has exactly one vendor mutation: disable the stored account', async () => {
    mocks.getWcAccount
      .mockResolvedValueOnce({
        success: true,
        status: 200,
        message: 'found',
        data: { account_id: 'PILOT-EVAL-123', current_balance: 50_000, status: 'enabled' },
      })
      .mockResolvedValueOnce({
        success: true,
        status: 200,
        message: 'found',
        data: { account_id: 'PILOT-EVAL-123', current_balance: 50_000, status: 'disabled' },
      })
    mocks.modifyWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      message: 'updated',
    })

    await expect(
      retireWealthchartsEvaluation('  PILOT-EVAL-123  '),
    ).resolves.toEqual({
      ok: true,
      alreadyRetired: false,
      status: 200,
      message: 'updated',
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledOnce()
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith('PILOT-EVAL-123', {
      accountStatus: 'disabled',
    })
  })

  it('re-asserts the disable instead of inferring retirement from the read token', async () => {
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      message: 'found',
      data: { account_id: 'PILOT-EVAL-123', current_balance: 50_000, status: 'disabled' },
    })

    await expect(
      retireWealthchartsEvaluation('PILOT-EVAL-123'),
    ).resolves.toMatchObject({
      ok: true,
      alreadyRetired: false,
    })
    expect(mocks.modifyWcAccount).toHaveBeenCalledWith(
      'PILOT-EVAL-123',
      { accountStatus: 'disabled' },
    )
  })

  it('does not treat a generic WealthCharts 400 as proof of retirement', async () => {
    mocks.modifyWcAccount.mockResolvedValue({
      success: false,
      status: 400,
      message: 'invalid account request',
    })

    await expect(
      retireWealthchartsEvaluation('PILOT-EVAL-123'),
    ).resolves.toEqual({
      ok: false,
      alreadyRetired: false,
      status: 400,
      message: 'invalid account request',
    })
  })

  it('does not accept a successful point read for a different account', async () => {
    mocks.getWcAccount.mockResolvedValue({
      success: true,
      status: 200,
      message: 'found',
      data: { account_id: 'PILOT-EVAL-OTHER', status: 'disabled' },
    })

    await expect(
      retireWealthchartsEvaluation('PILOT-EVAL-123'),
    ).resolves.toMatchObject({ ok: false, alreadyRetired: false })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('fails closed when the vendor cannot prove the account state', async () => {
    mocks.getWcAccount.mockResolvedValue({
      success: false,
      status: 400,
      message: 'bad request',
    })

    await expect(
      retireWealthchartsEvaluation('PILOT-EVAL-123'),
    ).resolves.toMatchObject({
      ok: false,
      alreadyRetired: false,
      status: 400,
    })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
  })

  it('returns vendor failures without claiming the evaluation was retired', async () => {
    mocks.modifyWcAccount.mockResolvedValue({
      success: false,
      status: 503,
      message: 'temporarily unavailable',
    })

    await expect(
      retireWealthchartsEvaluation('PILOT-EVAL-123'),
    ).resolves.toEqual({
      ok: false,
      alreadyRetired: false,
      status: 503,
      message: 'temporarily unavailable',
    })
  })

  it('rejects a blank external account ID before any vendor call', async () => {
    await expect(retireWealthchartsEvaluation('   ')).resolves.toMatchObject({
      ok: false,
      alreadyRetired: false,
      status: 0,
    })
    expect(mocks.modifyWcAccount).not.toHaveBeenCalled()
    expect(mocks.getWcAccount).not.toHaveBeenCalled()
  })

  it('normalizes transport errors into the result contract', async () => {
    mocks.getWcAccount.mockRejectedValue(
      Object.assign(new Error('request timed out'), { status: 0 }),
    )

    await expect(
      retireWealthchartsEvaluation('PILOT-EVAL-123'),
    ).resolves.toEqual({
      ok: false,
      alreadyRetired: false,
      status: 0,
      message: 'request timed out',
    })
  })
})
