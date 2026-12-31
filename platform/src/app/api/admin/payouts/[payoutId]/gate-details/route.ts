import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getPayoutRequestById } from '@/lib/db'
import { getUserPayoutGateBreakdown } from '@/lib/payout-eligibility'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user || !user.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const payout = await getPayoutRequestById(params.payoutId)
    if (!payout) {
      return NextResponse.json({ error: 'Payout request not found' }, { status: 404 })
    }

    const breakdown = await getUserPayoutGateBreakdown(payout.userId, payout.createdAt)

    const gateDenyReason = !breakdown.eligible
      ? `Pre-pay gate: account not eligible at pay-time (${breakdown.reason}; best ${breakdown.bestTradingDays}/${breakdown.minTradingDays} trading, ${breakdown.bestWinningDays}/${breakdown.minWinningDays} winning days). Payout denied.`
      : null

    return NextResponse.json({
      payoutId: payout.id,
      payoutAmount: payout.amount,

      anchorBasis: payout.createdAt,

      gateWouldDeny: !breakdown.eligible,
      gateDenyReason,
      breakdown,
    })
  } catch (error: any) {
    console.error('[Admin] Payout gate-details error:', error)
    return NextResponse.json(
      { error: error?.message || 'Failed to compute pre-pay gate details' },
      { status: 500 },
    )
  }
}
