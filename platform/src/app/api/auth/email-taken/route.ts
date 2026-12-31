import { NextRequest, NextResponse } from 'next/server'
import { userEmailExists } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.API_GENERAL)
  if (limited) return limited

  let body: { email?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ taken: false })
  }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email || email.length > 255 || !EMAIL_REGEX.test(email)) {
    return NextResponse.json({ taken: false })
  }
  const taken = await userEmailExists(email)
  return NextResponse.json({ taken })
}
