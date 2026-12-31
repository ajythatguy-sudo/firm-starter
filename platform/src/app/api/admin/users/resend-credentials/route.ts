import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUserByEmail } from '@/lib/db'
import { sendCredentialsEmail } from '@/lib/email'
import { ensureLiveTradingPassword } from '@/lib/deepcharts-login'

export const dynamic = 'force-dynamic'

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

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await request.json()
    const { userId, email } = body

    if (!userId && !email) {
      return NextResponse.json({ error: 'userId or email required' }, { status: 400 })
    }

    const user = userId
      ? await getUserById(userId)
      : await getUserByEmail(String(email).trim().toLowerCase())
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    console.log("[Admin] Resending original credentials for user [resend-credentials/route.ts:40]")

    if (!user.volumetricaUserId) {
      return NextResponse.json({
        error: 'User does not have a Volumetrica account yet'
      }, { status: 400 })
    }

    const { password: livePw, healed } = await ensureLiveTradingPassword(user)
    if (!livePw) {
      return NextResponse.json({
        error: 'Could not produce a working DeepCharts password for this user. Try "Reset Pass" or contact support.',
      }, { status: 502 })
    }

    await sendCredentialsEmail(
      user.email,
      user.name,
      user.email,
      livePw,
    )

    console.log("[Admin] [resend-credentials/route.ts:62]")

    return NextResponse.json({
      success: true,
      message: healed
        ? `Stored credentials were dead — reset and sent a working login to ${user.email}`
        : `Original credentials sent to ${user.email}`,
      passwordReset: healed,
    })
  } catch (error: any) {
    console.error("[Admin] Resend credentials error [resend-credentials/route.ts:72]")
    return NextResponse.json({ error: 'Failed: ' + error.message }, { status: 500 })
  }
}
