import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const mocks = vi.hoisted(() => {
  process.env.CRON_SECRET = 'placeholder-cron-secret-test-only'
  return {
    sqlQuery: vi.fn(),
    getPayoutRequestById: vi.fn(),
    getAccountById: vi.fn(),
    userHasChargebackOrFraudFlag: vi.fn(),
  }
})

vi.mock('@vercel/postgres', () => ({
  sql: { query: mocks.sqlQuery },
}))
vi.mock('@/lib/db', () => ({
  getPayoutRequestById: mocks.getPayoutRequestById,
  getAccountById: mocks.getAccountById,
  userHasChargebackOrFraudFlag: mocks.userHasChargebackOrFraudFlag,
}))

import { POST } from '@/app/api/admin/internal/cleanup/route'

function request(): NextRequest {
  return new NextRequest(
    'https://pilot.test/api/admin/internal/cleanup',
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer placeholder-cron-secret-test-only',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        target: 'payout',
        id: 'payout-wise-mismatch',
        action: 'mark_paid',
        expectedStatus: 'approved',
        note: 'operator says Wise was sent manually',
      }),
    },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.sqlQuery.mockResolvedValueOnce({
    rows: [{
      id: 'payout-wise-mismatch',
      status: 'approved',
      amount: 792,
      user_id: 'user-owner',
      payment_method: '  WISE ',
      mercury_send_status: null,
      wise_send_status: null,
    }],
    rowCount: 1,
  })
})

describe('legacy cleanup Wise paid boundary', () => {
  it('contains no paid-state SQL writer at all', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../src/app/api/admin/internal/cleanup/route.ts', import.meta.url)),
      'utf8',
    )
    expect(source).not.toContain("SET status = 'paid'")
    expect(source).toContain("body.action === 'mark_paid'")
    expect(source).toContain('payout_mark_paid_receipt_required')
  })

  it('permanently refuses Wise mark_paid before any payout lookup or mutation', async () => {
    const response = await POST(request())

    expect(response.status).toBe(410)
    await expect(response.json()).resolves.toMatchObject({
      code: 'payout_mark_paid_receipt_required',
    })
    expect(mocks.getPayoutRequestById).not.toHaveBeenCalled()
    expect(mocks.getAccountById).not.toHaveBeenCalled()
    expect(mocks.userHasChargebackOrFraudFlag).not.toHaveBeenCalled()
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })
})
