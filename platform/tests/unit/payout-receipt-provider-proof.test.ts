import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
  getPayoutDispatchPaymentAmounts: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserById: mocks.getUserById,
  getPayoutDispatchPaymentAmounts: mocks.getPayoutDispatchPaymentAmounts,
}))

import { GET } from '@/app/api/admin/payouts/receipt/route'

function request(): any {
  return {
    cookies: { get: () => ({ value: 'admin-token' }) },
    nextUrl: new URL('https://pilot.test/api/admin/payouts/receipt?payoutId=payout-1'),
  }
}

function payoutRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payout-1',
    amount: '1000.00',
    status: 'paid',
    payment_method: 'wise',
    created_at: '2026-08-01T00:00:00.000Z',
    paid_at: '2026-08-02T00:00:00.000Z',
    mercury_transaction_id: null,
    mercury_status: null,
    mercury_request_id: null,
    mercury_execution_attempt_id: null,
    mercury_send_status: null,
    mercury_send_failure_reason: null,
    wise_recipient_id: 'wise-recipient-1',
    wise_quote_id: 'wise-quote-1',
    wise_transfer_id: 'wise-transfer-1',
    wise_execution_attempt_id: 'attempt-1',
    wise_send_status: 'outgoing_payment_sent',
    wise_send_failure_reason: null,
    payment_details: { email: 'trader@example.com' },
    user_name: 'Test Trader',
    user_email: 'trader@example.com',
    user_email_verified: true,
    user_country: 'US',
    vol_header: 'RED-100',
    account_size: 100000,
    account_type: 'funded',
    ...overrides,
  }
}

