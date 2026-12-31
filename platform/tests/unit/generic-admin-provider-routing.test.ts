import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { readFileSync } from 'node:fs'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  getUserById: vi.fn(),
  getUserByEmail: vi.fn(),
  getAccountById: vi.fn(),
  getAccountByVolumetricaId: vi.fn(),
  getAccountsByUserId: vi.fn(),
  updateAccount: vi.fn(),
  logWebhook: vi.fn(),
  changeTradingRuleForAccount: vi.fn(),
  getAccountConfig: vi.fn(),
  numericToSizeKey: vi.fn(),
  classifyAccountGeneration: vi.fn(),
  sendAccountCreatedEmail: vi.fn(),
  sendFundedAccountActivatedEmail: vi.fn(),
  sendTradeseaAccountCreatedEmail: vi.fn(),
  sendWealthchartsAccountCreatedEmail: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  getUserById: mocks.getUserById,
  getUserByEmail: mocks.getUserByEmail,
  getAccountById: mocks.getAccountById,
  getAccountByVolumetricaId: mocks.getAccountByVolumetricaId,
  getAccountsByUserId: mocks.getAccountsByUserId,
  updateAccount: mocks.updateAccount,
  logWebhook: mocks.logWebhook,
}))
vi.mock('@/lib/volumetrica', () => ({
  changeTradingRuleForAccount: mocks.changeTradingRuleForAccount,
  getAccountConfig: mocks.getAccountConfig,
  numericToSizeKey: mocks.numericToSizeKey,
}))
vi.mock('@/lib/accountRules', () => ({
  classifyAccountGeneration: mocks.classifyAccountGeneration,
}))
vi.mock('@/lib/email', () => ({
  sendAccountCreatedEmail: mocks.sendAccountCreatedEmail,
  sendFundedAccountActivatedEmail: mocks.sendFundedAccountActivatedEmail,
  sendTradeseaAccountCreatedEmail: mocks.sendTradeseaAccountCreatedEmail,
  sendWealthchartsAccountCreatedEmail: mocks.sendWealthchartsAccountCreatedEmail,
}))

import { POST as changeRule } from '@/app/api/admin/accounts/change-rule/route'
import { POST as resendWelcome } from '@/app/api/admin/accounts/resend-welcome-email/route'

