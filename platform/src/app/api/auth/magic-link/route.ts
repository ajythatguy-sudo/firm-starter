import { NextRequest, NextResponse } from 'next/server'
import {
  getUserByEmail,
  createAuthToken,
  countAuthTokensForUser,
} from '@/lib/db'
import { sendMagicLinkLoginEmail } from '@/lib/email'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAGIC_LINK_TTL_SEC = 15 * 60
const MAX_TOKENS_PER_USER_24H = 5

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
  if (limited) return limited

  let body: { email?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: true })
  }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email || !EMAIL_REGEX.test(email)) {
    return NextResponse.json({ ok: true })
  }

  const user = await getUserByEmail(email)
  if (!user) return NextResponse.json({ ok: true })

  const recent = await countAuthTokensForUser(user.id, 24)
  if (recent >= MAX_TOKENS_PER_USER_24H) {
    console.warn(`[magic-link] rate-limited user ${user.id} (${recent} tokens in 24h)`)
    return NextResponse.json({ ok: true })
  }

  try {
    const token = await createAuthToken({
      userId: user.id,
      source: 'magic_link',
      expiresInSeconds: MAGIC_LINK_TTL_SEC,
      requestedBy: 'login_form',
    })
    await sendMagicLinkLoginEmail({
      to: user.email,
      name: user.name,
      token,
      source: 'magic_link',
    })
  } catch (err: any) {
    console.error('[magic-link] send failed:', err?.message)

  }

  return NextResponse.json({ ok: true })
}
