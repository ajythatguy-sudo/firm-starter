import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, getAffiliateTaxForm } from '@/lib/db'
import { decryptAffiliateField } from '@/lib/affiliate-payment-crypto'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: { userId: string } }) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await ensureSchema()
    const tf = await getAffiliateTaxForm(params.userId)
    if (!tf || !tf.fileDataEnc) return NextResponse.json({ error: 'No tax form on file' }, { status: 404 })

    const b64 = decryptAffiliateField(tf.fileDataEnc)
    if (!b64) return NextResponse.json({ error: 'Unable to decrypt tax form' }, { status: 500 })
    const buf = Buffer.from(b64, 'base64')

    console.log("[AdminTaxFormDownload] [[userId]/route.ts:25]")

    const safeName = (tf.fileName || `${tf.formType || 'tax-form'}.pdf`).replace(/[^\w.\-]/g, '_')
    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': tf.contentType || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-store',
      },
    })
  } catch (error: any) {
    console.error('[AdminTaxFormDownload][GET FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to load tax form' }, { status: 500 })
  }
}
