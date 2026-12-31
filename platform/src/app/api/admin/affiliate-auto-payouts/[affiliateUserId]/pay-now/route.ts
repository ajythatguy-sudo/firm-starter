import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { verifyPayoutApprovalPin } from '@/lib/payout-approval-pin'
import { getUserById } from '@/lib/db'
import { payAffiliateNow } from '@/lib/affiliate-auto-payout-core'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { affiliateUserId: string } }) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const pinFailure = verifyPayoutApprovalPin(request)
    if (pinFailure) {
      console.log(`[AffPayNow] blocked by approval PIN gate (${pinFailure.gate})`)
      return NextResponse.json(
        { error: pinFailure.error, gate: pinFailure.gate },
        { status: pinFailure.status },
      )
    }

    const affiliateUserId = params.affiliateUserId
    if (!affiliateUserId) return NextResponse.json({ error: 'affiliateUserId required' }, { status: 400 })

    const result = await payAffiliateNow({ affiliateUserId, triggeredBy: admin.email ?? admin.id })

    if (result.ok) {
      console.log("[AffPayNow] [pay-now/route.ts:33]")
      return NextResponse.json({
        success: true,
        payoutId: result.payoutId,
        amountUsd: result.amountCents / 100,
        message: 'Handed to Mercury — awaiting second-approver 2FA in the Mercury app.',
      })
    }

    const status = result.status === 'blocked' ? 422 : 502
    return NextResponse.json({ error: result.reason, blocked: result.status === 'blocked' }, { status })
  } catch (error: any) {
    console.error('[AffPayNow][POST FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to process pay-now' }, { status: 500 })
  }
}
