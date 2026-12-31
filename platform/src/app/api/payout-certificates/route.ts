import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { listPayoutCertificatesByUserId } from '@/lib/db'
import { formatPayoutDisplayId } from '@/lib/issue-payout-cert'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const rows = await listPayoutCertificatesByUserId(payload.userId)

    const lifetimeRow = rows.find(c => c.payoutRequestId == null)
    const traderName = (lifetimeRow?.traderName || rows[0]?.traderName || '').trim() || null
    const certs = rows.map(c => ({
      id: c.id,
      verificationToken: c.verificationToken,
      amount: c.lifetimeAmount,
      payoutId: c.payoutRequestId ? formatPayoutDisplayId(c.payoutRequestId) : null,
      issuedAt: c.issuedAt,
      localAmount: c.localAmount,
      localCurrency: c.localCurrency,
    }))

    return NextResponse.json({ certs, traderName })
  } catch (error: any) {
    console.error('[payout-certificates] GET error:', error)
    return NextResponse.json({ error: 'Failed to load certificates' }, { status: 500 })
  }
}
