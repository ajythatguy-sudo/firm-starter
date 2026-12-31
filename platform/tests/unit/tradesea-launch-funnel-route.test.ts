import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  rateLimit: vi.fn(),
  record: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: mocks.rateLimit,
  RateLimitPresets: {
    PUBLIC_TELEMETRY: { maxRequests: 60, windowMs: 60_000 },
  },
}))

vi.mock('@/lib/tradesea-launch-funnel-store', () => ({
  recordTradeseaLaunchEvent: mocks.record,
}))

import { POST } from '../../src/app/api/tradesea-launch-event/route'

const SESSION_ID = '12345678-1234-4234-9234-123456789012'

function request(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://pilot.test/api/tradesea-launch-event', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

beforeEach(() => {
  process.env.TRADESEA_LAUNCH_HASH_SECRET = 'route-test-secret'
  mocks.rateLimit.mockReset().mockResolvedValue(null)
  mocks.record.mockReset().mockResolvedValue(undefined)
})

describe('TradeSea public launch-event ingestion', () => {
  it('rate-limits before reading, parsing, or persisting the body', async () => {
    const limited = NextResponse.json({ error: 'slow down' }, { status: 429 })
    mocks.rateLimit.mockResolvedValue(limited)

    const response = await POST(request('{malformed'))

    expect(response.status).toBe(429)
    expect(mocks.rateLimit).toHaveBeenCalledTimes(1)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it.each([
    ['a no-CORS text request', { 'content-type': 'text/plain' }, 415],
    ['a foreign Origin', {
      origin: 'https://attacker.test',
      'sec-fetch-site': 'cross-site',
    }, 403],
  ])('rejects %s before limiting or persistence', async (_label, headers, status) => {
    const response = await POST(request({
      eventType: 'impression',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
    }, headers))

    expect(response.status).toBe(status)
    expect(mocks.rateLimit).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('persists only the fixed privacy-safe event shape', async () => {
    const response = await POST(request({
      eventType: 'waitlist_conversion',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
      email: 'must-not-persist@example.com',
      referrer: 'https://example.com/private',
      metadata: {
        placement: 'waitlist_form',
        accountSize: '100k',
        email: 'must-not-persist@example.com',
        arbitrary: 'must-not-persist',
      },
    }))

    expect(response.status).toBe(202)
    const recorded = mocks.record.mock.calls[0]?.[0]
    expect(recorded).toEqual({
      eventType: 'waitlist_conversion',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
      metadata: {
        placement: 'waitlist_form',
        accountSize: '100k',
      },
    })
  })

  it.each([
    ['malformed JSON', '{malformed'],
    ['unknown event', {
      eventType: 'purchase',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
    }],
    ['unknown surface', {
      eventType: 'impression',
      surface: 'admin_console',
      sessionId: SESSION_ID,
    }],
    ['identifying session value', {
      eventType: 'impression',
      surface: 'tradesea_landing',
      sessionId: 'trader@example.com',
    }],
  ])('rejects %s', async (_label, body) => {
    const response = await POST(request(body))
    expect(response.status).toBe(400)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('rejects an oversized body after applying the rate limiter', async () => {
    const response = await POST(request(
      { eventType: 'impression' },
      { 'content-length': '2048' },
    ))

    expect(response.status).toBe(413)
    expect(mocks.rateLimit).toHaveBeenCalledTimes(1)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('rejects a multibyte body that lies about Content-Length', async () => {
    const response = await POST(request({
      eventType: 'impression',
      surface: 'tradesea_landing',
      sessionId: SESSION_ID,
      ignoredPadding: '😀'.repeat(300),
    }, { 'content-length': '100' }))

    expect(response.status).toBe(413)
    expect(mocks.rateLimit).toHaveBeenCalledTimes(1)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('returns non-2xx so a failed impression remains retryable', async () => {
    mocks.record.mockRejectedValue(new Error('database unavailable'))
    const response = await POST(request({
      eventType: 'impression',
      surface: 'home_platforms',
      sessionId: SESSION_ID,
      metadata: { placement: 'platform_card' },
    }))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ ok: false })
  })
})
