import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  setUserPurchaseBlock,
  clearUserPurchaseBlock,
  ensureSchema,
} from '@/lib/db'
import { sendCustomAdminEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

async function requireAdmin(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  const payload = verifyToken(token)
  if (!payload) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  const me = await getUserById(payload.userId)
  if (!me?.isAdmin) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { adminId: me.id }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    await ensureSchema()
    const { userId } = await params
    const target = await getUserById(userId)
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const body = await request.json().catch(() => ({}))
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : ''
    if (!reason) {
      return NextResponse.json({ error: 'Reason is required (chargeback / abuse / etc.)' }, { status: 400 })
    }

    await setUserPurchaseBlock(userId, { reason, blockedBy: auth.adminId })

    let emailSent = false
    let emailError: string | null = null
    if (body.notifyEmail) {
      const subject = typeof body.emailSubject === 'string' && body.emailSubject.trim()
        ? body.emailSubject.trim().slice(0, 200)
        : 'Your Pilot Firm account'
      const message = typeof body.emailMessage === 'string' && body.emailMessage.trim()
        ? body.emailMessage.trim().slice(0, 5000)
        : `We've placed your account on hold for new purchases. The reason on file: ${reason}`
      const res = await sendCustomAdminEmail({
        to: target.email,
        name: target.name,
        subject,
        message,
      })
      emailSent = res.success
      emailError = res.error ?? null
    }

    console.log("[Admin/purchase-block] blocked [purchase-block/route.ts:63]")
    return NextResponse.json({ ok: true, emailSent, emailError })
  } catch (error: any) {
    console.error('[Admin/purchase-block POST] error:', error?.message)
    return NextResponse.json({ error: 'Failed to block user' }, { status: 500 })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error

    await ensureSchema()
    const { userId } = await params
    const target = await getUserById(userId)
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    await clearUserPurchaseBlock(userId)
    console.log('[Admin/purchase-block] cleared', userId, 'by', auth.adminId)
    return NextResponse.json({ ok: true })
  } catch (error: any) {
    console.error('[Admin/purchase-block DELETE] error:', error?.message)
    return NextResponse.json({ error: 'Failed to unblock user' }, { status: 500 })
  }
}
