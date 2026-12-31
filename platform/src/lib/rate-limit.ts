import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit, recordRateLimit, claimRateSlot, clearRateSlot } from '@/lib/db'

interface RateLimitConfig {
  maxRequests: number
  windowMs: number
  message?: string
}

export async function rateLimit(request: NextRequest, config: RateLimitConfig, userId?: string): Promise<NextResponse | null> {
  const identifier = userId || getIdentifier(request)
  const key = `${request.nextUrl.pathname}:${identifier}`

  const allowed = await checkRateLimit(key, config.windowMs, config.maxRequests)

  if (!allowed) {
    const retryAfter = Math.ceil(config.windowMs / 1000)
    return NextResponse.json(
      {
        error: config.message || 'Too many requests. Please try again later.',
        retryAfter,
      },
      {
        status: 429,
        headers: {
          'Retry-After': retryAfter.toString(),
          'X-RateLimit-Limit': config.maxRequests.toString(),
          'X-RateLimit-Remaining': '0',
        },
      }
    )
  }

  await recordRateLimit(key, config.windowMs)

  return null
}

export function getIdentifier(request: NextRequest): string {
  const peerIp = (request as any).ip as string | undefined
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

  const ua = request.headers.get('user-agent') || ''
  return `anon:${ua.slice(0, 64)}`
}

export const RateLimitPresets = {

  AUTH_STRICT: {
    maxRequests: 20,
    windowMs: 15 * 60 * 1000,
    message: 'Too many authentication attempts. Please try again in 15 minutes.',
  },

  AUTH_LOGIN: {
    maxRequests: 30,
    windowMs: 15 * 60 * 1000,
    message: 'Too many login attempts. Please try again in 15 minutes.',
  },

  API_GENERAL: {
    maxRequests: 100,
    windowMs: 60 * 1000,
    message: 'Too many requests. Please slow down.',
  },

  PASSWORD_RESET: {
    maxRequests: 3,
    windowMs: 60 * 60 * 1000,
    message: 'Too many password reset requests. Please try again in 1 hour.',
  },

  EMAIL_SENDING: {
    maxRequests: 5,
    windowMs: 60 * 60 * 1000,
    message: 'Too many submissions. Please try again later.',
  },

  PUBLIC_TELEMETRY: {
    maxRequests: 60,
    windowMs: 60 * 1000,
    message: 'Too many requests. Please slow down.',
  },
} as const

export const CHARGE_DECLINE_LIMIT = 10
export const CHARGE_DECLINE_WINDOW_MS = 60 * 60 * 1000

function declineKeys(request: NextRequest, email: string): { ipKey: string; emailKey: string | null } {
  const normalizedEmail = (email || '').trim().toLowerCase()
  return {
    ipKey: `chg-fail-ip:${getIdentifier(request)}`,
    emailKey: normalizedEmail ? `chg-fail-email:${normalizedEmail}` : null,
  }
}

function cooldownResponse(): NextResponse {
  const retryAfter = Math.ceil(CHARGE_DECLINE_WINDOW_MS / 1000)
  return NextResponse.json(
    {
      error: 'Too many failed payment attempts. For security, new attempts are paused for up to an hour. If this is a mistake, contact support@example.com.',
      retryAfter,
      cooldown: true,
    },
    {
      status: 429,
      headers: {
        'Retry-After': retryAfter.toString(),
        'X-RateLimit-Limit': CHARGE_DECLINE_LIMIT.toString(),
        'X-RateLimit-Remaining': '0',
      },
    },
  )
}

export async function chargeCooldownActive(request: NextRequest, email: string): Promise<NextResponse | null> {
  const { ipKey, emailKey } = declineKeys(request, email)

  if (!(await checkRateLimit(ipKey, CHARGE_DECLINE_WINDOW_MS, CHARGE_DECLINE_LIMIT))) {
    console.warn('[checkout] charge cooldown active — IP over decline limit:', ipKey)
    return cooldownResponse()
  }
  if (emailKey && !(await checkRateLimit(emailKey, CHARGE_DECLINE_WINDOW_MS, CHARGE_DECLINE_LIMIT))) {
    console.warn("[checkout] charge cooldown active — email over decline limit [lib/rate-limit.ts:135]")
    return cooldownResponse()
  }
  return null
}

export async function recordChargeDecline(request: NextRequest, email: string): Promise<void> {
  const { ipKey, emailKey } = declineKeys(request, email)
  await recordRateLimit(ipKey, CHARGE_DECLINE_WINDOW_MS)
  if (emailKey) await recordRateLimit(emailKey, CHARGE_DECLINE_WINDOW_MS)
}

export const CHARGE_DUP_WINDOW_MS = 15 * 60 * 1000

function chargeDupKey(email: string, signature: string): string {
  const normalizedEmail = (email || '').trim().toLowerCase()
  return `chg-dup:${normalizedEmail}:${signature}`
}

export async function claimChargeDup(email: string, signature: string): Promise<NextResponse | null> {
  const key = chargeDupKey(email, signature)
  const count = await claimRateSlot(key, CHARGE_DUP_WINDOW_MS)
  if (count > 1) {
    console.warn('[checkout] duplicate-charge guard tripped — same cart re-submitted within window:', key, 'count', count)
    return NextResponse.json(
      {
        error:
          "It looks like this purchase may have already gone through. To avoid charging you twice, we stopped this attempt — please check your email and your dashboard before trying again. If you don't see your account(s) within a few minutes, contact support@example.com.",
        code: 'duplicate_charge_blocked',
      },
      { status: 409 },
    )
  }
  return null
}

export async function releaseChargeDup(email: string, signature: string): Promise<void> {
  await clearRateSlot(chargeDupKey(email, signature))
}
