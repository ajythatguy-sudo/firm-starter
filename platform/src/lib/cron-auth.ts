import crypto from 'crypto'
import type { NextRequest } from 'next/server'

function constantTimeBearerEqual(auth: string, expected: string): boolean {
  const a = Buffer.from(auth)
  const e = Buffer.from(expected)
  if (a.length !== e.length) return false
  return crypto.timingSafeEqual(a, e)
}

export function verifyBearerSecret(request: NextRequest, secret: string | undefined): boolean {
  if (!secret) return false
  const auth = request.headers.get('authorization') ?? ''
  return constantTimeBearerEqual(auth, `Bearer ${secret}`)
}

export function verifyCronAuth(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const auth = request.headers.get('authorization') ?? ''
  return constantTimeBearerEqual(auth, `Bearer ${secret}`)
}

export function verifyBotInternalAuth(request: NextRequest): boolean {
  const secret = process.env.DISCORD_BOT_INTERNAL_SECRET
  if (!secret) return false
  const auth = request.headers.get('authorization') ?? ''
  return constantTimeBearerEqual(auth, `Bearer ${secret}`)
}
