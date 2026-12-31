import { describe, it, expect } from 'vitest'
import {
  classifyApiRoute,
  getClientIdentifier,
  checkEdgeRateLimit,
  EDGE_TIERS,
} from '@/lib/rate-limit-edge'

function req(headers: Record<string, string> = {}, ip?: string) {
  const lower: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v
  return { ip, headers: { get: (n: string) => lower[n.toLowerCase()] ?? null } }
}

describe('classifyApiRoute — exemptions (money/webhook/cron must never throttle)', () => {
  const exempt = [
    '/api/webhooks/authnet',
    '/api/webhooks/volumetrica',
    '/api/cron/affiliate-auto-payouts',
    '/api/cron/run-payout-evals',
    '/api/payouts',
    '/api/billing/cancel',
    '/api/bot/verify-outcome',
    '/api/admin/internal/classify-ticket',
    '/api/discord/whatever',
    '/api/track-visit',
  ]
  it.each(exempt)('exempts %s', (p) => {
    expect(classifyApiRoute(p)).toBeNull()
  })

  it('does NOT exempt a non-internal admin route', () => {
    expect(classifyApiRoute('/api/admin/payouts')).toEqual(EDGE_TIERS.ADMIN)
  })

  it('does not treat a prefix collision as exempt (/api/checkout-lookalike)', () => {

    expect(classifyApiRoute('/api/checkout-lookalike')).not.toBeNull()
  })

  it('returns null for non-api paths', () => {
    expect(classifyApiRoute('/dashboard')).toBeNull()
    expect(classifyApiRoute('/')).toBeNull()
  })
})

describe('classifyApiRoute — tier mapping', () => {
  const cases: Array<[string, (typeof EDGE_TIERS)[keyof typeof EDGE_TIERS]]> = [
    ['/api/auth/login', EDGE_TIERS.AUTH],
    ['/api/auth/register', EDGE_TIERS.AUTH],
    ['/api/chat', EDGE_TIERS.AI],
    ['/api/kyc/initiate', EDGE_TIERS.KYC],
    ['/api/affiliate-apply', EDGE_TIERS.EMAIL],
    ['/api/notify-me', EDGE_TIERS.EMAIL],
    ['/api/pilottv-signup', EDGE_TIERS.EMAIL],
    ['/api/live-raffle/enter', EDGE_TIERS.PUBLIC_WRITE],
    ['/api/promo/validate', EDGE_TIERS.PUBLIC_WRITE],
    ['/api/tradesea-launch-event', EDGE_TIERS.PUBLIC_WRITE],
    ['/api/leaderboard', EDGE_TIERS.PUBLIC_READ],
    ['/api/payout-proofs', EDGE_TIERS.PUBLIC_READ],
    ['/api/accounts/snapshot', EDGE_TIERS.AUTHED],
    ['/api/trades', EDGE_TIERS.AUTHED],
    ['/api/settings/password', EDGE_TIERS.AUTHED],
    ['/api/admin/kyc', EDGE_TIERS.ADMIN],

    ['/api/checkout', EDGE_TIERS.CHARGE],
    ['/api/checkout/preview', EDGE_TIERS.CHARGE],
    ['/api/something-unknown', EDGE_TIERS.DEFAULT],
  ]
  it.each(cases)('%s -> expected tier', (path, tier) => {
    expect(classifyApiRoute(path)).toEqual(tier)
  })

  it('email-sending endpoints are the tightest public tier', () => {
    expect(EDGE_TIERS.EMAIL.limit).toBeLessThan(EDGE_TIERS.PUBLIC_WRITE.limit)
    expect(EDGE_TIERS.AI.limit).toBeLessThanOrEqual(EDGE_TIERS.AUTH.limit)
  })
})

describe('getClientIdentifier — spoof resistance', () => {
  it('prefers the edge-resolved peer IP (request.ip)', () => {
    const id = getClientIdentifier(req({ 'x-forwarded-for': '9.9.9.9' }, '1.2.3.4'))
    expect(id).toBe('1.2.3.4')
  })

  it('ignores X-Forwarded-For when not behind the Vercel edge (no x-vercel-id)', () => {

    const id = getClientIdentifier(req({ 'x-forwarded-for': '9.9.9.9' }))
    expect(id).not.toBe('9.9.9.9')
    expect(id).toBe('noip')
  })

  it('trusts X-Forwarded-For only when x-vercel-id proves edge traversal', () => {
    const id = getClientIdentifier(req({ 'x-forwarded-for': '8.8.8.8, 10.0.0.1', 'x-vercel-id': 'iad::abc' }))
    expect(id).toBe('8.8.8.8')
  })

  it('does not fall back to a rotatable User-Agent', () => {
    const id = getClientIdentifier(req({ 'user-agent': 'rotate-me' }))
    expect(id).toBe('noip')
  })
})

describe('checkEdgeRateLimit — fails open when Redis is unconfigured', () => {
  it('allows and marks degraded when no Redis env is present', async () => {
    const prev = {
      a: process.env.KV_REST_API_URL,
      b: process.env.UPSTASH_REDIS_REST_URL,
      c: process.env.KV_REST_API_TOKEN,
      d: process.env.UPSTASH_REDIS_REST_TOKEN,
    }
    delete process.env.KV_REST_API_URL
    delete process.env.UPSTASH_REDIS_REST_URL
    delete process.env.KV_REST_API_TOKEN
    delete process.env.UPSTASH_REDIS_REST_TOKEN
    try {
      const r = await checkEdgeRateLimit(EDGE_TIERS.AUTH, '1.2.3.4')
      expect(r.allowed).toBe(true)
      expect(r.degraded).toBe(true)
    } finally {
      if (prev.a) process.env.KV_REST_API_URL = prev.a
      if (prev.b) process.env.UPSTASH_REDIS_REST_URL = prev.b
      if (prev.c) process.env.KV_REST_API_TOKEN = prev.c
      if (prev.d) process.env.UPSTASH_REDIS_REST_TOKEN = prev.d
    }
  })
})
