import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => {
  const sql = Object.assign(vi.fn(), { query: vi.fn() })
  return {
    sql,
    rateLimit: vi.fn(),
  }
})

vi.mock('@vercel/postgres', () => ({ sql: mocks.sql }))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: {
    PUBLIC_TELEMETRY: { maxRequests: 60, windowMs: 60_000 },
  },
}))

import { POST } from '../../src/app/api/notify-me/route'

function request(
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest('https://pilot.test/api/notify-me', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  mocks.rateLimit.mockReset().mockResolvedValue(null)
  mocks.sql.mockReset().mockResolvedValue({ rows: [], rowCount: 0 })
  mocks.sql.query.mockReset().mockResolvedValue({ rows: [], rowCount: 0 })
})

describe('/api/notify-me', () => {
  it('rate-limits before validation or persistence', async () => {
    mocks.rateLimit.mockResolvedValue(
      NextResponse.json({ error: 'slow down' }, { status: 429 }),
    )

    const response = await POST(request({ email: 'invalid' }))

    expect(response.status).toBe(429)
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it('normalizes and stores a valid TradeSea waitlist address', async () => {
    const response = await POST(request({
      email: '  Trader@Example.com ',
      category: 'tradesea',
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: true })
    expect(mocks.sql.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO notify_me'),
      ['trader@example.com', 'tradesea'],
    )
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a no-CORS text request', { 'content-type': 'text/plain' }, 415],
    ['a cross-site browser request', {
      origin: 'https://attacker.test',
      'sec-fetch-site': 'cross-site',
    }, 403],
  ])('rejects %s before limiting or persistence', async (_label, headers, status) => {
    const response = await POST(request({
      email: 'victim@example.com',
      category: 'tradesea',
    }, headers))

    expect(response.status).toBe(status)
    expect(mocks.rateLimit).not.toHaveBeenCalled()
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it('byte-bounds a multibyte body even when Content-Length is understated', async () => {
    const response = await POST(request({
      email: 'trader@example.com',
      category: 'tradesea',
      ignoredPadding: '😀'.repeat(300),
    }, { 'content-length': '100' }))

    expect(response.status).toBe(413)
    expect(mocks.rateLimit).toHaveBeenCalledTimes(1)
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it('rejects an address longer than the VARCHAR(255) storage limit', async () => {
    const email = `${'a'.repeat(244)}@example.com`
    expect(email.length).toBeGreaterThan(255)

    const response = await POST(request({ email, category: 'tradesea' }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: 'Valid email required' })
    expect(mocks.sql).not.toHaveBeenCalled()
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it.each([
    ['unknown string', 'trade-sea'],
    ['explicit null', null],
    ['non-string value', 123],
  ])('rejects an explicit %s category instead of silently using checkout', async (
    _label,
    category,
  ) => {
    const response = await POST(request({
      email: 'trader@example.com',
      category,
    }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Valid category required',
    })
    expect(mocks.sql.query).not.toHaveBeenCalled()
  })

  it('defaults only an absent legacy category to checkout', async () => {
    const response = await POST(request({ email: 'trader@example.com' }))

    expect(response.status).toBe(200)
    expect(mocks.sql.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO notify_me'),
      ['trader@example.com', 'checkout'],
    )
  })

  it('returns a generic retryable failure when the email insert fails', async () => {
    mocks.sql.query.mockImplementation(async (statement: string) => {
      if (statement.includes('INSERT INTO notify_me')) {
        throw new Error('duplicate infrastructure detail')
      }
      return { rows: [], rowCount: 0 }
    })

    const response = await POST(request({
      email: 'trader@example.com',
      category: 'tradesea',
    }))
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body).toEqual({
      ok: false,
      error: 'Waitlist temporarily unavailable. Please try again.',
    })
    expect(JSON.stringify(body)).not.toContain('infrastructure detail')
  })
})
