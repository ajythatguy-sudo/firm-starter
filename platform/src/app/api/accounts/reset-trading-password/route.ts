import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, updateUser } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import * as volumetrica from '@/lib/volumetrica'
import { sendCredentialsEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const limited = await rateLimit(
      request,
      { maxRequests: 3, windowMs: 15 * 60 * 1000, message: 'Too many reset attempts. Please wait a few minutes and try again.' },
      payload.userId,
    )
    if (limited) return limited

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    if (!user.volumetricaUserId) {
      return NextResponse.json(
        {
          error: 'No DeepCharts login to reset. If you trade on WealthCharts, your login comes from WealthCharts directly — check your email (including spam) or contact support.',
          provider: 'wealthcharts_or_none',
        },
        { status: 400 },
      )
    }

    const result = await volumetrica.resetUserPassword(user.volumetricaUserId, user.email)
    if (!result.success || !result.data?.password) {
      console.error("[reset-trading-password] Vol reset failed for [reset-trading-password/route.ts:39]")
      return NextResponse.json({ error: 'Could not reset your trading password right now. Please try again shortly or contact support.' }, { status: 502 })
    }

    const newPassword = result.data.password

    try {
      await updateUser(user.id, { volumetricaPassword: newPassword })
    } catch (persistErr) {
      console.error('[reset-trading-password] persist failed (non-fatal):', persistErr)
    }

    try {
      await sendCredentialsEmail(user.email, user.name, user.email, newPassword)
    } catch (emailErr) {
      console.error("[reset-trading-password] email send failed (non-fatal) [reset-trading-password/route.ts:54]")
    }

    console.log("[reset-trading-password] self-serve reset OK for [reset-trading-password/route.ts:57]")

    return NextResponse.json({
      success: true,
      loginEmail: user.email,
      password: newPassword,
      message: 'Your DeepCharts login was reset. Use your email and this new password. We also emailed it to you.',
    })
  } catch (err: any) {
    console.error('[reset-trading-password] error:', err?.message)
    return NextResponse.json({ error: 'Could not reset your trading password. Please contact support.' }, { status: 500 })
  }
}
