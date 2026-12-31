import { NextResponse } from 'next/server'
import { Redis } from '@upstash/redis'
import { postEscalationAlert } from '@/lib/discord-bot-client'

type BreakerMode = 'off' | 'monitor' | 'enforce'

function mode(): BreakerMode {

  const m = (process.env.CHARGE_BREAKER_MODE || 'enforce').toLowerCase()
  return m === 'off' || m === 'monitor' ? m : 'enforce'
}

function ceiling(): number {
  const n = parseInt(process.env.CHARGE_DECLINE_CEILING || '', 10)
  return Number.isFinite(n) && n > 0 ? n : 250
}
function windowMs(): number {
  const n = parseInt(process.env.CHARGE_GLOBAL_WINDOW_MS || '', 10)
  return Number.isFinite(n) && n > 0 ? n : 60 * 60 * 1000
}

function tripTtlMs(): number {
  const n = parseInt(process.env.CHARGE_BREAKER_TRIP_TTL_MS || '', 10)
  return Number.isFinite(n) && n > 0 ? n : 60 * 60 * 1000
}

const DECLINE_KEY = 'chg:decline:window'
const TRIPPED_KEY = 'chg:breaker:tripped'
const REDIS_TIMEOUT_MS = 600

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

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('redis-timeout')), ms)
    p.then(
      (v) => { clearTimeout(t); resolve(v) },
      (e) => { clearTimeout(t); reject(e) },
    )
  })
}

function pausedResponse(): NextResponse {
  const retryAfter = Math.ceil(tripTtlMs() / 1000)
  return NextResponse.json(
    {
      error: 'Payments are briefly paused for security. Please try again in a little while, or contact support@example.com if this persists.',
      retryAfter,
      paused: true,
    },
    { status: 503, headers: { 'Retry-After': retryAfter.toString() } },
  )
}

function verificationRequiredResponse(): NextResponse {
  return NextResponse.json(
    { error: 'We could not verify your request. Please refresh the page and try again.', turnstile: 'required' },
    { status: 403 },
  )
}

export async function chargeBudgetGuard(
  opts: { isGuest?: boolean; turnstilePassed?: boolean } = {},
): Promise<NextResponse | null> {
  const m = mode()
  if (m === 'off') return null

  const redis = getRedis()

  if (!redis) {
    if (m === 'enforce' && opts.isGuest && !opts.turnstilePassed) {
      console.warn('[charge-budget] DEGRADED (Redis down) — refusing guest charge without Turnstile')
      return verificationRequiredResponse()
    }
    return null
  }

  try {
    const tripped = await withTimeout(redis.get(TRIPPED_KEY), REDIS_TIMEOUT_MS)
    if (tripped) {
      if (m === 'enforce') {

        if (opts.isGuest) {
          console.warn('[charge-budget] breaker TRIPPED — pausing guest charge (enforce)')
          return pausedResponse()
        }
        console.warn('[charge-budget] breaker TRIPPED — degrading OPEN for authenticated rail (enforce)')
        return null
      }

      console.warn('[charge-budget] breaker TRIPPED — would pause (monitor mode, allowing)')
      return null
    }
    return null
  } catch (err: any) {

    console.warn('[charge-budget] guard Redis error — degraded:', err?.message || err)
    if (m === 'enforce' && opts.isGuest && !opts.turnstilePassed) {
      return verificationRequiredResponse()
    }
    return null
  }
}

export async function getChargeBreakerStatus(): Promise<{
  mode: BreakerMode
  tripped: boolean
  declineCount: number
  ceiling: number
  windowMs: number
}> {
  const m = mode()
  const cap = ceiling()
  const win = windowMs()
  const redis = getRedis()
  if (!redis) return { mode: m, tripped: false, declineCount: 0, ceiling: cap, windowMs: win }
  try {
    const now = Date.now()
    const [tripped, count] = await Promise.all([
      withTimeout(redis.get(TRIPPED_KEY), REDIS_TIMEOUT_MS),

      withTimeout(redis.zcount(DECLINE_KEY, now - win, '+inf'), REDIS_TIMEOUT_MS),
    ])
    return {
      mode: m,
      tripped: !!tripped,
      declineCount: typeof count === 'number' && Number.isFinite(count) ? count : Number(count) || 0,
      ceiling: cap,
      windowMs: win,
    }
  } catch (err: any) {
    console.warn('[charge-budget] getChargeBreakerStatus error (best-effort):', err?.message || err)
    return { mode: m, tripped: false, declineCount: 0, ceiling: cap, windowMs: win }
  }
}

export async function recordChargeDeclineGlobal(): Promise<void> {
  if (mode() === 'off') return
  const redis = getRedis()
  if (!redis) return

  try {
    const now = Date.now()
    const win = windowMs()
    const member = `${now}-${Math.random().toString(36).slice(2)}`
    const windowSec = Math.ceil(win / 1000)

    const pipe = redis.pipeline()
    pipe.zadd(DECLINE_KEY, { score: now, member })
    pipe.zremrangebyscore(DECLINE_KEY, 0, now - win)
    pipe.expire(DECLINE_KEY, windowSec + 60)
    pipe.zcard(DECLINE_KEY)
    const res = (await withTimeout(pipe.exec(), REDIS_TIMEOUT_MS)) as unknown[]
    const count = typeof res?.[3] === 'number' ? (res[3] as number) : 0

    const cap = ceiling()
    if (count >= cap) {

      const ttlSec = Math.ceil(tripTtlMs() / 1000)
      const setRes = await withTimeout(
        redis.set(TRIPPED_KEY, String(now), { nx: true, ex: ttlSec }),
        REDIS_TIMEOUT_MS,
      )
      if (setRes === 'OK') {
        const m = mode()
        console.error(`[charge-budget] BREAKER TRIPPED: ${count} declines in ${Math.round(win / 60000)}m >= ceiling ${cap} (mode=${m})`)

        postEscalationAlert({
          category: 'processor_velocity_breach',
          surface: 'checkout',
          summary: `Card-testing breaker tripped: ${count} declines in the last ${Math.round(win / 60000)} min crossed the ceiling (${cap}). Mode=${m}.${m === 'monitor' ? ' MONITOR only — not pausing. Set CHARGE_BREAKER_MODE=enforce to pause charges.' : ' Charges are PAUSED on all rails until the breaker clears.'}`,
          confidence: 0.95,
        }).catch((e) => console.warn('[charge-budget] alert post failed:', e?.message))
      }
    }
  } catch (err: any) {
    console.warn('[charge-budget] recordChargeDeclineGlobal error (best-effort):', err?.message || err)
  }
}
