import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getAffiliatePayoutById: vi.fn(),
  getAffiliatePaymentMethod: vi.fn(),
  getUserById: vi.fn(),
  assertReady: vi.fn(),
  decrypt: vi.fn(),
  logEvent: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.query },
}))

vi.mock('@/lib/db', () => ({
  assertPayoutMoneyAuthoritySchemaReady: mocks.assertReady,
  getAffiliatePayoutById: mocks.getAffiliatePayoutById,
  getAffiliatePaymentMethod: mocks.getAffiliatePaymentMethod,
  getUserById: mocks.getUserById,
}))

vi.mock('@/lib/affiliate-payment-crypto', () => ({
  decryptAffiliateField: mocks.decrypt,
}))

vi.mock('@/lib/claude-events', () => ({
  logClaudeEvent: mocks.logEvent,
}))

import { dispatchAffiliatePayoutToBot } from '@/lib/affiliate-payout-dispatch'

const payout = {
  id: 'affiliate-payout-ambiguous-handoff',
  affiliateUserId: 'affiliate-user-1',
  amount: 10_000,
  status: 'approved',
  payoutKind: 'cash',
  mercuryRequestId: null,
  mercurySendStatus: null,
  wiseTransferId: null,
  wiseSendStatus: null,
}

const user = {
  id: 'affiliate-user-1',
  email: 'affiliate@example.com',
  name: 'Affiliate User',
  caseFrozenAt: null,
}

const achMethod = {
  method: 'ach',
  accountHolderName: 'Affiliate User',
  routingNumber: '021000021',
  accountNumberEnc: 'encrypted-account',
  accountType: 'checking',
  addressLine1: '1 Main St',
  addressLine2: null,
  city: 'New York',
  state: 'NY',
  postalCode: '10001',
  country: 'US',
}

const wiseMethod = {
  method: 'wise',
  accountHolderName: 'Affiliate User',
  wiseEmail: 'affiliate@example.com',
  wiseCurrency: 'USD',
}

describe('affiliate provider handoff quarantine', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    process.env.AFFILIATE_PAYOUT_DISPATCH_ENABLED = 'true'
    process.env.DISCORD_BOT_INTERNAL_URL = 'https://bot.internal'
    process.env.DISCORD_BOT_INTERNAL_SECRET = 'test-secret'
    mocks.assertReady.mockResolvedValue(undefined)
    mocks.getAffiliatePayoutById.mockResolvedValue({ ...payout })
    mocks.getUserById.mockResolvedValue({ ...user })
    mocks.getAffiliatePaymentMethod.mockResolvedValue({ ...achMethod })
    mocks.decrypt.mockReturnValue('000123456789')
    mocks.query.mockResolvedValue({ rows: [{ id: payout.id }] })
    mocks.logEvent.mockResolvedValue(undefined)
  })

  it('keeps the Mercury proposing marker when the app-to-bot response is ambiguous', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout after request write')))

    const result = await dispatchAffiliatePayoutToBot(payout.id)

    expect(result).toMatchObject({ ok: false, status: 502 })
    expect(result.error).toContain('remains quarantined in proposing')
    expect(mocks.query).toHaveBeenCalledTimes(1)
    expect(String(mocks.query.mock.calls[0][0])).toContain("SET mercury_send_status = 'proposing'")
    expect(mocks.query.mock.calls.some(([statement]) =>
      String(statement).includes('SET mercury_send_status = NULL'),
    )).toBe(false)
  })

  it('keeps the Wise proposing marker when the app-to-bot response is ambiguous', async () => {
    mocks.getAffiliatePaymentMethod.mockResolvedValue({ ...wiseMethod })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection reset after write')))

    const result = await dispatchAffiliatePayoutToBot(payout.id)

    expect(result).toMatchObject({ ok: false, status: 502 })
    expect(result.error).toContain('remains quarantined in proposing')
    expect(mocks.query).toHaveBeenCalledTimes(1)
    expect(String(mocks.query.mock.calls[0][0])).toContain("SET wise_send_status = 'proposing'")
    expect(mocks.query.mock.calls.some(([statement]) =>
      String(statement).includes('SET wise_send_status = NULL'),
    )).toBe(false)
  })

  it('releases the claimed marker only on typed proof that the bot never entered the provider boundary', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({
        ok: false,
        providerBoundary: 'not_entered',
        reason: 'Mercury write token not configured on bot',
      }),
    }))

    const result = await dispatchAffiliatePayoutToBot(payout.id)

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: 'Mercury write token not configured on bot',
    })
    expect(mocks.query).toHaveBeenCalledTimes(2)
    const rollback = String(mocks.query.mock.calls[1][0])
    expect(rollback).toContain('SET mercury_send_status = NULL')
    expect(rollback).toContain("status = 'approved'")
    expect(rollback).toContain('mercury_request_id IS NULL')
    expect(rollback).toContain("mercury_send_status = 'proposing'")
  })

  it('does not trust an untyped HTTP rejection as proof that the provider boundary was not entered', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({ ok: false, reason: 'legacy bot rejection' }),
    }))

    const result = await dispatchAffiliatePayoutToBot(payout.id)

    expect(result).toMatchObject({ ok: false, status: 502 })
    expect(result.error).toContain('remains quarantined in proposing')
    expect(mocks.query).toHaveBeenCalledTimes(1)
  })

  it('keeps immediate-approved Mercury sends in the affiliate polling cohort', () => {
    const source = readFileSync(
      'src/app/api/cron/poll-mercury-sends/route.ts',
      'utf8',
    )
    expect(source).toContain(
      "WHERE mercury_send_status IN ('pendingApproval', 'approved')",
    )
    expect(source).toContain(
      "AND mercury_send_status IN ('pendingApproval', 'approved')",
    )
  })
})
