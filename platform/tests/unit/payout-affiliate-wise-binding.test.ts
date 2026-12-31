import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.AFFILIATE_PAYOUT_DISPATCH_ENABLED = 'true'
  process.env.DISCORD_BOT_INTERNAL_SECRET = 'bot-secret'
  process.env.MAIN_APP_BASE_URL = 'https://main.example.test'
  process.env.WISE_PROFILE_ID = 'profile-1'
  return {
    assertReady: vi.fn(),
    getCachedWiseRecipient: vi.fn(),
    cacheWiseRecipient: vi.fn(),
    logBotEvent: vi.fn(),
    createQuote: vi.fn(),
    createEmailRecipient: vi.fn(),
    createTransfer: vi.fn(),
    fundTransfer: vi.fn(),
    getTransferStatus: vi.fn(),
  }
})

vi.mock('../../services/discord-bot/src/db', () => ({
  assertPayoutMoneyAuthoritySchemaReady: mocks.assertReady,
  getCachedWiseRecipient: mocks.getCachedWiseRecipient,
  cacheWiseRecipient: mocks.cacheWiseRecipient,
  logBotEvent: mocks.logBotEvent,
  ProviderAuditPersistenceError: class ProviderAuditPersistenceError extends Error {
    phase = 'after_provider'
    rail = 'wise'
  },
}))

vi.mock('../../services/discord-bot/src/wise', () => ({
  createQuote: mocks.createQuote,
  createEmailRecipient: mocks.createEmailRecipient,
  createTransfer: mocks.createTransfer,
  fundTransfer: mocks.fundTransfer,
  getTransferStatus: mocks.getTransferStatus,
  isPaidWiseStatus: (status: string) => status === 'outgoing_payment_sent',
  isTerminalWiseStatus: (status: string) => status === 'outgoing_payment_sent',
  isWiseWriteConfigured: () => true,
  PER_AFFILIATE_PAYOUT_CAP_USD: 7_500,
  WiseWriteError: class WiseWriteError extends Error {
    statusCode = 500
  },
}))

import {
  executeAffiliateWisePayout,
  handleIncomingAffiliateWisePayout,
  type IncomingAffiliateWisePayoutPayload,
} from '../../services/discord-bot/src/affiliate-wise-payout'

const input: IncomingAffiliateWisePayoutPayload = {
  affiliatePayoutId: 'affiliate-payout-1',
  affiliateUserId: 'affiliate-user-1',
  userEmail: 'affiliate@example.test',
  userName: 'Affiliate User',
  amountUsd: 100,
  accountHolderName: 'Affiliate User',
  wiseEmail: 'affiliate@example.test',
  wiseCurrency: 'EUR',
}

describe('affiliate Wise transfer binding before funding', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    mocks.assertReady.mockResolvedValue(undefined)
    mocks.getCachedWiseRecipient.mockResolvedValue({ wise_recipient_id: 'recipient-1' })
    mocks.createQuote.mockResolvedValue({ id: 'quote-1' })
    mocks.createTransfer.mockResolvedValue({ id: 'transfer-1' })
    mocks.fundTransfer.mockResolvedValue({ scaChallenged: true })
    mocks.logBotEvent.mockResolvedValue(undefined)
  })

  it('does not fund when the main app does not acknowledge the exact transfer binding', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: false }), { status: 409 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await executeAffiliateWisePayout(input)

    expect(mocks.fundTransfer).not.toHaveBeenCalled()
    const callbackBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    expect(callbackBody).toMatchObject({
      affiliatePayoutId: input.affiliatePayoutId,
      wiseTransferId: 'transfer-1',
      executionAttemptId: input.affiliatePayoutId,
      stage: 'transfer_created',
    })
  })

  it('funds only after an exact typed acknowledgement', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        binding: {
          affiliatePayoutId: input.affiliatePayoutId,
          wiseTransferId: 'transfer-1',
          executionAttemptId: input.affiliatePayoutId,
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await executeAffiliateWisePayout(input)

    expect(mocks.fundTransfer).toHaveBeenCalledTimes(1)
    expect(mocks.fundTransfer).toHaveBeenCalledWith(expect.objectContaining({
      transferId: 'transfer-1',
      payoutRequestId: input.affiliatePayoutId,
      moneyRecordKind: 'affiliate_payout',
    }))
  })

  it('recovers a lost binding acknowledgement by retrying the exact idempotent binding', async () => {
    const acknowledgement = {
      ok: true,
      binding: {
        affiliatePayoutId: input.affiliatePayoutId,
        wiseTransferId: 'transfer-1',
        executionAttemptId: input.affiliatePayoutId,
      },
    }
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('callback response lost'))
      .mockResolvedValueOnce(new Response(JSON.stringify(acknowledgement), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await executeAffiliateWisePayout(input)

    expect(mocks.fundTransfer).toHaveBeenCalledTimes(1)
    const firstBinding = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    const retryBinding = JSON.parse(String(fetchMock.mock.calls[1][1]?.body))
    expect(retryBinding).toEqual(firstBinding)
    expect(retryBinding).toMatchObject({
      affiliatePayoutId: input.affiliatePayoutId,
      wiseTransferId: 'transfer-1',
      executionAttemptId: input.affiliatePayoutId,
    })
  })

  it('rejects deterministic invalid input before accepting a provider boundary', async () => {
    const result = await handleIncomingAffiliateWisePayout({
      ...input,
      amountUsd: 0,
    })

    expect(result).toMatchObject({ ok: false, providerBoundary: 'not_entered' })
    expect(mocks.createQuote).not.toHaveBeenCalled()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
    expect(mocks.fundTransfer).not.toHaveBeenCalled()
  })
})
