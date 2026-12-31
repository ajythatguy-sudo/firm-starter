import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue({ data: { id: 'email-1' }, error: null }),
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mocks.send }
  },
}))

let sendPayoutFraudDeniedEmail: typeof import('@/lib/email').sendPayoutFraudDeniedEmail

beforeAll(async () => {
  process.env.RESEND_API_KEY = 'test-key'
  ;({ sendPayoutFraudDeniedEmail } = await import('@/lib/email'))
})

beforeEach(() => {
  mocks.send.mockClear()
  mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null })
})

describe('confirmed-fraud payout denial email', () => {
  it.each([
    ['wealthcharts', 'WealthCharts', 'WC-123'],
    ['volumetrica', 'DeepCharts', 'RED01234'],
  ])('brands %s with the correct provider and unambiguous denial copy', async (provider, label, accountReference) => {
    const result = await sendPayoutFraudDeniedEmail({
      to: 'trader@example.com',
      name: 'Trader',
      amount: 1_000,
      provider,
      accountReference,
      payoutId: 'payout-123',
      generation: 3,
      customerMessage: 'Your payout request was denied after compliance review.',
    })

    expect(result.success).toBe(true)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    const message = mocks.send.mock.calls[0][0]
    const requestOptions = mocks.send.mock.calls[0][1]
    expect(message.subject).toContain(`Payout denied — ${label} account ${accountReference}`)
    expect(message.html).toContain('Payout denied.')
    expect(message.html).toContain(label)
    expect(message.html).toContain(accountReference)
    expect(message.html).not.toContain('Held for review.')
    expect(message.html).not.toMatch(/request again next cycle|clear-fraud-signal|user[_ -]?id/i)
    expect(requestOptions.headers.get('Idempotency-Key'))
      .toBe('payout-fraud-denied/payout-123/generation-3')
  })

  it('checks a failed provider response and retries once', async () => {
    mocks.send
      .mockResolvedValueOnce({ data: null, error: { message: 'temporary failure' } })
      .mockResolvedValueOnce({ data: { id: 'email-2' }, error: null })

    const result = await sendPayoutFraudDeniedEmail({
      to: 'trader@example.com',
      name: 'Trader',
      amount: 500,
      provider: 'wealthcharts',
      accountReference: 'WC-9',
      payoutId: 'payout-9',
      generation: 1,
      customerMessage: 'Your payout request was denied after compliance review.',
    })

    expect(result.success).toBe(true)
    expect(mocks.send).toHaveBeenCalledTimes(2)
    expect(mocks.send.mock.calls[0][1].headers.get('Idempotency-Key'))
      .toBe(mocks.send.mock.calls[1][1].headers.get('Idempotency-Key'))
  })

  it('uses a distinct provider idempotency key after an appeal creates a new decision generation', async () => {
    const base = {
      to: 'trader@example.com',
      name: 'Trader',
      amount: 750,
      provider: 'wealthcharts',
      accountReference: 'WC-10',
      payoutId: 'payout-10',
      customerMessage: 'Your payout request was denied after compliance review.',
    }
    await sendPayoutFraudDeniedEmail({ ...base, generation: 4 })
    await sendPayoutFraudDeniedEmail({ ...base, generation: 5 })

    expect(mocks.send.mock.calls[0][1].headers.get('Idempotency-Key'))
      .toBe('payout-fraud-denied/payout-10/generation-4')
    expect(mocks.send.mock.calls[1][1].headers.get('Idempotency-Key'))
      .toBe('payout-fraud-denied/payout-10/generation-5')
  })

  it('retains the legacy provider key for generation one during a rolling deployment', async () => {
    const base = {
      to: 'trader@example.com',
      name: 'Trader',
      amount: 750,
      provider: 'wealthcharts',
      accountReference: 'WC-11',
      payoutId: 'payout-11',
      customerMessage: 'Your payout request was denied after compliance review.',
    }
    await sendPayoutFraudDeniedEmail({ ...base, generation: 1 })
    await sendPayoutFraudDeniedEmail({ ...base, generation: 2 })

    expect(mocks.send.mock.calls[0][1].headers.get('Idempotency-Key'))
      .toBe('payout-fraud-denied/payout-11')
    expect(mocks.send.mock.calls[1][1].headers.get('Idempotency-Key'))
      .toBe('payout-fraud-denied/payout-11/generation-2')
  })
})