function post(pathname: string, body: Record<string, unknown>): NextRequest {
  return new NextRequest(`https://pilot.test${pathname}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: 'token=signed-admin-token',
    },
    body: JSON.stringify(body),
  })
}

const admin = {
  id: 'admin-1',
  email: 'admin@pilot.test',
  isAdmin: true,
}

const owner = {
  id: 'user-1',
  email: 'trader@pilot.test',
  name: 'Trader',
  volumetricaPassword: 'wrong-platform-password',
  rithmicUserId: 'pfmuser1',
  rithmicPassword: 'rithmic-secret',
}

const tradeseaSentinelAccount = {
  id: 'account-1',
  userId: owner.id,
  provider: null,
  volumetricaAccountId: 'tradesea:red00042',
  externalAccountId: 'red00042',
  externalUserId: owner.rithmicUserId,
  provisioningStatus: 'completed',
  status: 'active',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'street',
  billingStyle: 'standard',
  createdAt: '2026-07-29T00:00:00.000Z',
  splitBasisAt: '2026-07-29T00:00:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyToken.mockReturnValue({ userId: admin.id })
  mocks.getUserById.mockImplementation(async (id: string) => (
    id === admin.id ? admin : id === owner.id ? owner : null
  ))
  mocks.updateAccount.mockResolvedValue(tradeseaSentinelAccount)
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.numericToSizeKey.mockReturnValue('50k')
  mocks.getAccountConfig.mockReturnValue({ size: 50_000, maxDrawdown: 2_000 })
  mocks.classifyAccountGeneration.mockReturnValue('current')
  mocks.sendAccountCreatedEmail.mockResolvedValue({ success: true })
  mocks.sendFundedAccountActivatedEmail.mockResolvedValue({ success: true })
  mocks.sendTradeseaAccountCreatedEmail.mockResolvedValue({ success: true })
  mocks.sendWealthchartsAccountCreatedEmail.mockResolvedValue({ success: true })
})

describe('generic admin provider routing', () => {
  it('refuses a legacy TradeSea sentinel before the Volumetrica rule API', async () => {
    mocks.getAccountByVolumetricaId.mockResolvedValue(tradeseaSentinelAccount)

    const response = await changeRule(post(
      '/api/admin/accounts/change-rule',
      {
        accountId: tradeseaSentinelAccount.volumetricaAccountId,
        tradingRuleId: 123,
      },
    ))
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'admin_account_provider_not_supported',
      provider: 'tradesea',
    })
    expect(mocks.changeTradingRuleForAccount).not.toHaveBeenCalled()
  })

  it('uses the TradeSea welcome template and Rithmic credentials for a sentinel row', async () => {
    mocks.getAccountById.mockResolvedValue(tradeseaSentinelAccount)

    const response = await resendWelcome(post(
      '/api/admin/accounts/resend-welcome-email',
      { accountId: tradeseaSentinelAccount.id },
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ success: true, sent: 1, total: 1 })
    expect(mocks.sendTradeseaAccountCreatedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: owner.email,
        externalUserId: owner.rithmicUserId,
        externalAccountId: tradeseaSentinelAccount.externalAccountId,
        password: owner.rithmicPassword,
      }),
    )
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendWealthchartsAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.updateAccount).toHaveBeenCalledWith(
      tradeseaSentinelAccount.id,
      expect.objectContaining({ welcomeEmailSentAt: expect.any(String) }),
    )
  })

  it('sends no platform email when stored provider attribution is corrupt', async () => {
    mocks.getAccountById.mockResolvedValue({
      ...tradeseaSentinelAccount,
      provider: 'volumetrica',
    })

    const response = await resendWelcome(post(
      '/api/admin/accounts/resend-welcome-email',
      { accountId: tradeseaSentinelAccount.id },
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ success: true, sent: 0, total: 1 })
    expect(body.results[0]).toMatchObject({ ok: false })
    expect(body.results[0].message).toContain('Invalid account provider attribution')
    expect(mocks.sendTradeseaAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendWealthchartsAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
  })

  it('refuses a pending WealthCharts handoff notice before email or broad timestamp write', async () => {
    const pendingHandoff = {
      ...tradeseaSentinelAccount,
      id: 'account-wc-pending',
      provider: 'wealthcharts',
      volumetricaAccountId: 'wealthcharts:WC-FUNDED-1',
      externalAccountId: 'WC-FUNDED-1',
      externalUserId: 'pf-user-1',
      accountType: 'funded',
      welcomeEmailSentAt: null,
      wcHandoffNoticeState: 'pending',
    }
    mocks.getAccountById.mockResolvedValue(pendingHandoff)

    const response = await resendWelcome(post(
      '/api/admin/accounts/resend-welcome-email',
      { accountId: pendingHandoff.id },
    ))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ success: true, sent: 0, total: 1 })
    expect(body.results[0]).toMatchObject({
      accountId: pendingHandoff.id,
      ok: false,
      message: expect.stringContaining('exact handoff outbox'),
    })
    expect(mocks.sendTradeseaAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendFundedAccountActivatedEmail).not.toHaveBeenCalled()
    expect(mocks.sendWealthchartsAccountCreatedEmail).not.toHaveBeenCalled()
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(mocks.logWebhook).not.toHaveBeenCalled()
  })

  it('orders the pending-handoff refusal before every email dispatch and broad marker write', () => {
    const source = readFileSync(
      new URL('../../src/app/api/admin/accounts/resend-welcome-email/route.ts', import.meta.url),
      'utf8',
    )
    const guard = source.indexOf("account.wcHandoffNoticeState === 'pending'")
    const emailDispatch = source.indexOf('let emailResult:', guard)
    const broadWrite = source.indexOf('await updateAccount(account.id', guard)

    expect(guard).toBeGreaterThan(-1)
    expect(emailDispatch).toBeGreaterThan(guard)
    expect(broadWrite).toBeGreaterThan(emailDispatch)
    expect(source.slice(guard, emailDispatch)).toContain('continue')
  })
})
