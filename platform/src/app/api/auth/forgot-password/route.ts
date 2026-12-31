import { NextRequest, NextResponse } from 'next/server'
import { getUserByEmail, createPasswordResetToken, checkRateLimit, recordRateLimit } from '@/lib/db'
import { sendPasswordResetEmail } from '@/lib/email'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {

  const rateLimitResult = await rateLimit(request, RateLimitPresets.PASSWORD_RESET)
  if (rateLimitResult) return rateLimitResult

  try {
    const { email } = await request.json()

    if (!email) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 })
    }

    const RESPONSE_FLOOR_MS = 700
    const startedAt = Date.now()

    const work = (async () => {
      try {
        const user = await getUserByEmail(email)
        if (!user) return

        const mailKey = `mail:reset:${user.email.toLowerCase()}`
        const mailAllowed = await checkRateLimit(mailKey, 60 * 60 * 1000, 3)
        if (!mailAllowed) return
        await recordRateLimit(mailKey, 60 * 60 * 1000)
        const resetToken = await createPasswordResetToken(user.email)
        const emailResult = await sendPasswordResetEmail(user.email, user.name, resetToken)
        if (!emailResult.success) {
          console.error("[Forgot Password] Failed to send reset email [forgot-password/route.ts:35]")
        }
      } catch (err: any) {
        console.error('[Forgot Password] Background work error:', err?.message)
      }
    })()

    await work
    const elapsed = Date.now() - startedAt
    if (elapsed < RESPONSE_FLOOR_MS) {
      await new Promise(r => setTimeout(r, RESPONSE_FLOOR_MS - elapsed))
    }

    return NextResponse.json({
      success: true,
      message: 'If an account exists, a reset email has been sent.',
    })
  } catch (error: any) {
    console.error('[Forgot Password] Unexpected error:', error)

    return NextResponse.json({
      success: true,
      message: 'If an account exists, a reset email has been sent.',
    })
  }
}
