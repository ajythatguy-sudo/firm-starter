import { NextRequest, NextResponse } from 'next/server'
import { peekAuthToken, getUserById, getPendingAccountGrant, ensureSchema } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {

  await ensureSchema()

  const limited = await rateLimit(request, RateLimitPresets.API_GENERAL)
  if (limited) return limited

  const token = request.nextUrl.searchParams.get('token') ?? ''
  const peek = await peekAuthToken(token)
  if (!peek) {
    return NextResponse.json({ ok: false })
  }

  const [user, pendingGrant] = await Promise.all([
    getUserById(peek.userId),
    getPendingAccountGrant(peek.userId),
  ])
  const needsName = !user?.name || !user?.surname

  return NextResponse.json({
    ok: true,
    email: peek.userEmail,
    name: peek.userName,
    source: peek.source,
    needsName,
    pendingGrant: pendingGrant
      ? {
          accountType: pendingGrant.accountType,
          accountSize: pendingGrant.accountSize,
          billingStyle: pendingGrant.billingStyle,
        }
      : null,
  })
}
