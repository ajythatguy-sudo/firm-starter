import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getAccountById,
  getLatestAccountAgreement,
  getAccountAgreementById,
  ensureSchema,
} from '@/lib/db'
import { renderAgreementPdf, agreementPdfFilename } from '@/lib/cert-render'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { accountId: string } },
) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const account = await getAccountById(params.accountId)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    if (account.userId !== user.id && !user.isAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const agreementId = request.nextUrl.searchParams.get('id')
    const agreement = agreementId
      ? await getAccountAgreementById(agreementId)
      : await getLatestAccountAgreement(account.id)

    if (!agreement) {
      return NextResponse.json({ error: 'No signed agreement on file for this account.' }, { status: 404 })
    }

    if (agreementId && agreement.accountId !== account.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const pdf = await renderAgreementPdf({
      agreementText: agreement.agreementText,
      signatureName: agreement.signatureName,
      acceptedAtISO: agreement.acceptedAt,
      accountId: account.volumetricaAccountId || account.id,
      orderNumber: agreement.orderNumber,
      agreementVersion: agreement.agreementVersion,
      agreementSha256: agreement.agreementSha256,
      accountHolderName: agreement.accountHolderName,
      ipAddress: agreement.ipAddress,
    })
    if (!pdf) return NextResponse.json({ error: 'Failed to render agreement PDF.' }, { status: 500 })

    const filename = agreementPdfFilename(account.volumetricaAccountId || account.id)
    const disposition = request.nextUrl.searchParams.get('download') ? 'attachment' : 'inline'

    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${disposition}; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error: any) {
    console.error('[agreement pdf] GET error:', error?.message || error)
    return NextResponse.json({ error: 'Failed to render agreement PDF.' }, { status: 500 })
  }
}
