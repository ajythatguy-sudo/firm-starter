import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sqlQuery: vi.fn(),
  verifyToken: vi.fn(),
  ensureSchema: vi.fn(),
  getUserById: vi.fn(),
}))

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))
vi.mock('@/lib/auth', () => ({ verifyToken: mocks.verifyToken }))
vi.mock('@/lib/db', () => ({
  ensureSchema: mocks.ensureSchema,
  getUserById: mocks.getUserById,
}))

import { GET } from '@/app/api/admin/payouts/reconcile-paid/route'

function request(url = 'https://pilot.test/api/admin/payouts/reconcile-paid', token: string | null = 'admin-token'): any {
  return {
    cookies: { get: () => token == null ? undefined : { value: token } },
    nextUrl: new URL(url),
  }
}

const paidWiseRows = [
  {
    id: 'owner-match', user_id: 'user-1', account_id: 'account-1', amount: '50.00',
    status: 'paid', payment_method: 'wise', provider: 'wealthcharts', paid_at: '2026-08-01T00:00:00.000Z',
    payment_details: { email: 'owner@example.com' }, user_email: 'OWNER@example.com', user_name: 'Owner',
    user_email_verified: true,
    wise_transfer_id: 'transfer-owner', wise_execution_attempt_id: 'attempt-owner',
    wise_send_status: 'outgoing_payment_sent',
  },
  {
    id: 'sent-other-user', user_id: 'user-1', account_id: 'account-1', amount: '100.00',
    status: 'paid', payment_method: 'wise', provider: 'wealthcharts', paid_at: '2026-08-02T00:00:00.000Z',
    payment_details: { email: 'other@example.com' }, user_email: 'owner@example.com', user_name: 'Owner',
    user_email_verified: true,
    wise_transfer_id: 'transfer-sent', wise_execution_attempt_id: 'attempt-sent',
    wise_send_status: 'outgoing_payment_sent', wise_last_polled_at: '2026-08-03T00:00:00.000Z',
  },
  {
    id: 'cancelled-unregistered', user_id: 'user-2', account_id: 'account-2', amount: '200.00',
    status: 'paid', payment_method: 'wise', provider: 'volumetrica', paid_at: '2026-08-04T00:00:00.000Z',
    payment_details: { email: 'unregistered@example.com' }, user_email: 'two@example.com', user_name: 'Two',
    user_email_verified: true,
    wise_transfer_id: 'transfer-cancelled', wise_execution_attempt_id: 'attempt-cancelled',
    wise_send_status: 'cancelled', wise_send_terminal_at: '2026-08-05T00:00:00.000Z',
  },
  {
    id: 'legacy-pre-failed', user_id: 'user-3', account_id: 'account-3', amount: '300.00',
    status: 'paid', payment_method: 'wise', provider: 'volumetrica', paid_at: '2026-08-06T00:00:00.000Z',
    payment_details: { value: JSON.stringify({ email: 'legacy@example.com' }) },
    user_email: 'three@example.com', user_email_verified: true, user_name: 'Three', wise_transfer_id: null,
    wise_execution_attempt_id: 'attempt-failed', wise_send_status: 'failed',
    wise_send_failure_reason: 'recipient rejected',
  },
  {
    id: 'missing-recipient', user_id: 'user-4', account_id: 'account-4', amount: '400.00',
    status: 'paid', payment_method: 'wise', provider: 'volumetrica', paid_at: '2026-08-07T00:00:00.000Z',
    payment_details: {}, user_email: 'four@example.com', user_email_verified: true, user_name: 'Four',
    wise_transfer_id: null, wise_execution_attempt_id: null, wise_send_status: null,
  },
]

