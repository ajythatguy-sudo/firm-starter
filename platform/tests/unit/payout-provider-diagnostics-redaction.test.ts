import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.BOT_DATABASE_URL = 'postgres://bot:test@localhost/test'
  process.env.MERCURY_WRITE_API_TOKEN = 'mercury-super-secret-token-value'
  process.env.MERCURY_PAYOUT_ACCOUNT_ID = 'mercury-account-1'
  process.env.WISE_API_TOKEN = 'wise-super-secret-token-value'
  process.env.WISE_PROFILE_ID = '12345'
  process.env.WISE_PRIVATE_KEY = 'unused-for-quote'
  return {
    assertReady: vi.fn(),
    insertMercuryAudit: vi.fn(),
    insertWiseAudit: vi.fn(),
  }
})

vi.mock('../../services/discord-bot/src/db', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/discord-bot/src/db')>()
  return {
    ...actual,
    assertPayoutMoneyAuthoritySchemaReady: mocks.assertReady,
    insertMercuryAudit: mocks.insertMercuryAudit,
    insertWiseAudit: mocks.insertWiseAudit,
  }
})

import {
  MercuryWriteError,
  requestSendMoney,
} from '../../services/discord-bot/src/mercury'
import {
  WiseWriteError,
  createQuote,
} from '../../services/discord-bot/src/wise'

const rawProviderBody = {
  message: 'payment failed for jane@example.test at 1 Main Street',
  account_number: '123456789012',
  iban: 'GB82WEST12345698765432',
  echoedToken: 'provider-response-secret',
}

describe('provider diagnostics never expose secrets or raw PII', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    mocks.assertReady.mockResolvedValue(undefined)
    mocks.insertMercuryAudit.mockResolvedValue(undefined)
    mocks.insertWiseAudit.mockResolvedValue(undefined)
  })

  it('returns sanitized Mercury/Wise errors and emits status-only diagnostics', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(rawProviderBody), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(rawProviderBody), { status: 500 })))

    const mercury = await requestSendMoney({
      recipientId: 'recipient-1',
      amount: 100,
      paymentMethod: 'ach',
      payoutRequestId: 'affiliate-payout-1',
      kind: 'affiliate',
      initiatedVia: 'test',
    }).catch(error => error)
    const wise = await createQuote({
      sourceCurrency: 'USD',
      targetCurrency: 'EUR',
      sourceAmount: 100,
      payoutRequestId: 'affiliate-payout-2',
      initiatedVia: 'test',
      moneyRecordKind: 'affiliate_payout',
    }).catch(error => error)

    expect(mercury).toBeInstanceOf(MercuryWriteError)
    expect(wise).toBeInstanceOf(WiseWriteError)
    const diagnosticText = [
      mercury.message,
      wise.message,
      ...errorSpy.mock.calls.flat().map(value => String(value)),
    ].join('\n')
    for (const forbidden of [
      'mercury-super-secret', 'wise-super-secret',
      'jane@example.test', 'Main Street', '123456789012',
      'GB82WEST12345698765432', 'provider-response-secret',
    ]) {
      expect(diagnosticText).not.toContain(forbidden)
    }
    expect(diagnosticText).toContain('HTTP 500')
  })

  it('keeps token fragments and raw response bodies out of provider source diagnostics', () => {
    for (const path of [
      'services/discord-bot/src/mercury.ts',
      'services/discord-bot/src/wise.ts',
      'services/discord-bot/src/affiliate-payout.ts',
      'services/discord-bot/src/affiliate-wise-payout.ts',
    ]) {
      const source = readFileSync(path, 'utf8')
      expect(source).not.toMatch(/TOKEN\.slice\s*\(/)
      expect(source).not.toContain('Token prefix:')
      expect(source).not.toContain('Response body:')
      expect(source).not.toMatch(/console\.error\([^)]*await\s+res\.text/s)
    }
  })
})
