import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail, updateUser, consumePasswordResetToken } from '@/lib/db'
import { hashPassword } from '@/lib/auth'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {

  const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
  if (rateLimitResult) return rateLimitResult

  try {
    const { token, password } = await request.json()

    if (!token || !password) {
      return NextResponse.json({ error: 'Token and password are required' }, { status: 400 })
    }

    if (typeof password !== 'string' || password.length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }
    if (password.length > 128) {
      return NextResponse.json({ error: 'Password must be 128 characters or less' }, { status: 400 })
    }

    const tokenData = await consumePasswordResetToken(token)
    if (!tokenData) {
      return NextResponse.json({ error: 'Invalid or expired reset link' }, { status: 400 })
    }

    const user = await getUserByEmail(tokenData.email)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const passwordHash = await hashPassword(password)
    await updateUser(user.id, { passwordHash })

    return NextResponse.json({ success: true, message: 'Password has been reset successfully' })
  } catch (error: any) {
    console.error('Reset password error:', error)
    return NextResponse.json({ error: 'Failed to reset password' }, { status: 500 })
  }
}