const allStatusWiseRows = [
  ...paidWiseRows,
  {
    id: 'approved-target-mismatch', user_id: 'user-5', account_id: 'account-5', amount: '792.00',
    status: 'approved', payment_method: 'wise', provider: 'wealthcharts', paid_at: null,
    created_at: '2026-08-08T00:00:00.000Z', updated_at: '2026-08-08T01:00:00.000Z',
    payment_details: { email: 'target-recipient@example.com' },
    user_email: 'target-owner@example.com', user_email_verified: true, user_name: 'Target Owner',
    wise_recipient_id: 'recipient-target', wise_quote_id: 'quote-target',
    wise_transfer_id: null, wise_execution_attempt_id: null, wise_send_status: null,
  },
  {
    id: 'approved-sent-callback-held', user_id: 'user-6', account_id: 'account-6', amount: '499.00',
    status: 'approved', payment_method: 'wise', provider: 'wealthcharts', paid_at: null,
    created_at: '2026-08-09T00:00:00.000Z', updated_at: '2026-08-09T01:00:00.000Z',
    payment_details: { email: 'held-recipient@example.com' },
    user_email: 'held-owner@example.com', user_email_verified: true, user_name: 'Held Owner',
    wise_recipient_id: 'recipient-held', wise_quote_id: 'quote-held',
    wise_transfer_id: 'transfer-held', wise_execution_attempt_id: 'attempt-held',
    wise_send_status: 'outgoing_payment_sent', wise_send_terminal_at: '2026-08-09T02:00:00.000Z',
  },
]

