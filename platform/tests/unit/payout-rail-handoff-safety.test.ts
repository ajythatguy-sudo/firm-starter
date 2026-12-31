import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  ensureSchema: vi.fn(),
  getPayoutRequestById: vi.fn(),
  getUserById: vi.fn(),
  getAccountById: vi.fn(),
  getAccountsByUserId: vi.fn(),
  userHasChargebackOrFraudFlag: vi.fn(),
  validatePendingPayoutDispatchCommand: vi.fn(),
  logClaudeEvent: vi.fn(),
  fetch: vi.fn(),
  loadBotConfig: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/auth', () => ({ verifyToken: vi.fn() }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady: mocks.ensureSchema,
  getPayoutRequestById: mocks.getPayoutRequestById,
  getUserById: mocks.getUserById,
  getAccountById: mocks.getAccountById,
  getAccountsByUserId: mocks.getAccountsByUserId,
  userHasChargebackOrFraudFlag: mocks.userHasChargebackOrFraudFlag,
  validatePendingPayoutDispatchCommand: mocks.validatePendingPayoutDispatchCommand,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/claude-config', () => ({ loadBotConfig: mocks.loadBotConfig }))
vi.mock('@/lib/accountRules', () => ({
  PAYOUT_RULES: { MAX_PAYOUT: 2_500 },
  accountTraderSharePct: () => 0.9,
  accountMaxPayoutGross: () => 2_500,
  accountMaxPayoutNet: () => 2_250,
  classifyGeneration: () => 3,
  LEGACY_MIGRATION_BONUS_ORDER_REF: 'legacy-migration-bonus',
}))
vi.mock('@/lib/funded-cap', () => ({
  evaluateFundedCap: () => ({ overCap: false, cap: 5, rank: 1 }),
  fundedCapRejectionReason: () => 'over cap',
}))
vi.mock('@/lib/test-payout', () => ({ isTestPayoutEmail: () => false }))
vi.mock('@/lib/kyc', () => ({ isIdenfyVerified: () => true }))
vi.mock('@/lib/payout-ai-pipeline', () => ({
  enforcePayoutDispatchGate: vi.fn().mockResolvedValue({ ok: true }),
}))

import { POST as proposeMercury } from '@/app/api/admin/payouts/[payoutId]/mercury-propose/route'
import { POST as proposeWise } from '@/app/api/admin/payouts/[payoutId]/wise-propose/route'

const account = {
  id: 'account-1',
  provider: 'volumetrica',
  accountSize: 50_000,
  accountStyle: 'track',
  createdAt: '2026-07-01T00:00:00.000Z',
  splitBasisAt: '2026-07-01T00:00:00.000Z',
  powerups: {},
}

const immutableDispatchCommand = {
  id: 41,
  payoutRequestId: 'payout-1',
  evalGeneration: 7,
  action: 'dispatch_payment',
  status: 'pending',
  paymentRail: 'mercury',
  executionAttemptId: '11111111-1111-4111-8111-111111111111',
  grossAmountCents: 100_000,
  netAmountCents: 90_000,
  traderShareBps: 9_000,
  paymentMethod: 'ach',
  destinationFingerprintSha256: 'd'.repeat(64),
  approvalEvidenceSha256: 'e'.repeat(64),
  paymentTermsSha256: 'f'.repeat(64),
}

function cronRequest(): any {
  return {
    headers: new Headers({
      Authorization: 'Bearer cron-secret',
      'x-payout-dispatch-command-id': '41',
      'x-payout-dispatch-attempt-id': '11111111-1111-4111-8111-111111111111',
    }),
    cookies: { get: () => undefined },
  }
}

function paymentDetailsFor(paymentMethod: string): string | undefined {
  return paymentMethod === 'wise'
    ? JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader',
        email: 'trader@example.com',
        country: 'GB',
        currency: 'USD',
      })
    : undefined
}

