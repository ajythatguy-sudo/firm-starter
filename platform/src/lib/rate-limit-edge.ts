import { Redis } from '@upstash/redis'

export interface EdgeTier {

  tier: string

  limit: number

  windowMs: number
}

const MIN = 60_000

export const EDGE_TIERS = {

  AUTH: { tier: 'auth', limit: 40, windowMs: MIN },

  AI: { tier: 'ai', limit: 20, windowMs: MIN },

  KYC: { tier: 'kyc', limit: 30, windowMs: MIN },

  EMAIL: { tier: 'email', limit: 15, windowMs: 10 * MIN },

  PUBLIC_WRITE: { tier: 'pubwrite', limit: 60, windowMs: MIN },

  PUBLIC_READ: { tier: 'pubread', limit: 300, windowMs: MIN },

  AUTHED: { tier: 'authed', limit: 600, windowMs: MIN },

  ADMIN: { tier: 'admin', limit: 600, windowMs: MIN },

  CHARGE: { tier: 'charge', limit: 15, windowMs: MIN },

  DEFAULT: { tier: 'default', limit: 300, windowMs: MIN },
} as const satisfies Record<string, EdgeTier>

const EXEMPT_PREFIXES = [
  '/api/webhooks',
  '/api/cron',
  '/api/payouts',
  '/api/billing',
  '/api/bot',
  '/api/admin/internal',
  '/api/discord',
  '/api/track-visit',
] as const

export function classifyApiRoute(pathname: string): EdgeTier | null {
  if (!pathname.startsWith('/api')) return null
  for (const p of EXEMPT_PREFIXES) {
    if (pathname === p || pathname.startsWith(p + '/')) return null
  }

  const is = (p: string) => pathname === p || pathname.startsWith(p + '/')

  if (
    is('/api/checkout') ||
    is('/api/activate') ||
    is('/api/powerups/purchase') ||
    (pathname.startsWith('/api/accounts/') && pathname.endsWith('/reset/start'))
  ) {
    return EDGE_TIERS.CHARGE
  }

  if (is('/api/auth')) return EDGE_TIERS.AUTH
  if (is('/api/chat')) return EDGE_TIERS.AI
  if (is('/api/kyc')) return EDGE_TIERS.KYC

  if (is('/api/affiliate-apply') || is('/api/notify-me') || is('/api/pilottv-signup') || is('/api/unsubscribe')) {
    return EDGE_TIERS.EMAIL
  }

  if (
    is('/api/live-raffle') || is('/api/giveaway') || is('/api/promo') ||
    is('/api/track-checkout') || is('/api/track-checkout-event') ||
    is('/api/tradesea-launch-event') || is('/api/csp-report')
  ) {
    return EDGE_TIERS.PUBLIC_WRITE
  }

  if (
    is('/api/leaderboard') || is('/api/recent-payouts-ticker') || is('/api/payout-proofs') ||
    is('/api/payout-interviews') || is('/api/public') || is('/api/certificate') || is('/api/payout-certificates')
  ) {
    return EDGE_TIERS.PUBLIC_READ
  }

  if (is('/api/admin')) return EDGE_TIERS.ADMIN

  if (
    is('/api/accounts') || is('/api/trades') || is('/api/calendar') || is('/api/dashboard') ||
    is('/api/settings') || is('/api/upgrades') || is('/api/affiliate') || is('/api/crypto') ||
    is('/api/tradesea') || is('/api/health') ||
    is('/api/db-check') || is('/api/db-init') || is('/api/db-reset')
  ) {
    return EDGE_TIERS.AUTHED
  }

  return EDGE_TIERS.DEFAULT
}

export function getClientIdentifier(request: {
  ip?: string
  headers: { get(name: string): string | null }
}): string {
  const peerIp = request.ip
  if (peerIp) return peerIp

  const traversedVercelEdge = !!request.headers.get('x-vercel-id')
  if (traversedVercelEdge) {
    const forwarded = request.headers.get('x-forwarded-for')
    if (forwarded) return forwarded.split(',')[0].trim()
    const realIp = request.headers.get('x-real-ip')
    if (realIp) return realIp
  }

  const cfConnectingIp = request.headers.get('cf-connecting-ip')
  if (cfConnectingIp) return cfConnectingIp

  return 'noip'
}

let redisSingleton: Redis | null = null
let redisUnavailable = false

function getRedis(): Redis | null {
  if (redisSingleton) return redisSingleton
  if (redisUnavailable) return null
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) {
    redisUnavailable = true
    return null
  }
  redisSingleton = new Redis({ url, token })
  return redisSingleton
}

export interface EdgeRateLimitResult {
  allowed: boolean
  limit: number
  remaining: number
  retryAfter: number

  degraded: boolean
}

const REDIS_TIMEOUT_MS = 600

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('redis-timeout')), ms)
    p.then(
      (v) => { clearTimeout(t); resolve(v) },
      (e) => { clearTimeout(t); reject(e) },
    )
  })
}

export async function checkEdgeRateLimit(t: EdgeTier, identifier: string): Promise<EdgeRateLimitResult> {
  const windowSec = Math.ceil(t.windowMs / 1000)
  const allowOpen: EdgeRateLimitResult = {
    allowed: true, limit: t.limit, remaining: t.limit, retryAfter: 0, degraded: true,
  }

  const redis = getRedis()
  if (!redis) return allowOpen

  const bucket = Math.floor(Date.now() / t.windowMs)
  const key = `rl:edge:${t.tier}:${identifier}:${bucket}`

  try {
    const count = await withTimeout(redis.incr(key), REDIS_TIMEOUT_MS)
    if (count === 1) {

      withTimeout(redis.expire(key, windowSec + 1), REDIS_TIMEOUT_MS).catch(() => {})
    }
    const allowed = count <= t.limit
    return {
      allowed,
      limit: t.limit,
      remaining: Math.max(0, t.limit - count),
      retryAfter: allowed ? 0 : windowSec,
      degraded: false,
    }
  } catch (error) {

    console.warn('[rate-limit-edge] Redis error — failing open:', (error as Error)?.message || error)
    return allowOpen
  }
}
