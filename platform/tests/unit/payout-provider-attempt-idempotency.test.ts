import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.MERCURY_WRITE_API_TOKEN = 'mercury-test-token'
  process.env.MERCURY_PAYOUT_ACCOUNT_ID = 'mercury-account-1'
  process.env.WISE_API_TOKEN = 'wise-test-token'
  return {
    assertPayoutMoneyAuthoritySchemaReady: vi.fn(),
    insertMercuryAudit: vi.fn(),
    insertWiseAudit: vi.fn(),
    fetch: vi.fn(),
  }
})

vi.mock('../../services/discord-bot/src/db', () => ({
  assertPayoutMoneyAuthoritySchemaReady: mocks.assertPayoutMoneyAuthoritySchemaReady,
  insertMercuryAudit: mocks.insertMercuryAudit,
  insertWiseAudit: mocks.insertWiseAudit,
  providerDiagnosticCode: () => null,
  redactProviderAuditPayload: () => ({}),
}))

import { requestSendMoney } from '../../services/discord-bot/src/mercury'
import { createTransfer } from '../../services/discord-bot/src/wise'

describe('provider idempotency is scoped to one payout execution attempt', () => {
  beforeEach(() => {
    mocks.fetch.mockReset().mockImplementation(async (url: string) => {
      if (String(url).includes('mercury.com')) {
        return new Response(JSON.stringify({ id: 'mercury-request-1', status: 'pendingApproval' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ id: 'wise-transfer-1', status: 'incoming_payment_waiting' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.assertPayoutMoneyAuthoritySchemaReady.mockReset().mockResolvedValue(undefined)
    mocks.insertMercuryAudit.mockReset().mockResolvedValue(undefined)
    mocks.insertWiseAudit.mockReset().mockResolvedValue(undefined)
  })

  it('uses the exact Mercury attempt token and changes it for a reconciled retry', async () => {
    const send = (idempotencyKey: string) => requestSendMoney({
      recipientId: 'recipient-1',
      amount: 100,
      paymentMethod: 'ach',
      payoutRequestId: 'payout-1',
      idempotencyKey,
      initiatedVia: 'test',
    })

    await send('attempt-a')
    await send('attempt-a')
    await send('attempt-b')

    const keys = mocks.fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).idempotencyKey)
    expect(keys).toEqual(['attempt-a', 'attempt-a', 'attempt-b'])
  })

  it('derives a stable Wise UUID per attempt and a different UUID for a retry', async () => {
    const create = (idempotencyKey: string) => createTransfer({
      recipientId: '12345',
      quoteId: '8fa9be20-ba43-4b15-abbb-9424e1481050',
      payoutRequestId: 'payout-1',
      idempotencyKey,
      initiatedVia: 'test',
    })

    await create('attempt-a')
    await create('attempt-a')
    await create('attempt-b')

    const keys = mocks.fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).customerTransactionId)
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[0])
  })

  it('accepts Wise 409 only when it returns the existing transfer identity', async () => {
    mocks.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({
        id: 'wise-transfer-existing',
        status: 'incoming_payment_waiting',
      }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }),
    )

    await expect(createTransfer({
      recipientId: '12345',
      quoteId: '8fa9be20-ba43-4b15-abbb-9424e1481050',
      payoutRequestId: 'payout-1',
      idempotencyKey: 'attempt-a',
      initiatedVia: 'recovery-test',
    })).resolves.toMatchObject({
      id: 'wise-transfer-existing',
      status: 'incoming_payment_waiting',
    })
  })
})
