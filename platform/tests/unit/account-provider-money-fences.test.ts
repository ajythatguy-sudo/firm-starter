import fs from 'node:fs'
import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getAccountById: vi.fn(),
  getUserById: vi.fn(),
  consumeResetEligibilityAndReactivate: vi.fn(),
  createPayment: vi.fn(),
  getActivationInvoiceByEvalAccount: vi.fn(),
  createInstasettleOrder: vi.fn(),
  setAuthnetTransId: vi.fn(),
  getInstasettleOrderById: vi.fn(),
  createActivationInvoice: vi.fn(),
  updateAccount: vi.fn(),
  acquireUserProvisioningLock: vi.fn(),
  releaseUserProvisioningLock: vi.fn(),
  getLatestAccountAgreement: vi.fn(),
  insertAccountAgreement: vi.fn(),
  activateAccountFromAgreement: vi.fn(),
  rateLimit: vi.fn(),
  chargeCooldownActive: vi.fn(),
  recordChargeDecline: vi.fn(),
  claimChargeDup: vi.fn(),
  releaseChargeDup: vi.fn(),
  chargeBudgetGuard: vi.fn(),
  recordChargeDeclineGlobal: vi.fn(),
  chargeWithNonce: vi.fn(),
  completeActivationFee: vi.fn(),
  getTradeseaReleaseDecision: vi.fn(),
  sqlQuery: vi.fn(),
  buildAgreementRules: vi.fn(),
  renderAgreementText: vi.fn(),
  signatureMatchesHolder: vi.fn(),
  cacheInvalidate: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getAccountById: mocks.getAccountById,
  getUserById: mocks.getUserById,
  consumeResetEligibilityAndReactivate: mocks.consumeResetEligibilityAndReactivate,
  createPayment: mocks.createPayment,
  getActivationInvoiceByEvalAccount: mocks.getActivationInvoiceByEvalAccount,
  createInstasettleOrder: mocks.createInstasettleOrder,
  setAuthnetTransId: mocks.setAuthnetTransId,
  getInstasettleOrderById: mocks.getInstasettleOrderById,
  createActivationInvoice: mocks.createActivationInvoice,
  updateAccount: mocks.updateAccount,
  acquireUserProvisioningLock: mocks.acquireUserProvisioningLock,
  releaseUserProvisioningLock: mocks.releaseUserProvisioningLock,
  getLatestAccountAgreement: mocks.getLatestAccountAgreement,
  insertAccountAgreement: mocks.insertAccountAgreement,
  activateAccountFromAgreement: mocks.activateAccountFromAgreement,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  chargeCooldownActive: mocks.chargeCooldownActive,
  recordChargeDecline: mocks.recordChargeDecline,
  claimChargeDup: mocks.claimChargeDup,
  releaseChargeDup: mocks.releaseChargeDup,
}))
vi.mock('@/lib/charge-budget', () => ({
  chargeBudgetGuard: mocks.chargeBudgetGuard,
  recordChargeDeclineGlobal: mocks.recordChargeDeclineGlobal,
}))
vi.mock('@/lib/authnet', () => ({ chargeWithNonce: mocks.chargeWithNonce }))
vi.mock('@/lib/order-completion', () => ({
  completeActivationFee: mocks.completeActivationFee,
}))
vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/tradesea-release-policy', () => ({
  getTradeseaReleaseDecision: mocks.getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED: {
    error: 'TradeSea is Coming Soon. Customer purchasing is not available yet.',
    code: 'tradesea_customer_purchase_disabled',
  },
}))
vi.mock('@/lib/accountAgreement', () => ({
  buildAgreementRules: mocks.buildAgreementRules,
  renderAgreementText: mocks.renderAgreementText,
  signatureMatchesHolder: mocks.signatureMatchesHolder,
  AGREEMENT_VERSION: 'test-v1',
}))
vi.mock('@/lib/cache', () => ({
  cache: { invalidate: mocks.cacheInvalidate },
}))

import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { POST as startReset } from '@/app/api/accounts/[accountId]/reset/start/route'
import { GET as getResetQuote } from '@/app/api/accounts/[accountId]/reset/quote/route'
import { POST as activate } from '@/app/api/activate/route'
import { POST as acceptAgreement } from '@/app/api/accounts/[accountId]/accept-agreement/route'

const root = path.join(__dirname, '../..')
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')

