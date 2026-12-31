import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { sendCustomAdminEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const me = await getUserById(payload.userId)
    if (!me?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { userId } = await params
    const target = await getUserById(userId)
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const body = await request.json().catch(() => ({}))
    const subject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 200) : ''
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 5000) : ''
    if (!subject || !message) {
      return NextResponse.json({ error: 'subject and message are required' }, { status: 400 })
    }

    const res = await sendCustomAdminEmail({
      to: target.email,
      name: target.name,
      subject,
      message,
    })
    if (!res.success) {
      return NextResponse.json({ error: res.error || 'Email send failed' }, { status: 502 })
    }

    console.log("[Admin/email] sent to [email/route.ts:41]")
    return NextResponse.json({ ok: true })
  } catch (error: any) {
    console.error("[Admin/email POST] error [email/route.ts:44]")
    return NextResponse.json({ error: 'Failed to send email' }, { status: 500 })
  }
}