describe('web-to-bot payout handoff safety', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = 'cron-secret'
    process.env.DISCORD_BOT_INTERNAL_URL = 'https://bot.internal'
    process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
    mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [{ id: 'payout-1' }], rowCount: 1 })
    mocks.ensureSchema.mockReset().mockResolvedValue(undefined)
    mocks.getUserById.mockReset().mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      emailVerified: true,
      kycStatus: 'approved',
      kycProvider: 'idenfy',
      caseFrozenAt: null,
    })
    mocks.getAccountById.mockReset().mockResolvedValue(account)
    mocks.getAccountsByUserId.mockReset().mockResolvedValue([account])
    mocks.userHasChargebackOrFraudFlag.mockReset().mockResolvedValue({
      flagged: false,
      signals: [],
      reason: null,
    })
    mocks.validatePendingPayoutDispatchCommand.mockReset().mockImplementation(
      async (input: { paymentRail: string }) => ({
        ...immutableDispatchCommand,
        paymentRail: input.paymentRail,
        paymentMethod: input.paymentRail === 'wise' ? 'wise' : 'ach',
      }),
    )
    mocks.logClaudeEvent.mockReset().mockResolvedValue(undefined)
    mocks.fetch.mockReset()
    vi.stubGlobal('fetch', mocks.fetch)

    mocks.loadBotConfig.mockReset().mockReturnValue({
      botPolicy: {
        mercury_send_enabled: true,
        wise_send_enabled: true,
      },
    })
  })

  it.each([
    ['Mercury', proposeMercury],
    ['Wise', proposeWise],
  ])('permanently retires admin-cookie %s proposal authority before schema or data access', async (
    _label,
    handler,
  ) => {
    const response = await handler({
      headers: new Headers({ cookie: 'token=signed-admin-token' }),
      cookies: { get: () => ({ value: 'signed-admin-token' }) },
    } as any, { params: { payoutId: 'payout-1' } })

    expect(response.status).toBe(410)
    await expect(response.json()).resolves.toMatchObject({
      code: 'manual_payout_dispatch_retired',
    })
    expect(mocks.ensureSchema).not.toHaveBeenCalled()
    expect(mocks.getPayoutRequestById).not.toHaveBeenCalled()
    expect(mocks.validatePendingPayoutDispatchCommand).not.toHaveBeenCalled()
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Mercury', 'ach', 'mercury', proposeMercury],
    ['Wise', 'wise', 'wise', proposeWise],
  ])('requires the exact pending command and stable attempt for %s automatic dispatch', async (
    _label,
    paymentMethod,
    paymentRail,
    handler,
  ) => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      amount: 1_000,
      status: 'approved',
      approvalMode: 'automatic_release',
      paymentMethod,
      aiEvalDecision: 'APPROVE',
      aiEvalGeneration: 7,
    })
    mocks.validatePendingPayoutDispatchCommand.mockResolvedValue(false)

    const response = await handler(cronRequest(), {
      params: { payoutId: 'payout-1' },
    })

    expect(response.status).toBe(409)
    expect(mocks.validatePendingPayoutDispatchCommand).toHaveBeenCalledWith({
      commandId: 41,
      payoutRequestId: 'payout-1',
      evalGeneration: 7,
      paymentRail,
      executionAttemptId: '11111111-1111-4111-8111-111111111111',
    })
    expect(mocks.getAccountById).not.toHaveBeenCalled()
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Mercury', 'ach', proposeMercury],
    ['Wise', 'wise', proposeWise],
  ])('blocks %s handoff for TradeSea before claiming or calling the bot', async (
    _label,
    paymentMethod,
    handler,
  ) => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      provider: 'tradesea',
      amount: 1_000,
      status: 'approved',
      approvalMode: 'automatic_release',
      paymentMethod,
      aiEvalDecision: 'APPROVE',
    })
    mocks.getAccountById.mockResolvedValue({
      ...account,
      provider: 'tradesea',
    })

    const response = await handler(cronRequest(), { params: { payoutId: 'payout-1' } })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_payout_disabled',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Mercury', 'ach', proposeMercury],
    ['Wise', 'wise', proposeWise],
  ])('blocks snapshot/sentinel-only TradeSea attribution before %s handoff', async (
    _label,
    paymentMethod,
    handler,
  ) => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      provider: null,
      tradeDataSnapshot: { provider: 'tradesea', accountId: 'RED1001' },
      amount: 1_000,
      status: 'approved',
      paymentMethod,
      aiEvalDecision: 'APPROVE',
    })
    mocks.getAccountById.mockResolvedValue({
      ...account,
      provider: null,
      volumetricaAccountId: 'tradesea:RED1001',
      externalAccountId: 'RED1001',
    })

    const response = await handler(cronRequest(), { params: { payoutId: 'payout-1' } })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'tradesea_payout_disabled',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Mercury', 'ach', proposeMercury],
    ['Wise', 'wise', proposeWise],
  ])('refuses conflicted provider attribution before %s handoff', async (
    _label,
    paymentMethod,
    handler,
  ) => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      provider: 'volumetrica',
      tradeDataSnapshot: { provider: 'tradesea', accountId: 'RED1001' },
      amount: 1_000,
      status: 'approved',
      paymentMethod,
      aiEvalDecision: 'APPROVE',
    })

    const response = await handler(cronRequest(), { params: { payoutId: 'payout-1' } })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'payout_provider_unverified',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Mercury', 'ach', proposeMercury],
    ['Wise', 'wise', proposeWise],
  ])('fails closed before %s handoff when the account provider cannot be verified', async (
    _label,
    paymentMethod,
    handler,
  ) => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      provider: 'tradesea',
      amount: 1_000,
      status: 'approved',
      paymentMethod,
      aiEvalDecision: 'APPROVE',
    })
    mocks.getAccountById.mockResolvedValue(null)

    const response = await handler(cronRequest(), { params: { payoutId: 'payout-1' } })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      code: 'payout_provider_unverified',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['Mercury', 'ach', 'mercury_send_status', proposeMercury],
    ['Wise', 'wise', 'wise_send_status', proposeWise],
  ])('retains the %s in-flight claim when the bot response is lost', async (
    _label,
    paymentMethod,
    statusColumn,
    handler,
  ) => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      amount: 1_000,
      status: 'approved',
      approvalMode: 'automatic_release',
      paymentMethod,
      paymentDetails: paymentDetailsFor(paymentMethod),
      aiEvalDecision: 'APPROVE',
    })
    mocks.fetch.mockRejectedValue(new Error('response lost after accept'))

    const response = await handler(cronRequest(), { params: { payoutId: 'payout-1' } })
    expect(response.status).toBe(502)
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining('remains claimed'),
    })

    const statements = mocks.sqlQuery.mock.calls.map(([statement]) => String(statement))
    const claimStatement = statements.find(statement =>
      statement.includes(`SET ${statusColumn} = 'proposing_v2'`)
    )
    expect(claimStatement).toContain("ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(claimStatement).toContain('_execution_attempt_id = $2')
    expect(statements.some(statement =>
      statement.includes(`${statusColumn} = NULL`),
    )).toBe(false)
    expect(statements.at(-1)).toContain(`${statusColumn} = 'proposing_v2'`)
    expect(mocks.sqlQuery.mock.calls.at(-1)?.[1]?.[1]).toContain('Ambiguous bot handoff')
    const executionAttemptId = String(mocks.sqlQuery.mock.calls[0]?.[1]?.[1])
    expect(executionAttemptId).toBe('11111111-1111-4111-8111-111111111111')
    expect(mocks.sqlQuery.mock.calls.at(-1)?.[1]?.[2]).toBe(executionAttemptId)
    const [url, init] = mocks.fetch.mock.calls[0]
    expect(String(url)).toMatch(/payout-proposal-v2$/)
    expect(JSON.parse(String(init?.body))).toMatchObject({
      payoutRequestId: 'payout-1',
      executionClaimProtocol: 3,
      executionAttemptId,
      paymentTermsSha256: 'f'.repeat(64),
      approvalEvidenceSha256: 'e'.repeat(64),
    })
  })

  it.each([
    ['Mercury', 'ach', 'mercury_send_status', proposeMercury],
    ['Wise', 'wise', 'wise_send_status', proposeWise],
  ])('retains the %s in-flight claim on a post-handoff non-2xx', async (
    _label,
    paymentMethod,
    statusColumn,
    handler,
  ) => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      amount: 1_000,
      status: 'approved',
      approvalMode: 'automatic_release',
      paymentMethod,
      paymentDetails: paymentDetailsFor(paymentMethod),
      aiEvalDecision: 'APPROVE',
    })
    mocks.fetch.mockResolvedValue(new Response('proxy failure', { status: 502 }))

    const response = await handler(cronRequest(), { params: { payoutId: 'payout-1' } })
    expect(response.status).toBe(502)

    const statements = mocks.sqlQuery.mock.calls.map(([statement]) => String(statement))
    const claimStatement = statements.find(statement =>
      statement.includes(`SET ${statusColumn} = 'proposing_v2'`)
    )
    expect(claimStatement).toContain("ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(claimStatement).toContain('_execution_attempt_id = $2')
    expect(statements.some(statement => statement.includes(`${statusColumn} = NULL`))).toBe(false)
    expect(statements.at(-1)).toContain(`${statusColumn} = 'proposing_v2'`)
    expect(statements.at(-1)).toContain('_execution_attempt_id = $3')
  })

  it('refuses a mismatched Wise owner email before claiming or calling the bot', async () => {
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      amount: 1_000,
      status: 'approved',
      approvalMode: 'automatic_release',
      paymentMethod: 'wise',
      paymentDetails: JSON.stringify({
        type: 'wise',
        accountHolderName: 'Trader',
        email: 'other-user@example.com',
        country: 'GB',
        currency: 'USD',
      }),
      aiEvalDecision: 'APPROVE',
      aiEvalGeneration: 7,
    })

    const response = await proposeWise(cronRequest(), {
      params: { payoutId: 'payout-1' },
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'wise_email_mismatch',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('refuses an unverified matching Wise owner email before claiming or calling the bot', async () => {
    mocks.getUserById.mockResolvedValue({
      id: 'user-1',
      email: 'trader@example.com',
      emailVerified: false,
      kycStatus: 'approved',
      kycProvider: 'idenfy',
      caseFrozenAt: null,
    })
    mocks.getPayoutRequestById.mockResolvedValue({
      id: 'payout-1',
      userId: 'user-1',
      accountId: 'account-1',
      amount: 1_000,
      status: 'approved',
      approvalMode: 'automatic_release',
      paymentMethod: 'wise',
      paymentDetails: paymentDetailsFor('wise'),
      aiEvalDecision: 'APPROVE',
      aiEvalGeneration: 7,
    })

    const response = await proposeWise(cronRequest(), {
      params: { payoutId: 'payout-1' },
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      gate: 'wise_owner_email_unverified',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})
