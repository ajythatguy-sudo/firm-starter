import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { verifyPayoutApprovalPin } from '@/lib/payout-approval-pin'
import { getUserById } from '@/lib/db'
import { dispatchAffiliatePayoutToBot } from '@/lib/affiliate-payout-dispatch'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const authHeader = request.headers.get('authorization') ?? ''
    const isCronCall = !!process.env.CRON_SECRET && authHeader === `Bearer ${process.env.CRON_SECRET}`

    let triggeredBy = 'cron'
    if (!isCronCall) {
      const token = request.cookies.get('token')?.value
      if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
      const payload = verifyToken(token)
      if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
      const admin = await getUserById(payload.userId)
      if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

      const pinFailure = verifyPayoutApprovalPin(request)
      if (pinFailure) {
        console.log(`[affiliate mercury-send] ${params.id}: blocked by approval PIN gate (${pinFailure.gate})`)
        return NextResponse.json(
          { error: pinFailure.error, gate: pinFailure.gate },
          { status: pinFailure.status },
        )
      }
      triggeredBy = admin.email ?? 'admin'
    }

    const result = await dispatchAffiliatePayoutToBot(params.id, { triggeredBy })
    if (!result.ok) {
      return NextResponse.json({ error: result.error ?? 'Dispatch failed' }, { status: result.status })
    }
    return NextResponse.json({
      success: true,
      message: 'Affiliate payout handed to Mercury. Awaiting second-approver 2FA in the Mercury app.',
    })
  } catch (error: any) {
    console.error('[affiliate mercury-send] Error:', error)
    return NextResponse.json({ error: error?.message ?? 'Failed' }, { status: 500 })
  }
}
