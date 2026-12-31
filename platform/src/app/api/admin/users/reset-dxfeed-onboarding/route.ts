import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const body = await request.json()
    const userId: string | undefined = body?.userId
    const certRaw = body?.allowedSelfCertification

    const allowedSelfCertification: 0 | 1 | 2 =
      certRaw === 0 || certRaw === 2 ? certRaw : 1

    if (!userId) {
      return NextResponse.json({ error: 'userId required' }, { status: 400 })
    }

    const targetUser = await getUserById(userId)
    if (!targetUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }
    if (!targetUser.volumetricaUserId) {
      return NextResponse.json({
        error: 'User has no volumetricaUserId — they were never provisioned on Volumetrica',
      }, { status: 422 })
    }

    const result = await volumetrica.forceUserOnboarding(targetUser.volumetricaUserId, {
      allowedSelfCertification,
    })

    if (!result.success) {
      console.error('[reset-dxfeed-onboarding] Vol API failed:', result.message)
      await logClaudeEvent({
        type: 'dxfeed_reset_failed',
        surface: 'admin',
        userId,
        data: {
          adminEmail: currentUser.email,
          volumetricaUserId: targetUser.volumetricaUserId,
          allowedSelfCertification,
          message: result.message,
        },
      })
      return NextResponse.json({ error: `Volumetrica error: ${result.message}` }, { status: 502 })
    }

    await logClaudeEvent({
      type: 'dxfeed_reset_succeeded',
      surface: 'admin',
      userId,
      data: {
        adminEmail: currentUser.email,
        volumetricaUserId: targetUser.volumetricaUserId,
        allowedSelfCertification,
      },
    })

    return NextResponse.json({
      success: true,
      message: `dxFeed onboarding reset. ${targetUser.email} will be re-prompted on next trading-platform login.`,
      allowedSelfCertification,
    })
  } catch (error: any) {
    console.error('[reset-dxfeed-onboarding] Error:', error)
    return NextResponse.json({ error: error?.message ?? 'Reset failed' }, { status: 500 })
  }
}