const USER_ID = 'user-1'
const TRADESEA_SENTINEL_ACCOUNT = {
  id: 'account-1',
  userId: USER_ID,
  provider: null,
  volumetricaAccountId: 'tradesea:red0001',
  externalAccountId: 'red0001',
  accountType: 'evaluation',
  accountSize: 50_000,
  accountStyle: 'track',
  billingStyle: 'activation',
  status: 'awaiting_activation',
  createdAt: '2026-07-01T00:00:00.000Z',
  resetEligibleUntil: '2026-08-01T00:00:00.000Z',
}

function request(
  pathname: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
): NextRequest {
  return new NextRequest(`https://pilot.test${pathname}`, {
    method,
    headers: {
      cookie: 'token=valid-token',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()

  mocks.verifyToken.mockReturnValue({ userId: USER_ID })
  mocks.getAccountById.mockResolvedValue(TRADESEA_SENTINEL_ACCOUNT)
  mocks.getTradeseaReleaseDecision.mockImplementation((capability: string) => ({
    allowed: false,
    capability,
    ceiling: 'coming_soon',
    reason: 'checked_in_permit_missing',
  }))
})

describe('customer money account-provider fences', () => {
  it('resolves legacy sentinels and fails closed on unknown/conflicting attribution', () => {
    expect(resolveStoredAccountProvider(TRADESEA_SENTINEL_ACCOUNT)).toEqual({
      kind: 'resolved',
      provider: 'tradesea',
      source: 'sentinel',
    })
    expect(resolveStoredAccountProvider({
      ...TRADESEA_SENTINEL_ACCOUNT,
      provider: 'volumetrica',
    })).toEqual({
      kind: 'invalid',
      reason: 'conflicting_provider_signals',
    })
    expect(resolveStoredAccountProvider({
      ...TRADESEA_SENTINEL_ACCOUNT,
      provider: 'invented-provider',
      volumetricaAccountId: 'vol-1',
      externalAccountId: null,
    })).toEqual({
      kind: 'invalid',
      reason: 'unknown_provider',
    })
    expect(resolveStoredAccountProvider({
      provider: 'volumetrica',
      volumetricaAccountId: 'vol-legacy-1',
      externalAccountId: 'provider-plane-account-1',
    })).toEqual({
      kind: 'invalid',
      reason: 'external_id_on_volumetrica',
    })
    expect(resolveStoredAccountProvider({
      provider: null,
      volumetricaAccountId: 'vol-legacy-1',
      externalAccountId: null,
    })).toEqual({
      kind: 'resolved',
      provider: 'volumetrica',
      source: 'legacy_default',
    })
    expect(resolveStoredAccountProvider({
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:',
      externalAccountId: null,
    })).toEqual({
      kind: 'invalid',
      reason: 'empty_provider_sentinel',
    })
    expect(resolveStoredAccountProvider({
      provider: 'tradesea',
      volumetricaAccountId: 'tradesea:PFM-A',
      externalAccountId: 'PFM-B',
    })).toEqual({
      kind: 'invalid',
      reason: 'sentinel_external_id_mismatch',
    })
    expect(resolveStoredAccountProvider({
      provider: null,
      volumetricaAccountId: ' TradeSea:PFM-A ',
      externalAccountId: ' pfm-a ',
    })).toEqual({
      kind: 'resolved',
      provider: 'tradesea',
      source: 'sentinel',
    })
  })

  it('blocks a sentinel TradeSea reset before limiter, body, schema, charge, or vendor work', async () => {
    const req = request(
      '/api/accounts/account-1/reset/start',
      'POST',
      { dataDescriptor: 'descriptor', dataValue: 'opaque-token' },
    )
    const jsonSpy = vi.spyOn(req, 'json')

    const response = await startReset(req, { params: { accountId: 'account-1' } })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_customer_purchase_disabled',
    })
    expect(mocks.getTradeseaReleaseDecision).toHaveBeenCalledWith('reset_purchase')
    expect(mocks.rateLimit).not.toHaveBeenCalled()
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.chargeWithNonce).not.toHaveBeenCalled()
    expect(mocks.consumeResetEligibilityAndReactivate).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('returns a sentinel TradeSea reset as ineligible without schema mutation', async () => {
    const response = await getResetQuote(
      request('/api/accounts/account-1/reset/quote', 'GET'),
      { params: { accountId: 'account-1' } },
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      eligible: false,
      provider: 'tradesea',
      code: 'tradesea_paid_reset_unavailable',
    })
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
  })

  it('blocks sentinel TradeSea activation before limiter, schema, invoice, order, or charge work', async () => {
    const response = await activate(request('/api/activate', 'POST', {
      evalAccountId: TRADESEA_SENTINEL_ACCOUNT.id,
      dataDescriptor: 'descriptor',
      dataValue: 'opaque-token',
    }))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_customer_purchase_disabled',
    })
    expect(mocks.rateLimit).not.toHaveBeenCalled()
    expect(mocks.getUserById).not.toHaveBeenCalled()
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.getActivationInvoiceByEvalAccount).not.toHaveBeenCalled()
    expect(mocks.createInstasettleOrder).not.toHaveBeenCalled()
    expect(mocks.chargeWithNonce).not.toHaveBeenCalled()
    expect(mocks.completeActivationFee).not.toHaveBeenCalled()
  })

  it('rejects conflicting reset attribution before customer-money side effects', async () => {
    mocks.getAccountById.mockResolvedValue({
      ...TRADESEA_SENTINEL_ACCOUNT,
      provider: 'volumetrica',
    })

    const response = await startReset(
      request('/api/accounts/account-1/reset/start', 'POST', {
        dataDescriptor: 'descriptor',
        dataValue: 'opaque-token',
      }),
      { params: { accountId: 'account-1' } },
    )

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'account_provider_attribution_invalid',
    })
    expect(mocks.rateLimit).not.toHaveBeenCalled()
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.chargeWithNonce).not.toHaveBeenCalled()
  })

  it('refuses agreement activation for corrupt provider attribution', async () => {
    mocks.getUserById.mockResolvedValue({
      id: USER_ID,
      name: 'Test',
      surname: 'Trader',
    })
    mocks.getAccountById.mockResolvedValue({
      ...TRADESEA_SENTINEL_ACCOUNT,
      provider: 'volumetrica',
      status: 'awaiting_agreement',
    })

    const response = await acceptAgreement(
      request('/api/accounts/account-1/accept-agreement', 'POST', {
        agree: true,
        signatureName: 'Test Trader',
      }),
      { params: { accountId: 'account-1' } },
    )

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      code: 'account_provider_attribution_invalid',
    })
    expect(mocks.getLatestAccountAgreement).not.toHaveBeenCalled()
    expect(mocks.insertAccountAgreement).not.toHaveBeenCalled()
    expect(mocks.activateAccountFromAgreement).not.toHaveBeenCalled()
  })

  it('orders strict attribution ahead of every scoped money/vendor mutation', () => {
    const reset = read('src/app/api/accounts/[accountId]/reset/start/route.ts')
    const resetResolution = reset.indexOf(
      'const providerResolution = resolveStoredAccountProvider(account)',
    )
    expect(resetResolution).toBeGreaterThan(reset.indexOf('account.userId !== payload.userId'))
    for (const operation of [
      'await rateLimit(',
      'await request.json()',
      'await ensureSchema()',
      'await chargeWithNonce({',
      'await volumetrica.resetTradingAccount(',
      'await consumeResetEligibilityAndReactivate(',
    ]) {
      expect(resetResolution).toBeLessThan(reset.indexOf(operation))
    }
    expect(reset).toContain("const isTradeseaReset = accountProvider === 'tradesea'")
    expect(reset).toContain("const isWcReset = accountProvider === 'wealthcharts'")

    const quote = read('src/app/api/accounts/[accountId]/reset/quote/route.ts')
    const quoteResolution = quote.indexOf(
      'const providerResolution = resolveStoredAccountProvider(account)',
    )
    expect(quoteResolution).toBeGreaterThan(quote.indexOf('account.userId !== payload.userId'))
    expect(quoteResolution).toBeLessThan(quote.indexOf('await ensureSchema()'))

    const activation = read('src/app/api/activate/route.ts')
    const activationResolution = activation.indexOf(
      'const providerResolution = resolveStoredAccountProvider(evalAccount)',
    )
    for (const operation of [
      'await rateLimit(',
      'await ensureSchema()',
      'await getActivationInvoiceByEvalAccount(',
      'await createInstasettleOrder({',
      'await chargeWithNonce({',
      'await completeActivationFee(order)',
    ]) {
      expect(activationResolution).toBeLessThan(activation.indexOf(operation))
    }

    const completion = read('src/lib/order-completion.ts')
    const completionStart = completion.indexOf('export async function completeActivationFee(')
    const completionEnd = completion.indexOf(
      '// ============================================\n// PARTIAL-ORDER REPAIR',
      completionStart,
    )
    const activationCompletion = completion.slice(completionStart, completionEnd)
    const completionResolution = activationCompletion.indexOf(
      'const providerResolution = resolveStoredAccountProvider(evalAccount)',
    )
    for (const operation of [
      'await sql.query(',
      'await updateInstasettleOrderStatus(',
      'await updateActivationInvoice(',
      'await createPayment({',
      'await enqueuePaidActivationFundedTask({',
    ]) {
      expect(completionResolution).toBeLessThan(
        activationCompletion.indexOf(operation),
      )
    }
    expect(activationCompletion).not.toContain('grantTradeseaAccount')
    expect(activationCompletion).not.toContain(
      "status: 'provisioning'",
    )
    expect(activationCompletion).toContain(
      'await enqueuePaidActivationFundedTask({',
    )

    const purchaseStart = completion.indexOf(
      'export async function completeTradeseaPurchase(',
    )
    const purchaseEnd = completion.indexOf(
      '// ============================================\n// MULTI-CART TRADESEA COMPLETION',
      purchaseStart,
    )
    const purchaseCompletion = completion.slice(purchaseStart, purchaseEnd)
    expect(purchaseCompletion).toContain(
      'const accountStyle = volumetrica.normalizeAccountStyle(order.accountStyle)',
    )
    expect(purchaseCompletion).toContain('billingStyle: order.billingStyle as')
    expect(purchaseCompletion).toContain('accountStyle,')

    const autoActivate = read('src/lib/auto-activate.ts')
    const autoStart = autoActivate.indexOf('export async function handleEvaluationPassed(')
    const autoEnd = autoActivate.indexOf(
      '// ============================================\n// FAILURE HANDLER',
      autoStart,
    )
    const auto = autoActivate.slice(autoStart, autoEnd)
    const autoResolution = auto.indexOf(
      'const providerResolution = resolveStoredAccountProvider(evalAccount)',
    )
    expect(autoResolution).toBeGreaterThan(-1)
    expect(autoResolution).toBeLessThan(auto.indexOf('await volumetrica.getAccount('))
    expect(auto).toContain("if (evalProvider === 'tradesea')")
    expect(auto).toContain("if (evalProvider === 'wealthcharts')")
    expect(auto).not.toContain("(evalAccount.provider || 'volumetrica')")
    expect(auto.match(/await releaseProvisioningLock\(localAccountId\)/g))
      .toHaveLength(3)

    const provisioning = read('src/app/api/cron/process-provisioning/route.ts')
    const provisioningStart = provisioning.indexOf(
      'async function processActivationFunded(',
    )
    const provisioningEnd = provisioning.indexOf(
      '/**\n * Process auto-activation',
      provisioningStart,
    )
    const activationWorker = provisioning.slice(provisioningStart, provisioningEnd)
    const workerResolution = activationWorker.indexOf(
      'const providerResolution = resolveStoredAccountProvider(evalAccount)',
    )
    expect(workerResolution).toBeGreaterThan(-1)
    expect(workerResolution).toBeLessThan(
      activationWorker.indexOf('acquireUserProvisioningLock(userId)'),
    )
    expect(workerResolution).toBeLessThan(
      activationWorker.indexOf('grantTradeseaAccount({'),
    )
    expect(workerResolution).toBeLessThan(
      activationWorker.indexOf('volumetrica.createTradingAccount('),
    )
    expect(activationWorker).toContain(
      "if (evalProvider === 'volumetrica' && !volumetricaUserId)",
    )
    expect(activationWorker).not.toContain(
      "(evalAccount.provider || 'volumetrica')",
    )

    const agreement = read(
      'src/app/api/accounts/[accountId]/accept-agreement/route.ts',
    )
    const postStart = agreement.indexOf('export async function POST(')
    const getStart = agreement.indexOf('export async function GET(')
    const agreementPost = agreement.slice(postStart, getStart)
    const agreementResolution = agreementPost.indexOf(
      'const providerResolution = resolveStoredAccountProvider(account)',
    )
    expect(agreementResolution).toBeGreaterThan(-1)
    expect(agreementResolution).toBeLessThan(
      agreementPost.indexOf('await insertAccountAgreement({'),
    )
    expect(agreementResolution).toBeLessThan(
      agreementPost.indexOf('await activateAccountFromAgreement(account.id)'),
    )
    expect(agreementPost).toContain('provider: accountProvider')
    expect(agreement).not.toContain('function isTradeseaAccount(')
  })
})
