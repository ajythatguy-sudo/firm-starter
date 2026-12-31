import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getPayoutCertificateByToken, getUserById } from '@/lib/db'
import {
  renderPayoutAchievementPdf,
  payoutAchievementFilename,
  renderLifetimeAchievementPdf,
  lifetimeAchievementFilename,
} from '@/lib/cert-render'
import { formatPayoutDisplayId } from '@/lib/issue-payout-cert'

export const dynamic = 'force-dynamic'

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://example.com'

export async function GET(request: NextRequest, { params }: { params: { token: string } }) {
  try {
    const authToken = request.cookies.get('token')?.value
    if (!authToken) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(authToken)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const cert = await getPayoutCertificateByToken(params.token)
    if (!cert) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (cert.revokedAt) {
      return NextResponse.json({ error: 'Certificate revoked' }, { status: 410 })
    }

    if (cert.userId !== payload.userId) {
      const requester = await getUserById(payload.userId)
      if (!requester?.isAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const verifyUrl = `${APP_URL}/verify/cert/${encodeURIComponent(cert.verificationToken)}`
    const issuanceDate = new Date(cert.issuedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })

    let pdf: Buffer | null
    let filename: string
    if (cert.payoutRequestId) {
      const payoutDisplayId = formatPayoutDisplayId(cert.payoutRequestId)
      pdf = await renderPayoutAchievementPdf({
        traderName: cert.traderName,
        amount: cert.lifetimeAmount,
        payoutId: payoutDisplayId,
        verifyUrl,
        issuanceDate,
        isTest: cert.isTest,

        localAmount: cert.localAmount != null && cert.localCurrency
          ? { amount: cert.localAmount, currency: cert.localCurrency }
          : undefined,
      })
      filename = payoutAchievementFilename(cert.traderName, payoutDisplayId)
    } else {
      const certId = `RFL-${(cert.verificationToken || '').slice(-8).toUpperCase() || 'LIFETIME'}`
      pdf = await renderLifetimeAchievementPdf({
        traderName: cert.traderName,
        lifetimeAmount: cert.lifetimeAmount,
        certId,
        verifyUrl,
        issuanceDate,
        isTest: cert.isTest,
      })
      filename = lifetimeAchievementFilename(cert.traderName)
    }
    if (!pdf) return NextResponse.json({ error: 'Render failed' }, { status: 500 })

    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error: any) {
    console.error('[payout-certificates pdf] GET error:', error)
    return NextResponse.json({ error: 'Failed to render certificate' }, { status: 500 })
  }
}