describe('paid Wise email mismatch reconciliation report', () => {
  beforeEach(() => {
    mocks.verifyToken.mockReset().mockReturnValue({ userId: 'admin-1' })
    mocks.ensureSchema.mockReset().mockResolvedValue(undefined)
    mocks.getUserById.mockReset().mockResolvedValue({ id: 'admin-1', isAdmin: true })
    mocks.sqlQuery.mockReset().mockImplementation(async (statement: unknown) => {
      const query = String(statement)
      if (query.includes("WHERE LOWER(BTRIM(COALESCE(pr.payment_method, ''))) = 'wise'")) {
        return { rows: allStatusWiseRows }
      }
      if (query.includes("WHERE pr.status = 'paid'")) return { rows: paidWiseRows }
      if (query.includes('FROM UNNEST($1::text[]) AS recipient(email)')) {
        return { rows: [{ id: 'other-user', email: 'other@example.com', name: 'Other User' }] }
      }
      if (query.includes('FROM affiliate_payouts ap')) return { rows: [] }
      if (query.includes('FROM affiliate_payouts')) return { rows: [{ n: 0 }] }
      throw new Error(`Unexpected query: ${query}`)
    })
  })

  it('reports ownership conflicts, conservative provider classes, and gross totals without writes', async () => {
    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()

    expect(body.readOnly).toBe(true)
    expect(body.wiseEmailMismatches).toMatchObject({
      total: 6,
      grossUsd: 2291,
      statusScope: 'all_selected_wise_payout_statuses',
      amountBasis: 'gross_requested_usd',
      counts: {
        provider_confirmed_sent: 2,
        provider_terminal_not_sent: 1,
        pre_transfer_failed: 1,
        no_provider_evidence: 2,
      },
      grossUsdByClassification: {
        provider_confirmed_sent: 599,
        provider_terminal_not_sent: 200,
        pre_transfer_failed: 300,
        no_provider_evidence: 1192,
      },
    })

    expect(body.trader.total).toBe(5)
    expect(body.trader.rows.map((row: any) => row.id)).not.toContain(
      'approved-sent-callback-held',
    )

    const rows = Object.fromEntries(
      body.wiseEmailMismatches.rows.map((row: any) => [row.id, row]),
    )
    expect(rows['sent-other-user']).toMatchObject({
      recipientOwnership: 'other_pilot_user',
      classification: 'provider_confirmed_sent',
      providerConfirmed: true,
      requiresReconciliation: true,
      reason: 'wise_recipient_owned_by_other_pilot_user',
      otherPilotOwner: {
        userId: 'other-user',
        email: 'other@example.com',
      },
    })
    expect(rows['cancelled-unregistered']).toMatchObject({
      recipientOwnership: 'unregistered_mismatch',
      classification: 'provider_terminal_not_sent',
      providerConfirmed: false,
    })
    expect(rows['legacy-pre-failed']).toMatchObject({
      wiseRecipientEmail: 'legacy@example.com',
      classification: 'pre_transfer_failed',
    })
    expect(rows['missing-recipient']).toMatchObject({
      recipientOwnership: 'missing',
      classification: 'no_provider_evidence',
    })
    expect(rows['approved-target-mismatch']).toMatchObject({
      localStatus: 'approved',
      grossAmountUsd: 792,
      ownerEmailVerified: true,
      wiseRecipientId: 'recipient-target',
      wiseQuoteId: 'quote-target',
      classification: 'no_provider_evidence',
      providerConfirmed: false,
    })
    expect(rows['approved-sent-callback-held']).toMatchObject({
      localStatus: 'approved',
      grossAmountUsd: 499,
      wiseTransferId: 'transfer-held',
      wiseSendStatus: 'outgoing_payment_sent',
      classification: 'provider_confirmed_sent',
      providerConfirmed: true,
    })
    expect(body.wiseEmailMismatches.rows.some((row: any) => row.id === 'owner-match')).toBe(false)

    const issuedSql = mocks.sqlQuery.mock.calls.map(([statement]) => String(statement)).join('\n')
    expect(issuedSql).not.toMatch(/\b(?:UPDATE|INSERT|DELETE)\s+payout_requests\b/i)
    expect(issuedSql).not.toMatch(/\b(?:UPDATE|INSERT|DELETE)\s+affiliate_payouts\b/i)
  })

  it('keeps the report admin-gated and rejects invalid dates before data reads', async () => {
    expect((await GET(request(undefined, null))).status).toBe(401)

    mocks.getUserById.mockResolvedValueOnce({ id: 'user-1', isAdmin: false })
    expect((await GET(request())).status).toBe(403)

    const invalid = await GET(request('https://pilot.test/api/admin/payouts/reconcile-paid?since=nope'))
    expect(invalid.status).toBe(400)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('does not treat an unverified matching owner mailbox as clean ownership', async () => {
    const unverifiedOwnerRow = {
      id: 'unverified-owner-match', user_id: 'user-unverified', account_id: 'account-unverified',
      amount: '125.00', status: 'approved', payment_method: 'wise', provider: 'wealthcharts',
      paid_at: null, created_at: '2026-08-10T00:00:00.000Z', updated_at: '2026-08-10T01:00:00.000Z',
      payment_details: { email: 'same@example.com' }, user_email: 'SAME@example.com',
      user_email_verified: false, user_name: 'Unverified Owner',
      wise_transfer_id: null, wise_execution_attempt_id: null, wise_send_status: null,
    }
    mocks.sqlQuery.mockImplementation(async (statement: unknown) => {
      const query = String(statement)
      if (query.includes("WHERE LOWER(BTRIM(COALESCE(pr.payment_method, ''))) = 'wise'")) {
        return { rows: [unverifiedOwnerRow] }
      }
      if (query.includes("WHERE pr.status = 'paid'")) return { rows: [] }
      if (query.includes('FROM UNNEST($1::text[]) AS recipient(email)')) return { rows: [] }
      if (query.includes('FROM affiliate_payouts ap')) return { rows: [] }
      if (query.includes('FROM affiliate_payouts')) return { rows: [{ n: 0 }] }
      throw new Error(`Unexpected query: ${query}`)
    })

    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.wiseEmailMismatches.rows).toEqual([
      expect.objectContaining({
        id: 'unverified-owner-match',
        localStatus: 'approved',
        ownerEmail: 'same@example.com',
        ownerEmailVerified: false,
        recipientOwnership: 'owner_email_unverified',
      }),
    ])
  })

  it('classifies affiliate Wise rows through the selected payment rail alias', async () => {
    const affiliateRows = [
      {
        id: 'affiliate-bare-sent',
        affiliate_user_id: 'affiliate-1',
        amount: 25_000,
        payment_method: 'wise',
        processed_at: '2026-08-08T00:00:00.000Z',
        wise_transfer_id: null,
        wise_send_status: 'outgoing_payment_sent',
        user_email: 'affiliate-one@example.com',
        user_name: 'Affiliate One',
      },
      {
        id: 'affiliate-bound-sent',
        affiliate_user_id: 'affiliate-2',
        amount: 30_000,
        payment_method: 'wise',
        processed_at: '2026-08-09T00:00:00.000Z',
        wise_transfer_id: 'affiliate-transfer-2',
        wise_send_status: 'outgoing_payment_sent',
        user_email: 'affiliate-two@example.com',
        user_name: 'Affiliate Two',
      },
      {
        id: 'affiliate-mixed-rails',
        affiliate_user_id: 'affiliate-3',
        amount: 35_000,
        payment_method: 'wise',
        processed_at: '2026-08-10T00:00:00.000Z',
        wise_transfer_id: 'affiliate-transfer-3',
        wise_send_status: 'outgoing_payment_sent',
        mercury_request_id: 'wrong-mercury-request',
        mercury_send_status: 'approved',
        user_email: 'affiliate-three@example.com',
        user_name: 'Affiliate Three',
      },
    ]
    mocks.sqlQuery.mockImplementation(async (statement: unknown) => {
      const query = String(statement)
      if (query.includes("WHERE LOWER(BTRIM(COALESCE(pr.payment_method, ''))) = 'wise'")) return { rows: [] }
      if (query.includes("WHERE pr.status = 'paid'")) return { rows: [] }
      if (query.includes('FROM affiliate_payouts ap')) {
        return { rows: affiliateRows }
      }
      if (query.includes('FROM affiliate_payouts')) return { rows: [{ n: 0 }] }
      throw new Error(`Unexpected query: ${query}`)
    })

    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    const rows = Object.fromEntries(
      body.affiliate.rows.map((row: any) => [row.id, row]),
    )
    expect(rows['affiliate-bare-sent']).toMatchObject({
      paymentMethod: 'wise',
      classification: 'rail-unverified',
    })
    expect(rows['affiliate-bound-sent']).toMatchObject({
      paymentMethod: 'wise',
      classification: 'rail-evidenced',
    })
    expect(rows['affiliate-mixed-rails']).toMatchObject({
      paymentMethod: 'wise',
      classification: 'rail-unverified',
    })
    expect(rows['affiliate-mixed-rails'].evidence).toContain(
      'wrong_rail_mercury_send_status=approved',
    )
    const affiliateQuery = mocks.sqlQuery.mock.calls
      .map(([statement]) => String(statement))
      .find(query => query.includes('FROM affiliate_payouts ap'))
    expect(affiliateQuery).toContain('ap.payout_method AS payment_method')
  })

  it('never lets wrong-rail Wise fields prove a non-Wise payout was sent', async () => {
    const traderRows = [
      {
        id: 'ach-wrong-wise-only',
        user_id: 'user-5',
        account_id: 'account-5',
        amount: '500.00',
        payment_method: 'ach',
        payment_details: { type: 'ach' },
        paid_at: '2026-08-10T00:00:00.000Z',
        wise_transfer_id: 'wrong-wise-transfer',
        wise_send_status: 'outgoing_payment_sent',
        user_email: 'five@example.com',
        user_name: 'Five',
      },
      {
        id: 'ach-mixed-rails',
        user_id: 'user-6',
        account_id: 'account-6',
        amount: '600.00',
        payment_method: 'ach',
        payment_details: { type: 'ach' },
        paid_at: '2026-08-11T00:00:00.000Z',
        mercury_request_id: 'mercury-approved',
        mercury_send_status: 'approved',
        wise_transfer_id: 'stray-wise-transfer',
        wise_send_status: 'outgoing_payment_sent',
        user_email: 'six@example.com',
        user_name: 'Six',
      },
      {
        id: 'ach-mercury-approved',
        user_id: 'user-7',
        account_id: 'account-7',
        amount: '700.00',
        payment_method: 'ach',
        payment_details: { type: 'ach' },
        paid_at: '2026-08-12T00:00:00.000Z',
        mercury_request_id: 'mercury-good',
        mercury_send_status: 'approved',
        user_email: 'seven@example.com',
        user_name: 'Seven',
      },
      {
        id: 'ach-bare-approved-status',
        user_id: 'user-8',
        account_id: 'account-8',
        amount: '800.00',
        payment_method: 'ach',
        payment_details: { type: 'ach' },
        paid_at: '2026-08-12T01:00:00.000Z',
        mercury_send_status: 'approved',
        user_email: 'eight@example.com',
        user_name: 'Eight',
      },
      {
        id: 'wire-bare-transaction-id',
        user_id: 'user-9',
        account_id: 'account-9',
        amount: '900.00',
        payment_method: 'wire',
        payment_details: { type: 'wire' },
        paid_at: '2026-08-12T02:00:00.000Z',
        mercury_transaction_id: 'legacy-bare',
        user_email: 'nine@example.com',
        user_name: 'Nine',
      },
      {
        id: 'wire-legacy-sent',
        user_id: 'user-10',
        account_id: 'account-10',
        amount: '1000.00',
        payment_method: 'wire',
        payment_details: { type: 'wire' },
        paid_at: '2026-08-12T03:00:00.000Z',
        mercury_transaction_id: 'legacy-sent',
        mercury_status: 'sent',
        user_email: 'ten@example.com',
        user_name: 'Ten',
      },
      {
        id: 'ach-bare-failed-status',
        user_id: 'user-11',
        account_id: 'account-11',
        amount: '1100.00',
        payment_method: 'ach',
        payment_details: { type: 'ach' },
        paid_at: '2026-08-12T04:00:00.000Z',
        mercury_send_status: 'failed',
        user_email: 'eleven@example.com',
        user_name: 'Eleven',
      },
      {
        id: 'ach-request-failed',
        user_id: 'user-12',
        account_id: 'account-12',
        amount: '1200.00',
        payment_method: 'ach',
        payment_details: { type: 'ach' },
        paid_at: '2026-08-12T05:00:00.000Z',
        mercury_request_id: 'request-failed',
        mercury_send_status: 'failed',
        user_email: 'twelve@example.com',
        user_name: 'Twelve',
      },
      {
        id: 'wire-bare-sent-status',
        user_id: 'user-13',
        account_id: 'account-13',
        amount: '1300.00',
        payment_method: 'wire',
        payment_details: { type: 'wire' },
        paid_at: '2026-08-12T06:00:00.000Z',
        mercury_status: 'sent',
        user_email: 'thirteen@example.com',
        user_name: 'Thirteen',
      },
      {
        id: 'wire-legacy-rejected',
        user_id: 'user-14',
        account_id: 'account-14',
        amount: '1400.00',
        payment_method: 'wire',
        payment_details: { type: 'wire' },
        paid_at: '2026-08-12T07:00:00.000Z',
        mercury_transaction_id: 'legacy-rejected',
        mercury_status: 'rejected',
        user_email: 'fourteen@example.com',
        user_name: 'Fourteen',
      },
      {
        id: 'ach-wrong-wise-quote-only',
        user_id: 'user-15',
        account_id: 'account-15',
        amount: '1500.00',
        payment_method: 'ach',
        payment_details: { type: 'ach' },
        paid_at: '2026-08-12T08:00:00.000Z',
        wise_quote_id: 'wrong-rail-quote-only',
        user_email: 'fifteen@example.com',
        user_name: 'Fifteen',
      },
    ]
    mocks.sqlQuery.mockImplementation(async (statement: unknown) => {
      const query = String(statement)
      if (query.includes("WHERE LOWER(BTRIM(COALESCE(pr.payment_method, ''))) = 'wise'")) return { rows: [] }
      if (query.includes("WHERE pr.status = 'paid'")) return { rows: traderRows }
      if (query.includes('FROM affiliate_payouts ap')) return { rows: [] }
      if (query.includes('FROM affiliate_payouts')) return { rows: [{ n: 0 }] }
      throw new Error(`Unexpected query: ${query}`)
    })

    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    const rows = Object.fromEntries(
      body.trader.rows.map((row: any) => [row.id, row]),
    )
    expect(rows['ach-wrong-wise-only']).toMatchObject({
      classification: 'rail-unverified',
    })
    expect(rows['ach-wrong-wise-only'].evidence).toContain(
      'wrong_rail_wise_send_status=outgoing_payment_sent',
    )
    expect(rows['ach-mixed-rails']).toMatchObject({
      classification: 'rail-unverified',
    })
    expect(rows['ach-mercury-approved']).toMatchObject({
      classification: 'rail-evidenced',
    })
    expect(rows['ach-bare-approved-status']).toMatchObject({
      classification: 'rail-unverified',
    })
    expect(rows['wire-bare-transaction-id']).toMatchObject({
      classification: 'rail-unverified',
    })
    expect(rows['wire-legacy-sent']).toMatchObject({
      classification: 'rail-evidenced',
    })
    expect(rows['ach-bare-failed-status']).toMatchObject({
      classification: 'rail-unverified',
    })
    expect(rows['ach-request-failed']).toMatchObject({
      classification: 'rail-failed',
    })
    expect(rows['wire-bare-sent-status']).toMatchObject({
      classification: 'rail-unverified',
    })
    expect(rows['wire-legacy-rejected']).toMatchObject({
      classification: 'rail-failed',
    })
    expect(rows['ach-wrong-wise-quote-only']).toMatchObject({
      classification: 'rail-unverified',
    })
    expect(rows['ach-wrong-wise-quote-only'].evidence).toContain(
      'wrong_rail_wise_quote_id=wrong-rail-quote-only',
    )
  })
})
