import { NextRequest, NextResponse } from 'next/server'
import { verifyToken, createToken } from '@/lib/auth'
import { getUserById, verifyEmailCode, checkRateLimit, recordRateLimit } from '@/lib/db'
import { sendWelcomeEmail } from '@/lib/email'
import { waitUntil } from '@vercel/functions'

export const dynamic = 'force-dynamic'

const MAX_VERIFY_ATTEMPTS = 10
const VERIFY_WINDOW = 15 * 60 * 1000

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

    const rateLimitKey = `verify-check:${payload.userId}`
    const allowed = await checkRateLimit(rateLimitKey, VERIFY_WINDOW, MAX_VERIFY_ATTEMPTS)
    if (!allowed) {
      return NextResponse.json({ error: 'Too many attempts. Please request a new code.' }, { status: 429 })
    }
    await recordRateLimit(rateLimitKey, VERIFY_WINDOW)

    const body = await request.json()
    const code = String(body.code || '').trim()

    if (!code || code.length !== 6 || !/^\d{6}$/.test(code)) {
      return NextResponse.json({ error: 'Please enter a valid 6-digit code' }, { status: 400 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.emailVerified) {

      const freshToken = createToken({
        userId: user.id,
        email: user.email,
        isAdmin: user.isAdmin,
        emailVerified: true,
      })
      const resp = NextResponse.json({ success: true, message: 'Email already verified' })
      resp.cookies.set('token', freshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 60 * 60 * 24 * 7,
        path: '/',
      })
      return resp
    }

    const isValid = await verifyEmailCode(user.id, code)

    if (!isValid) {
      return NextResponse.json({ error: 'Invalid or expired code. Please try again or request a new code.' }, { status: 400 })
    }

    const newToken = createToken({
      userId: user.id,
      email: user.email,
      isAdmin: user.isAdmin,
      emailVerified: true,
    })

    waitUntil(
      sendWelcomeEmail(user.email, user.name).catch(err => {
        console.error("[Verify] Failed to send welcome email [verify-email/route.ts:77]")
      })
    )

    const response = NextResponse.json({
      success: true,
      message: 'Email verified successfully',
    })

    response.cookies.set('token', newToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })

    return response
  } catch (error: any) {
    console.error('[Verify] Error:', error)
    return NextResponse.json({ error: 'Verification failed' }, { status: 500 })
  }
}
