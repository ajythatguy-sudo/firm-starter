import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { verifyPayoutApprovalPin } from '@/lib/payout-approval-pin'
import { getUserById, getPayoutRequestById, requeuePayoutAiEval, ensureSchema } from '@/lib/db'
import { evalAndProposeIfClaimable } from '@/lib/payout-ai-pipeline'
import { logClaudeEvent } from '@/lib/claude-events'
import { sendPayoutReopenedEmail } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  try {
    await ensureSchema()

    const authHeader = request.headers.get('authorization') ?? ''
    const isCronCall = !!process.env.CRON_SECRET && authHeader === `Bearer ${process.env.CRON_SECRET}`

    let adminId: string | null = null
    let adminEmail: string | null = null
    if (!isCronCall) {
      const token = request.cookies.get('token')?.value
      if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
      const payload = verifyToken(token)
      if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
      const admin = await getUserById(payload.userId)
      if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })
      adminId = admin.id
      adminEmail = admin.email ?? null

      const pinFailure = verifyPayoutApprovalPin(request)
      if (pinFailure) {
        console.log(`[requeue-eval] ${params.payoutId}: blocked by approval PIN gate (${pinFailure.gate})`)
        return NextResponse.json(
          { error: pinFailure.error, gate: pinFailure.gate },
          { status: pinFailure.status },
        )
      }
    }

    const payoutId = params.payoutId
    const payout = await getPayoutRequestById(payoutId)
    if (!payout) return NextResponse.json({ error: 'Payout not found' }, { status: 404 })

    const requeue = await requeuePayoutAiEval(payoutId, {
      allowConfirmedFraudAppeal: !isCronCall,
    })
    if (!requeue.requeued) {
      if (requeue.reason === 'not_found') {
        return NextResponse.json({ error: 'Payout not found' }, { status: 404 })
      }
      if (requeue.reason === 'confirmed_fraud_admin_required') {
        return NextResponse.json({
          error: 'Confirmed-fraud evaluations can only be requeued by an authenticated admin after appeal review.',
          gate: requeue.reason,
        }, { status: 403 })
      }
      if (requeue.reason === 'fraud_denial_email_in_flight') {
        return NextResponse.json({
          error: 'The confirmed-fraud denial email is actively being delivered. Wait for that attempt to finish before opening an appeal so a stale worker cannot email after the payout is reopened.',
          gate: requeue.reason,
        }, { status: 409 })
      }
      return NextResponse.json({
        error: requeue.reason === 'payment_rail_in_flight'
          ? 'This payout has a claimed or potentially in-flight payment rail. Stop and reconcile the rail before requeueing compliance evaluation.'
          : 'The payout changed while the appeal was being opened. Refresh and try again.',
        gate: requeue.reason,
      }, { status: 409 })
    }
    const wasRejected = requeue.previousStatus === 'rejected'

    if (wasRejected && !isCronCall) {
      ;(async () => {
        try {
          const trader = await getUserById(payout.userId)
          if (trader?.email) {
            await sendPayoutReopenedEmail(trader.email, trader.name || 'there', Number(payout.amount))
          }
        } catch (err) {
          console.error("[requeue-eval] reopen email failed [requeue-eval/route.ts:84]")
        }
      })()
    }

    await logClaudeEvent({
      type: 'admin_dm_posted',
      surface: 'auto_hold_verification',
      userId: adminId ?? undefined,
      data: {
        payoutRequestId: payoutId,
        action: 'manual_requeue_eval',
        triggered_by_admin: adminEmail ?? adminId ?? 'cron-bearer',
      },
    }).catch(() => {})

    const origin = process.env.NEXT_PUBLIC_APP_URL || `${request.nextUrl.protocol}//${request.nextUrl.host}`
    const result = await evalAndProposeIfClaimable(payoutId, origin).catch(err => {
      console.error('[requeue-eval] inline run failed:', err?.message)
      return { outcome: 'eval_failed' as const, reason: err?.message ?? 'inline run failed' }
    })

    return NextResponse.json({
      success: true,
      payoutId,
      requeued: true,
      inline_result: result,
    })
  } catch (error: any) {
    console.error('[requeue-eval] Error:', error)
    return NextResponse.json({ error: error?.message || 'Requeue failed' }, { status: 500 })
  }
}
