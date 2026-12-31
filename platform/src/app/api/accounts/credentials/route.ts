import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { generateLoginUrl } from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
    if (rateLimitResult) return rateLimitResult

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    let loginUrl: string | null = null
    if (user.volumetricaUserId) {
      const urlResult = await generateLoginUrl(user.volumetricaUserId)
      if (urlResult.success && urlResult.data?.url) {
        loginUrl = urlResult.data.url
      }
    }

    const reveal = request.nextUrl.searchParams.get('reveal') === '1'
    return NextResponse.json({
      email: user.email,
      hasPassword: !!user.volumetricaPassword,
      loginUrl,

      ...(reveal ? { password: user.volumetricaPassword || null } : {}),
    })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to fetch credentials' }, { status: 500 })
  }
}
