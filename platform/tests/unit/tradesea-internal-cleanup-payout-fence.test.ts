import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  process.env.CRON_SECRET = 'placeholder-cron-secret-test-only'
  return { sqlQuery: vi.fn() }
})

vi.mock('@vercel/postgres', () => ({ sql: { query: mocks.sqlQuery } }))

import { POST } from '@/app/api/admin/internal/cleanup/route'

function request(body: Record<string, unknown>, authorization = 'Bearer placeholder-cron-secret-test-only') {
  return new NextRequest('https://pilot.test/api/admin/internal/cleanup', {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

beforeEach(() => vi.clearAllMocks())

describe('internal cleanup payout money fence', () => {
  it('requires authentication before exposing the tombstone', async () => {
    const response = await POST(request({
      target: 'payout',
      id: 'payout-1',
      action: 'mark_paid',
      expectedStatus: 'approved',
    }, 'Bearer wrong'))

    expect(response.status).toBe(401)
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('permanently retires mark_paid before any database read or write', async () => {
    const response = await POST(request({
      target: 'payout',
      id: 'payout-1',
      action: 'mark_paid',
      expectedStatus: 'approved',
      note: 'legacy script text must never be authority',
    }))

    expect(response.status).toBe(410)
    await expect(response.json()).resolves.toEqual({
      error: 'The cleanup mark_paid action is retired. Record a typed provider-dashboard attestation through the admin payout workflow.',
      code: 'payout_mark_paid_receipt_required',
      replacement: '/api/admin/payouts',
    })
    expect(mocks.sqlQuery).not.toHaveBeenCalled()
  })

  it('contains no paid-state SQL authority', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(
      new URL('../../src/app/api/admin/internal/cleanup/route.ts', import.meta.url),
      'utf8',
    )

    expect(source).not.toMatch(/SET\s+status\s*=\s*['"]paid['"]/i)
    expect(source).not.toContain('paid_at =')
    expect(source).toContain("status: 410")
  })
})
