import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, createEmailVerificationCode, checkRateLimit, recordRateLimit } from '@/lib/db'
import { sendVerificationCodeEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

const MAX_SEND_ATTEMPTS = 5
const SEND_WINDOW = 15 * 60 * 1000

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitKey = `verify-send:${payload.userId}`
    const allowed = await checkRateLimit(rateLimitKey, SEND_WINDOW, MAX_SEND_ATTEMPTS)
    if (!allowed) {
      return NextResponse.json({ error: 'Too many attempts. Please wait a few minutes.' }, { status: 429 })
    }
    await recordRateLimit(rateLimitKey, SEND_WINDOW)

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.emailVerified) {
      return NextResponse.json({ error: 'Email already verified' }, { status: 400 })
    }

    const code = await createEmailVerificationCode(user.email)
    const emailResult = await sendVerificationCodeEmail(user.email, user.name, code)

    if (!emailResult.success) {
      console.error("[Verify] Failed to send verification email [send-verification/route.ts:43]")
      return NextResponse.json({ error: 'Failed to send verification email. Please try again.' }, { status: 500 })
    }

    return NextResponse.json({
      success: true,
      message: 'Verification code sent',

      email: user.email.replace(/^(.{1,2})(.*)(@.*)$/, (_, a, b, c) => a + '*'.repeat(Math.min(b.length, 5)) + c),
    })
  } catch (error: any) {
    console.error('[Verify] Error:', error)
    return NextResponse.json({ error: 'Failed to send verification code' }, { status: 500 })
  }
}
