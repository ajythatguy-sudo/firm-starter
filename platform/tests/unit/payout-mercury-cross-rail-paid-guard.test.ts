import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.BOT_DATABASE_URL = 'postgres://bot:test@localhost/test'
  process.env.DISCORD_BOT_INTERNAL_URL = 'https://bot.internal.test'
  process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
  return {
    botQuery: vi.fn(),
    webSqlQuery: vi.fn(),
    ensureSchema: vi.fn(),
    assertPayoutMoneyAuthoritySchemaReady: vi.fn(),
    getUserById: vi.fn(),
    getPayoutDispatchPaymentAmounts: vi.fn(),
    markCommissionsAsPaidForPayout: vi.fn(),
    logClaudeEvent: vi.fn(),
    sendPayoutPaidEmail: vi.fn(),
    sendAffiliateAutoPayoutSentEmail: vi.fn(),
    claimStageEmail: vi.fn(),
    recordPayoutTransition: vi.fn(),
    syncDiscordRoleForUser: vi.fn(),
    ensureTradeseaPaidCycleAnchorReset: vi.fn(),
    retryPendingTradeseaPaidCycleAnchorResets: vi.fn(),
    ensureWealthchartsPaidRiskReset: vi.fn(),
    retryPendingWealthchartsPaidRiskResets: vi.fn(),
    waitUntil: vi.fn(),
    fetch: vi.fn(),
  }
})

vi.mock('pg', () => ({
  Pool: class {
    query(statement: string, params?: unknown[]) {
      return mocks.botQuery(statement, params)
    }
  },
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.webSqlQuery },
}))
vi.mock('@/lib/cron-auth', () => ({ verifyCronAuth: vi.fn(() => true) }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  assertPayoutMoneyAuthoritySchemaReady:
    mocks.assertPayoutMoneyAuthoritySchemaReady,
  getUserById: mocks.getUserById,
  getPayoutDispatchPaymentAmounts: mocks.getPayoutDispatchPaymentAmounts,
  markCommissionsAsPaidForPayout: mocks.markCommissionsAsPaidForPayout,
}))
vi.mock('@/lib/claude-events', () => ({ logClaudeEvent: mocks.logClaudeEvent }))
vi.mock('@/lib/email', () => ({
  sendPayoutPaidEmail: mocks.sendPayoutPaidEmail,
  sendAffiliateAutoPayoutSentEmail: mocks.sendAffiliateAutoPayoutSentEmail,
}))
vi.mock('@/lib/payoutEvents', () => ({
  claimStageEmail: mocks.claimStageEmail,
  recordPayoutTransition: mocks.recordPayoutTransition,
}))
vi.mock('@/lib/discord', () => ({
  syncDiscordRoleForUser: mocks.syncDiscordRoleForUser,
  isDiscordConfigured: vi.fn(() => false),
}))
vi.mock('@/lib/tradesea-payout-cycle-reset', () => ({
  ensureTradeseaPaidCycleAnchorReset: mocks.ensureTradeseaPaidCycleAnchorReset,
  retryPendingTradeseaPaidCycleAnchorResets:
    mocks.retryPendingTradeseaPaidCycleAnchorResets,
}))
vi.mock('@/lib/wealthcharts-payout-risk-reset', () => ({
  ensureWealthchartsPaidRiskReset: mocks.ensureWealthchartsPaidRiskReset,
  retryPendingWealthchartsPaidRiskResets:
    mocks.retryPendingWealthchartsPaidRiskResets,
}))
vi.mock('@vercel/functions', () => ({ waitUntil: mocks.waitUntil }))

import { GET } from '@/app/api/cron/poll-mercury-sends/route'
import { getPayoutsToPoll } from '../../services/discord-bot/src/db'

const EXPECTED_MERCURY_METHODS = "'ach', 'wire', 'international_wire'"

describe('Mercury cross-rail paid guards', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    process.env.DISCORD_BOT_INTERNAL_URL = 'https://bot.internal.test'
    process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
    mocks.botQuery.mockResolvedValue({ rows: [] })
    mocks.webSqlQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    mocks.ensureSchema.mockResolvedValue(undefined)
    mocks.assertPayoutMoneyAuthoritySchemaReady.mockResolvedValue(undefined)
    mocks.retryPendingTradeseaPaidCycleAnchorResets.mockResolvedValue({
      attempted: 0,
    })
    mocks.retryPendingWealthchartsPaidRiskResets.mockResolvedValue({
      attempted: 0,
    })
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        outcomes: [{
          payoutRequestId: 'payout-wise-mixed',
          mercuryRequestId: 'mercury-request-stale',
          executionAttemptId: 'mercury-attempt-stale',
          status: 'approved',
        }],
      }),
    })
    vi.stubGlobal('fetch', mocks.fetch)
  })

  it('selects only exact Mercury payment methods for bot polling', async () => {
    await getPayoutsToPoll(25)

    const statement = String(mocks.botQuery.mock.calls[0][0])
    expect(statement).toContain(
      "LOWER(BTRIM(COALESCE(pr.payment_method, ''))) IN (",
    )
    expect(statement).toContain(EXPECTED_MERCURY_METHODS)
    const methodFence = statement.match(
      /LOWER\(BTRIM\(COALESCE\(pr\.payment_method, ''\)\)\) IN \(([^)]+)\)/,
    )
    expect(methodFence?.[1]).not.toContain('wise')
  })

  it('rechecks the exact Mercury rail inside the authoritative paid CAS', async () => {
    const response = await GET({} as any)
    expect(response.status).toBe(200)

    const paidMutation = mocks.webSqlQuery.mock.calls.find(([statement]) => {
      const query = String(statement)
      return query.includes('UPDATE payout_requests AS pr')
        && query.includes("status = 'paid'")
    })
    expect(paidMutation).toBeDefined()

    const statement = String(paidMutation?.[0])
    expect(statement).toContain(
      "LOWER(BTRIM(COALESCE(payment_method, ''))) IN (",
    )
    expect(statement).toContain(EXPECTED_MERCURY_METHODS)
    for (const wiseArtifact of [
      'wise_recipient_id',
      'wise_quote_id',
      'wise_transfer_id',
      'wise_execution_attempt_id',
      'wise_send_status',
      'wise_send_proposed_at',
      'wise_last_polled_at',
      'wise_send_terminal_at',
      'wise_send_failure_reason',
    ]) {
      expect(statement).toContain(`AND ${wiseArtifact} IS NULL`)
      expect(statement.indexOf(`AND ${wiseArtifact} IS NULL`))
        .toBeLessThan(statement.indexOf('FOR UPDATE'))
    }
    expect(statement.indexOf('LOWER(BTRIM(COALESCE(payment_method'))
      .toBeLessThan(statement.indexOf('FOR UPDATE'))
    expect(paidMutation?.[1]).toEqual([
      'payout-wise-mixed',
      'mercury-request-stale',
      'mercury-attempt-stale',
    ])
  })
})
