import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      console.log('[Login URL] No token')
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      console.log('[Login URL] Invalid token')
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitResult = await rateLimit(request, { maxRequests: 10, windowMs: 60 * 1000 }, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const user = await getUserById(payload.userId)
    if (!user?.volumetricaUserId) {
      console.log("[Login URL] No volumetricaUserId for user [login-url/route.ts:28]")
      return NextResponse.json({ error: 'No trading account linked' }, { status: 400 })
    }

    const result = await volumetrica.generateLoginUrl(user.volumetricaUserId)

    if (!result.success || !result.data) {
      console.error('[Login URL] Failed:', result.message || 'unknown error')
      return NextResponse.json({ error: 'Failed to generate login URL' }, { status: 500 })
    }

    const url = typeof result.data === 'string' ? result.data : result.data.url
    if (!url) {
      console.error('[Login URL] No URL in response:', typeof result.data)
      return NextResponse.json({ error: 'Failed to generate login URL' }, { status: 500 })
    }

    return NextResponse.json({ url })
  } catch (error: any) {
    console.error('[Login URL] Error:', error)
    return NextResponse.json({ error: 'Failed to generate login URL' }, { status: 500 })
  }
}
