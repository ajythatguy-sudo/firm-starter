import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, countUsers, getRecipientSampleEmails, getBroadcastRecipientsPage } from '@/lib/db'
import { sendBroadcastEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json()
    const { action } = body

    if (action === 'preview') {
      const filter = (body.filter || 'all') as 'all' | 'verified' | 'subscribed'

      const [recipientCount, sampleEmails] = await Promise.all([
        countUsers(filter),
        getRecipientSampleEmails(filter, 5),
      ])

      return NextResponse.json({
        success: true,
        recipientCount,
        sampleEmails,
      })
    }

    if (action === 'send') {
      const { subject, bodyHtml, filter } = body

      if (!subject?.trim()) {
        return NextResponse.json({ error: 'Subject is required' }, { status: 400 })
      }
      if (!bodyHtml?.trim()) {
        return NextResponse.json({ error: 'Email body is required' }, { status: 400 })
      }
      if (subject.length > 200) {
        return NextResponse.json({ error: 'Subject too long (max 200 chars)' }, { status: 400 })
      }

      const broadcastFilter = (filter || 'all') as 'all' | 'verified' | 'subscribed'

      const total = await countUsers(broadcastFilter)
      if (total === 0) {
        return NextResponse.json({ error: 'No recipients match the selected filter' }, { status: 400 })
      }

      console.log("[Admin Email] Sending broadcast to [email/route.ts:60]")

      const PAGE = 500
      let sent = 0
      let failed = 0
      const errors: string[] = []

      for (let offset = 0; offset < total; offset += PAGE) {
        const page = await getBroadcastRecipientsPage(broadcastFilter, PAGE, offset)
        if (page.length === 0) break
        const result = await sendBroadcastEmail(
          page.map(u => ({ email: u.email, name: u.name ?? undefined })),
          subject,
          bodyHtml
        )
        sent += result.sent
        failed += result.failed
        for (const e of result.errors) {
          if (errors.length < 10) errors.push(e)
        }
      }

      console.log("[Admin Email] Broadcast complete [email/route.ts:82]")

      return NextResponse.json({
        success: true,
        sent,
        failed,
        total,
        errors: errors.slice(0, 10),
      })
    }

    if (action === 'test') {
      const { subject, bodyHtml } = body

      if (!subject?.trim() || !bodyHtml?.trim()) {
        return NextResponse.json({ error: 'Subject and body are required' }, { status: 400 })
      }

      const result = await sendBroadcastEmail(
        [{ email: admin.email, name: admin.name }],
        `[TEST] ${subject}`,
        bodyHtml
      )

      return NextResponse.json({
        success: true,
        sent: result.sent,
        failed: result.failed,
        message: result.sent > 0 ? `Test email sent to ${admin.email}` : 'Failed to send test email',
      })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error: any) {
    console.error("[Admin Email] Error [email/route.ts:116]")
    return NextResponse.json({ error: 'Failed to process email request' }, { status: 500 })
  }
}
