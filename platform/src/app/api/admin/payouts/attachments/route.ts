import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getPayoutRequestById,
  createPayoutAttachment,
  getPayoutAttachmentsForPayout,
  ensureSchema,
  logWebhook,
} from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export const maxDuration = 30

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
const MAX_ATTACHMENTS_PER_PAYOUT = 20
const ALLOWED_CONTENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'application/pdf',
])

const UPLOAD_RATE_LIMIT = {
  maxRequests: 30,
  windowMs: 15 * 60 * 1000,
  message: 'Too many attachment uploads. Try again in 15 minutes.',
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const payoutId = searchParams.get('payoutId')
    if (!payoutId) return NextResponse.json({ error: 'payoutId required' }, { status: 400 })

    await ensureSchema()
    const attachments = await getPayoutAttachmentsForPayout(payoutId)
    return NextResponse.json({ attachments })
  } catch (error: any) {
    console.error('[PayoutAttachments] GET error:', error)
    return NextResponse.json({ error: error?.message || 'Failed to list attachments' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    const rl = await rateLimit(request, UPLOAD_RATE_LIMIT, payload.userId)
    if (rl) return rl

    await ensureSchema()

    const form = await request.formData()
    const payoutId = String(form.get('payoutId') || '').trim()
    const file = form.get('file')
    const note = String(form.get('note') || '').trim()

    if (!payoutId) return NextResponse.json({ error: 'payoutId required' }, { status: 400 })
    if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 })
    if (file.size === 0) return NextResponse.json({ error: 'File is empty' }, { status: 400 })
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({
        error: `File too large (${Math.round(file.size / 1024)} KB). Max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB per upload.`,
      }, { status: 413 })
    }
    const contentType = file.type || 'application/octet-stream'
    if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
      return NextResponse.json({
        error: `Unsupported file type: ${contentType}. Allowed: ${Array.from(ALLOWED_CONTENT_TYPES).join(', ')}`,
      }, { status: 415 })
    }

    const payout = await getPayoutRequestById(payoutId)
    if (!payout) return NextResponse.json({ error: `Payout ${payoutId} not found` }, { status: 404 })

    const existing = await getPayoutAttachmentsForPayout(payoutId)
    if (existing.length >= MAX_ATTACHMENTS_PER_PAYOUT) {
      return NextResponse.json({
        error: `Max ${MAX_ATTACHMENTS_PER_PAYOUT} attachments per payout. Delete one to free a slot.`,
      }, { status: 400 })
    }

    const arrayBuffer = await file.arrayBuffer()
    const dataBase64 = Buffer.from(arrayBuffer).toString('base64')

    const attachment = await createPayoutAttachment({
      payoutId,
      filename: file.name || `attachment-${Date.now()}`,
      contentType,
      fileSizeBytes: file.size,
      dataBase64,
      note: note || null,
      uploadedByEmail: admin.email,
    })

    if (!attachment) return NextResponse.json({ error: 'Failed to save attachment' }, { status: 500 })

    await logWebhook({
      source: 'admin-payout-attachment',
      entityId: payoutId,
      entityType: 'payout_request',
      payload: {
        admin: admin.email,
        attachmentId: attachment.id,
        filename: attachment.filename,
        contentType: attachment.contentType,
        fileSizeBytes: attachment.fileSizeBytes,
        note: attachment.note,
        payoutStatus: payout.status,
      },
      processed: true,
    }).catch(() => {})

    return NextResponse.json({ success: true, attachment })
  } catch (error: any) {
    console.error('[PayoutAttachments] POST error:', error)
    return NextResponse.json({ error: error?.message || 'Upload failed' }, { status: 500 })
  }
}