describe('bank-facing payout receipt provider proof', () => {
  beforeEach(() => {
    mocks.verifyToken.mockReset().mockReturnValue({ userId: 'admin-1' })
    mocks.ensureSchema.mockReset().mockResolvedValue(undefined)
    mocks.getUserById.mockReset().mockResolvedValue({ id: 'admin-1', isAdmin: true })
    mocks.getPayoutDispatchPaymentAmounts.mockReset().mockResolvedValue({
      grossAmountCents: 100_000,
      netAmountCents: 90_000,
      traderShareBps: 9_000,
    })
    mocks.sqlQuery.mockReset().mockResolvedValue({ rows: [payoutRow()] })
  })

  it('renders a Wise receipt only for a transfer-id-bound outgoing_payment_sent result', async () => {
    const response = await GET(request())
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('wise-transfer-1')
    expect(html).toContain('trader@example.com')
    expect(html).toContain('<div class="amount">$900.00 <small>USD sent</small></div>')
    expect(html).toContain('Gross payout request')
    expect(html).toContain('$1,000.00 USD')
    expect(html).toContain('Trader share')
    expect(html).toContain('90%')
    expect(html).toContain('This document confirms the above payout was sent')
  })

  it.each([
    {
      name: 'Wise payout carrying Mercury evidence',
      row: {
        mercury_request_id: 'wrong-mercury-request',
        mercury_send_status: 'approved',
      },
    },
    {
      name: 'Mercury payout carrying Wise evidence',
      row: {
        payment_method: 'ach',
        mercury_request_id: 'mercury-request-1',
        mercury_send_status: 'approved',
        payment_details: { type: 'ach', bankName: 'Test Bank' },
      },
    },
  ])('refuses a mixed-rail receipt for a $name', async ({ row }) => {
    mocks.sqlQuery.mockResolvedValueOnce({ rows: [payoutRow(row)] })

    const response = await GET(request())

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'payout_receipt_mixed_rail_evidence',
    })
    expect(mocks.getPayoutDispatchPaymentAmounts).not.toHaveBeenCalled()
  })

  it('refuses a receipt when provider success has no exact immutable sent-amount proof', async () => {
    mocks.getPayoutDispatchPaymentAmounts.mockResolvedValueOnce(null)

    const response = await GET(request())

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'payout_receipt_amount_proof_required',
    })
    expect(mocks.getPayoutDispatchPaymentAmounts).toHaveBeenCalledWith('payout-1')
  })

  it.each([
    {
      name: 'gross amount',
      amounts: { grossAmountCents: 0, netAmountCents: 90_000, traderShareBps: 9_000 },
    },
    {
      name: 'net amount',
      amounts: { grossAmountCents: 100_000, netAmountCents: 90_000.5, traderShareBps: 9_000 },
    },
    {
      name: 'share binding',
      amounts: { grossAmountCents: 100_000, netAmountCents: 90_000, traderShareBps: 8_000 },
    },
  ])('refuses malformed proof-bound $name data', async ({ amounts }) => {
    mocks.getPayoutDispatchPaymentAmounts.mockResolvedValueOnce(amounts)

    const response = await GET(request())

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'payout_receipt_amount_proof_required',
    })
  })

  it('refuses a delivered Wise transfer whose recipient is not the Pilot payout owner', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({
      rows: [payoutRow({ payment_details: { email: 'other-user@example.com' } })],
    })
    const response = await GET(request())
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body).toMatchObject({ gate: 'wise_email_mismatch' })
    expect(JSON.stringify(body)).not.toContain('confirms the above payout was sent')
  })

  it.each([false, null])(
    'refuses a Wise receipt unless the owner mailbox is explicitly verified (%s)',
    async (userEmailVerified) => {
      mocks.sqlQuery.mockResolvedValueOnce({
        rows: [payoutRow({ user_email_verified: userEmailVerified })],
      })

      const response = await GET(request())

      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({
        gate: 'wise_receipt_owner_email_unverified',
      })
      expect(mocks.getPayoutDispatchPaymentAmounts).not.toHaveBeenCalled()
    },
  )

  it('refuses any alternate recipient substitution for a delivered Wise transfer', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({
      rows: [payoutRow({ payment_details: { email: 'original-other@example.com' } })],
    })
    const response = await GET(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ gate: 'wise_email_mismatch' })
  })

  it('compares the Wise recipient and owner email after trim + lowercase normalization', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({
      rows: [payoutRow({
        payment_method: ' WiSe ',
        payment_details: { email: '  TRADER@EXAMPLE.COM ' },
        user_email: 'trader@example.com',
      })],
    })
    expect((await GET(request())).status).toBe(200)
  })

  it('accepts and displays the historical wrapped Wise payment-details shape', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({
      rows: [payoutRow({
        payment_details: {
          value: JSON.stringify({ email: 'trader@example.com' }),
        },
      })],
    })
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('trader@example.com')
  })

  it.each([
    {
      name: 'cancelled transfer',
      row: { wise_transfer_id: 'transfer-cancelled', wise_send_status: 'cancelled' },
      classification: 'provider_terminal_not_sent',
    },
    {
      name: 'ambiguous failed transfer',
      row: { wise_transfer_id: 'transfer-failed', wise_send_status: 'failed' },
      classification: 'provider_state_unresolved',
    },
    {
      name: 'pre-transfer failure',
      row: { wise_transfer_id: null, wise_execution_attempt_id: 'attempt-failed', wise_send_status: 'failed' },
      classification: 'pre_transfer_failed',
    },
    {
      name: 'no provider evidence',
      row: { wise_transfer_id: null, wise_execution_attempt_id: null, wise_send_status: null },
      classification: 'no_provider_evidence',
    },
    {
      name: 'bare outgoing status',
      row: { wise_transfer_id: null, wise_send_status: 'outgoing_payment_sent' },
      classification: 'inconsistent_local_evidence',
    },
  ] as const)('refuses a receipt for $name', async ({ row, classification }) => {
    mocks.sqlQuery.mockResolvedValueOnce({ rows: [payoutRow(row)] })
    const response = await GET(request())
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body).toMatchObject({
      gate: 'wise_provider_receipt_required',
      classification,
    })
    expect(JSON.stringify(body)).not.toContain('confirms the above payout was sent')
  })

  it('renders a Mercury receipt only for a request-id-bound approved provider result', async () => {
    mocks.sqlQuery.mockResolvedValueOnce({
      rows: [payoutRow({
        payment_method: 'ach',
        mercury_request_id: 'mercury-request-1',
        mercury_send_status: 'approved',
        wise_transfer_id: null,
        wise_recipient_id: null,
        wise_quote_id: null,
        wise_execution_attempt_id: null,
        wise_send_status: null,
        payment_details: { type: 'ach', bankName: 'Test Bank' },
      })],
    })
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('mercury-request-1')
  })

  it.each([
    { name: 'pending request', mercury_request_id: 'request-pending', mercury_send_status: 'pendingApproval' },
    { name: 'rejected request', mercury_request_id: 'request-rejected', mercury_send_status: 'rejected' },
    { name: 'request with no provider status', mercury_request_id: 'request-no-status', mercury_send_status: null },
    { name: 'approved status with no request id', mercury_request_id: null, mercury_send_status: 'approved' },
  ] as const)('refuses a Mercury receipt for a $name', async (mercury) => {
    mocks.sqlQuery.mockResolvedValueOnce({
      rows: [payoutRow({
        payment_method: 'ach',
        ...mercury,
        wise_transfer_id: null,
        wise_recipient_id: null,
        wise_quote_id: null,
        wise_execution_attempt_id: null,
        wise_send_status: null,
        payment_details: { type: 'ach' },
      })],
    })
    const response = await GET(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'payout_receipt_provider_proof_required',
    })
  })

  it.each(['approved', 'completed', 'paid', 'sent'] as const)(
    'renders a legacy Mercury transaction receipt for terminal status %s',
    async (mercuryStatus) => {
      mocks.sqlQuery.mockResolvedValueOnce({
        rows: [payoutRow({
          payment_method: 'wire',
          mercury_transaction_id: 'legacy-transaction-1',
          mercury_status: mercuryStatus,
          wise_transfer_id: null,
          wise_recipient_id: null,
          wise_quote_id: null,
          wise_execution_attempt_id: null,
          wise_send_status: null,
          payment_details: { type: 'wire', bankName: 'Legacy Bank' },
        })],
      })
      const response = await GET(request())
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('legacy-transaction-1')
    },
  )

  it.each([
    { name: 'transaction id without status', mercury_transaction_id: 'legacy-no-status', mercury_status: null },
    { name: 'transaction id with rejected status', mercury_transaction_id: 'legacy-rejected', mercury_status: 'rejected' },
    { name: 'legacy status without transaction id', mercury_transaction_id: null, mercury_status: 'paid' },
  ] as const)('refuses a legacy Mercury receipt for a $name', async (mercury) => {
    mocks.sqlQuery.mockResolvedValueOnce({
      rows: [payoutRow({
        payment_method: 'wire',
        ...mercury,
        wise_transfer_id: null,
        wise_recipient_id: null,
        wise_quote_id: null,
        wise_execution_attempt_id: null,
        wise_send_status: null,
        payment_details: { type: 'wire' },
      })],
    })
    const response = await GET(request())
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      gate: 'payout_receipt_provider_proof_required',
    })
  })
})
