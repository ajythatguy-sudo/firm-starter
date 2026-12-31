import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getPayoutAttachmentWithData,
  deletePayoutAttachment,
  ensureSchema,
  logWebhook,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { attachmentId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    await ensureSchema()
    const attachment = await getPayoutAttachmentWithData(params.attachmentId)
    if (!attachment) return NextResponse.json({ error: 'Attachment not found' }, { status: 404 })

    const buffer = Buffer.from(attachment.dataBase64, 'base64')
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': attachment.contentType,
        'Content-Disposition': `inline; filename="${encodeURIComponent(attachment.filename)}"`,
        'Content-Length': String(buffer.byteLength),
        'Cache-Control': 'private, max-age=300',
      },
    })
  } catch (error: any) {
    console.error('[PayoutAttachment] GET error:', error)
    return NextResponse.json({ error: error?.message || 'Failed to fetch attachment' }, { status: 500 })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { attachmentId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    await ensureSchema()
    const attachment = await getPayoutAttachmentWithData(params.attachmentId)
    if (!attachment) return NextResponse.json({ error: 'Attachment not found' }, { status: 404 })

    const removed = await deletePayoutAttachment(params.attachmentId)
    if (!removed) return NextResponse.json({ error: 'Delete failed' }, { status: 500 })

    await logWebhook({
      source: 'admin-payout-attachment-delete',
      entityId: attachment.payoutId,
      entityType: 'payout_request',
      payload: {
        admin: admin.email,
        attachmentId: params.attachmentId,
        filename: attachment.filename,
        fileSizeBytes: attachment.fileSizeBytes,
      },
      processed: true,
    }).catch(() => {})

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[PayoutAttachment] DELETE error:', error)
    return NextResponse.json({ error: error?.message || 'Delete failed' }, { status: 500 })
  }
}
