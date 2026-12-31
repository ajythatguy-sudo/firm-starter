import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, updateUser } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { sendCredentialsEmail } from '@/lib/email'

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
    const { userId, sendEmail = true } = body

    if (!userId) {
      return NextResponse.json({ error: 'User ID required' }, { status: 400 })
    }

    const targetUser = await getUserById(userId)
    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (!targetUser.volumetricaUserId) {
      return NextResponse.json({ error: 'User has no Volumetrica account' }, { status: 400 })
    }

    if (!sendEmail) {
      return NextResponse.json({
        error: 'sendEmail=false is disabled for security. Use email delivery or one-time login URL flow.',
      }, { status: 400 })
    }

    console.log("[Admin] Resetting Volumetrica password for [reset-volumetrica-password/route.ts:48]")

    const result = await volumetrica.resetUserPassword(targetUser.volumetricaUserId, targetUser.email)

    if (!result.success || !result.data?.password) {
      return NextResponse.json({
        error: 'Failed to reset password: ' + (result.message || 'Unknown error'),
      }, { status: 500 })
    }

    const newPassword = result.data.password

    try {
      await updateUser(targetUser.id, { volumetricaPassword: newPassword })
    } catch (persistErr) {
      console.error('[Admin] Failed to persist reset password (dashboard may show stale until next reset):', persistErr)
    }

    try {

      await sendCredentialsEmail(
        targetUser.email,
        targetUser.name,
        targetUser.email,
        newPassword
      )
      console.log("[Admin] Password reset email sent to [reset-volumetrica-password/route.ts:74]")
    } catch (emailError) {
      console.error("[Admin] Failed to send email [reset-volumetrica-password/route.ts:76]")

    }

    return NextResponse.json({
      success: true,
      message: sendEmail
        ? 'Password reset successfully. New credentials sent to user.'
        : 'Password reset successfully.',
    })
  } catch (error: any) {
    console.error('[Admin] Reset password error:', error)
    return NextResponse.json({ error: 'Failed to reset password: ' + error.message }, { status: 500 })
  }
}
