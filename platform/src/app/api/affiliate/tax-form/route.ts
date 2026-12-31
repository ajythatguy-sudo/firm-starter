import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getAffiliateAvailableBalance,
  upsertAffiliateTaxForm,
  getAffiliateTaxForm,
  markUserTaxFormReceived,
  releaseHeldTaxPayouts,
} from '@/lib/db'
import { encryptAffiliateField, isEncryptedAffiliateField } from '@/lib/affiliate-payment-crypto'
import { sendAffiliateTaxFormReceivedEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_BYTES = 4 * 1024 * 1024

function authedUserId(request: NextRequest): string | null {
  const token = request.cookies.get('token')?.value
  if (!token) return null
  const payload = verifyToken(token)
  return payload?.userId || null
}

function sniffType(buf: Buffer): 'application/pdf' | 'image/png' | 'image/jpeg' | null {
  if (buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return 'application/pdf'
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  return null
}

export async function GET(request: NextRequest) {
  try {
    const userId = authedUserId(request)
    if (!userId) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    await ensureSchema()
    const user = await getUserById(userId)
    const tf = await getAffiliateTaxForm(userId)
    return NextResponse.json({
      onFile: !!user?.taxFormOnFile,
      formType: tf?.formType ?? user?.taxFormType ?? null,
      fileName: tf?.fileName ?? null,
      uploadedAt: tf?.uploadedAt ?? user?.taxFormReceivedAt ?? null,
    })
  } catch (error: any) {
    console.error('[AffTaxForm][GET FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to load tax form status' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = authedUserId(request)
    if (!userId) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    await ensureSchema()

    const user = await getUserById(userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    let form: FormData
    try {
      form = await request.formData()
    } catch {
      return NextResponse.json({ error: 'Expected multipart form data' }, { status: 400 })
    }

    const formType = String(form.get('formType') || '').toLowerCase()
    if (formType !== 'w9' && formType !== 'w8ben') {
      return NextResponse.json({ error: 'formType must be w9 or w8ben' }, { status: 400 })
    }

    const file = form.get('file')
    if (!file || typeof file === 'string') {
      return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })
    }
    const blob = file as File
    if (!blob.size) return NextResponse.json({ error: 'Uploaded file is empty' }, { status: 400 })
    if (blob.size > MAX_BYTES) {
      return NextResponse.json({ error: `File too large — max ${MAX_BYTES / (1024 * 1024)} MB` }, { status: 413 })
    }

    const buf = Buffer.from(await blob.arrayBuffer())
    const contentType = sniffType(buf)
    if (!contentType) {
      return NextResponse.json({ error: 'File must be a PDF, PNG, or JPEG' }, { status: 415 })
    }

    const enc = encryptAffiliateField(buf.toString('base64'))
    if (!enc || !isEncryptedAffiliateField(enc)) {
      console.error('[AffTaxForm] encryption unavailable — refusing to store tax document in plaintext')
      return NextResponse.json(
        { error: 'Secure document storage is temporarily unavailable. Please try again later or contact support.' },
        { status: 503 },
      )
    }

    const ext = contentType === 'application/pdf' ? 'pdf' : contentType === 'image/png' ? 'png' : 'jpg'
    const safeName = (blob.name || `${formType}.${ext}`).slice(0, 200)

    const saved = await upsertAffiliateTaxForm({
      userId,
      formType: formType as 'w9' | 'w8ben',
      fileName: safeName,
      contentType,
      fileSize: blob.size,
      fileDataEnc: enc,
    })
    if (!saved) return NextResponse.json({ error: 'Failed to save tax form' }, { status: 500 })

    await markUserTaxFormReceived(userId, formType as 'w9' | 'w8ben')

    const released = await releaseHeldTaxPayouts(userId)

    const owedForEmail = released.freedCents > 0 ? released.freedCents : await getAffiliateAvailableBalance(userId)
    if (user.email) {
      await sendAffiliateTaxFormReceivedEmail(user.email, user.name || '', owedForEmail / 100).catch(() => {})
    }

    console.log("[AffTaxForm] [tax-form/route.ts:121]"
    )

    return NextResponse.json({
      success: true,
      formType,
      releasedCount: released.count,
      freedUsd: released.freedCents / 100,
    })
  } catch (error: any) {
    console.error('[AffTaxForm][POST FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to upload tax form' }, { status: 500 })
  }
}
