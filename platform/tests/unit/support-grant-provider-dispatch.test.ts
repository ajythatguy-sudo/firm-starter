import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireSupportAccess: vi.fn(),
  rateLimit: vi.fn(),
  verifyGrantPin: vi.fn(),
  logSupportAudit: vi.fn(),
  ensureSchema: vi.fn(),
  getUserByEmail: vi.fn(),
  setAccountGrantAudit: vi.fn(),
  logWebhook: vi.fn(),
  userHasChargebackOrFraudFlag: vi.fn(),
  provisionAccountForUser: vi.fn(),
  provisionWealthchartsAccount: vi.fn(),
}))

vi.mock('@/lib/support-auth', () => ({
  requireSupportAccess: mocks.requireSupportAccess,
  supportJson: (body: unknown, init?: { status?: number }) => new Response(
    JSON.stringify(body),
    { status: init?.status ?? 200, headers: { 'Content-Type': 'application/json' } },
  ),
}))
vi.mock('@/lib/support-audit', () => ({ logSupportAudit: mocks.logSupportAudit }))
vi.mock('@/lib/support-dto', () => ({
  redactSupportFreeText: (v: unknown) => (typeof v === 'string' ? v : ''),
}))
vi.mock('@/lib/grant-pin', () => ({ verifyGrantPin: mocks.verifyGrantPin }))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: { AUTH_STRICT: { maxRequests: 20, windowMs: 900_000 } },
}))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserByEmail: mocks.getUserByEmail,
  setAccountGrantAudit: mocks.setAccountGrantAudit,
  logWebhook: mocks.logWebhook,
  userHasChargebackOrFraudFlag: mocks.userHasChargebackOrFraudFlag,
}))

vi.mock('@/lib/grant-account', () => ({
  provisionAccountForUser: mocks.provisionAccountForUser,
  GrantAccountError: class GrantAccountError extends Error {
    constructor(message: string, public stage: string, public volumetricaAccountId?: string) {
      super(message)
      this.name = 'GrantAccountError'
    }
  },
}))
vi.mock('@/lib/wealthcharts/grant', () => ({
  provisionWealthchartsAccount: mocks.provisionWealthchartsAccount,
  WealthChartsGrantError: class WealthChartsGrantError extends Error {
    constructor(message: string, public stage: string, public vendorAccountId?: string) {
      super(message)
      this.name = 'WealthChartsGrantError'
    }
  },
}))
vi.mock('@/lib/volumetrica', () => ({
  normalizeAccountStyle: (s: unknown) => (s === 'street' ? 'street' : 'track'),
}))

import { POST } from '@/app/api/support/accounts/grant/route'
import { WealthChartsGrantError } from '@/lib/wealthcharts/grant'

const TRADER = {
  id: 'trader-1',
  email: 'trader@example.test',
  name: 'Test',
  surname: 'Trader',
  caseFrozenAt: null,
}

function request(body: Record<string, unknown>) {
  return new NextRequest('https://pilot.test/api/support/accounts/grant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const BASE = {
  email: 'trader@example.test',
  accountType: 'evaluation',
  accountSize: 50000,
  billingStyle: 'standard',
  accountStyle: 'track',
  reason: 'ticket-1234 goodwill comp',
  grantPin: '1234',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireSupportAccess.mockResolvedValue({
    actor: { user: { id: 'support-1', email: 'support@example.test' }, role: 'support' },
  })
  mocks.rateLimit.mockResolvedValue(null)
  mocks.verifyGrantPin.mockResolvedValue('Reviewer')
  mocks.ensureSchema.mockResolvedValue(undefined)
  mocks.getUserByEmail.mockResolvedValue(TRADER)
  mocks.userHasChargebackOrFraudFlag.mockResolvedValue({ flagged: false, signals: [] })
  mocks.logWebhook.mockResolvedValue(undefined)
  mocks.setAccountGrantAudit.mockResolvedValue(undefined)
  mocks.logSupportAudit.mockResolvedValue(undefined)
  mocks.provisionAccountForUser.mockResolvedValue({
    account: { id: 'acct-vol-1' },
    volumetricaAccountId: 'VOL-1',
    emailSent: true,

    vendorEnabled: true,
  })
  mocks.provisionWealthchartsAccount.mockResolvedValue({
    account: { id: 'acct-wc-1' },
    vendorAccountId: 'PILOT-EVAL-abc',
    vendorUserId: 'pf-trader-1',
    emailSent: true,
  })
})

describe('provider dispatch', () => {
  it('defaults to Volumetrica when no provider is sent (back-compat)', async () => {
    const res = await POST(request(BASE))
    expect(res.status).toBe(200)
    expect(mocks.provisionAccountForUser).toHaveBeenCalledTimes(1)
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.provider).toBe('volumetrica')
  })

  it('routes an explicit wealthcharts grant to the WealthCharts provisioner ONLY', async () => {
    const res = await POST(request({ ...BASE, provider: 'wealthcharts' }))
    expect(res.status).toBe(200)
    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledTimes(1)

    expect(mocks.provisionAccountForUser).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.provider).toBe('wealthcharts')
    expect(body.vendorAccountId).toBe('PILOT-EVAL-abc')
    expect(body.message).toContain('WealthCharts')
  })

  it('passes the admin-twin parameters to the WealthCharts provisioner', async () => {
    await POST(request({ ...BASE, provider: 'wealthcharts', accountType: 'funded', accountStyle: 'street' }))
    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledWith(
      TRADER,
      expect.objectContaining({
        accountType: 'funded',
        accountSize: 50000,
        accountStyle: 'street',

        skipHoldingCap: true,
        requiresAgreement: true,
        giveawayStatus: 'confirmed',
      }),
    )
  })

  it('canonicalizes provider aliases rather than string-comparing', async () => {
    await POST(request({ ...BASE, provider: 'deepcharts' }))
    expect(mocks.provisionAccountForUser).toHaveBeenCalledTimes(1)
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()

    vi.clearAllMocks()
    mocks.requireSupportAccess.mockResolvedValue({
      actor: { user: { id: 'support-1', email: 'support@example.test' }, role: 'support' },
    })
    mocks.rateLimit.mockResolvedValue(null)
    mocks.verifyGrantPin.mockResolvedValue('Reviewer')
    mocks.getUserByEmail.mockResolvedValue(TRADER)
    mocks.userHasChargebackOrFraudFlag.mockResolvedValue({ flagged: false, signals: [] })
    mocks.provisionWealthchartsAccount.mockResolvedValue({
      account: { id: 'acct-wc-1' }, vendorAccountId: 'v', vendorUserId: 'u', emailSent: true,
    })
    mocks.provisionAccountForUser.mockResolvedValue({
      account: { id: 'acct-vol-1' }, volumetricaAccountId: 'VOL-1', emailSent: true, vendorEnabled: true,
    })
    await POST(request({ ...BASE, provider: 'wealthchart' }))
    expect(mocks.provisionWealthchartsAccount).toHaveBeenCalledTimes(1)
    expect(mocks.provisionAccountForUser).not.toHaveBeenCalled()
  })

  it('REFUSES tradesea in a named branch — never falls through to Volumetrica', async () => {
    const res = await POST(request({ ...BASE, provider: 'tradesea' }))
    expect(res.status).toBe(409)

    expect(mocks.provisionAccountForUser).not.toHaveBeenCalled()
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('Tradesea') })
    expect(mocks.logSupportAudit).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'denied' }),
    )
  })

  it('refuses an unknown provider rather than defaulting to one', async () => {
    const res = await POST(request({ ...BASE, provider: 'not-a-platform' }))
    expect(res.status).toBe(400)
    expect(mocks.provisionAccountForUser).not.toHaveBeenCalled()
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
  })

  it('records the provider actually provisioned on the durable webhook trail', async () => {
    await POST(request({ ...BASE, provider: 'wealthcharts' }))
    expect(mocks.logWebhook).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ provider: 'wealthcharts', accountId: 'acct-wc-1' }),
      }),
    )
  })
})

describe('the existing gates still fire on the WealthCharts arm', () => {
  it('requires a valid grant PIN before anything else', async () => {
    mocks.verifyGrantPin.mockResolvedValue(null)
    const res = await POST(request({ ...BASE, provider: 'wealthcharts' }))
    expect(res.status).toBe(403)

    expect(mocks.getUserByEmail).not.toHaveBeenCalled()
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
  })

  it('blocks a fraud-flagged or case-frozen trader', async () => {
    mocks.userHasChargebackOrFraudFlag.mockResolvedValue({ flagged: true, signals: ['chargeback'] })
    const res = await POST(request({ ...BASE, provider: 'wealthcharts' }))
    expect(res.status).toBe(409)
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
  })

  it('refuses an unregistered email on the WealthCharts arm too', async () => {
    mocks.getUserByEmail.mockResolvedValue(null)
    const res = await POST(request({ ...BASE, provider: 'wealthcharts' }))
    expect(res.status).toBe(404)
    expect(mocks.provisionWealthchartsAccount).not.toHaveBeenCalled()
  })
})

describe('WealthCharts failure stages', () => {
  it('maps a precondition failure to 400 (the trader data is fixable)', async () => {
    mocks.provisionWealthchartsAccount.mockRejectedValue(
      new WealthChartsGrantError('profile incomplete', 'precondition'),
    )
    const res = await POST(request({ ...BASE, provider: 'wealthcharts' }))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.stage).toBe('precondition')
    expect(body.note).toBeUndefined()
  })

  it('warns NOT to retry once a vendor account may already exist', async () => {
    mocks.provisionWealthchartsAccount.mockRejectedValue(
      new WealthChartsGrantError('local insert failed', 'db', 'PILOT-EVAL-orphan'),
    )
    const res = await POST(request({ ...BASE, provider: 'wealthcharts' }))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.stage).toBe('db')

    expect(body.note).toContain('Do NOT retry')
  })
})
