import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { verifyPayoutApprovalPin } from '@/lib/payout-approval-pin'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getUserById,
  getAffiliatePayoutById,
  updateAffiliatePayout,
  recordAffiliatePayoutExternalPayment,
} from '@/lib/db'
import {
  sendAffiliatePayoutApprovedEmail,
  sendAffiliatePayoutPaidEmail,
  sendAffiliatePayoutRejectedEmail,
} from '@/lib/email'

export const dynamic = 'force-dynamic'

type Action = 'approve' | 'markPaid' | 'reject' | 'editAmount'

export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await assertPayoutMoneyAuthoritySchemaReady()

    const body = await request.json()
    const action = body.action as Action
    const adminNotes: string | undefined = body.adminNotes
    const providerReference = String(body.providerReference ?? body.txnReference ?? '').trim()

    if (action === 'approve' || action === 'markPaid') {
      const pinFailure = verifyPayoutApprovalPin(request)
      if (pinFailure) {
        console.log(`[AffPayoutAdmin] ${params.id}: '${action}' blocked by approval PIN gate (${pinFailure.gate})`)
        return NextResponse.json(
          { error: pinFailure.error, gate: pinFailure.gate },
          { status: pinFailure.status },
        )
      }
    }

    const payout = await getAffiliatePayoutById(params.id)
    if (!payout) return NextResponse.json({ error: 'Payout not found' }, { status: 404 })

    if (payout.payoutKind === 'commission_credit') {
      return NextResponse.json(
        {
          error: 'This is a commission-credit redemption, not a cash payout. Use /api/admin/affiliate-credit/resolve-stuck or /api/admin/affiliate-credit/revoke.',
        },
        { status: 400 },
      )
    }

    if (payout.status === 'paid') {
      return NextResponse.json(
        { error: 'Paid payouts are terminal. To reverse, create a negative-amount commission adjustment.' },
        { status: 400 },
      )
    }

    const affiliate = await getUserById(payout.affiliateUserId)
    if (!affiliate) return NextResponse.json({ error: 'Affiliate user not found' }, { status: 404 })

    let updated
    switch (action) {
      case 'approve': {
        if (payout.status !== 'pending') {
          return NextResponse.json({ error: `Cannot approve a payout in status: ${payout.status}` }, { status: 400 })
        }
        updated = await updateAffiliatePayout(params.id, {
          status: 'approved',
          approvedBy: admin.id,
          ...(adminNotes !== undefined ? { adminNotes } : {}),
        })
        if (!updated) return NextResponse.json({ error: 'Approval transition did not commit.' }, { status: 409 })
        sendAffiliatePayoutApprovedEmail(
          affiliate.email,
          affiliate.name,
          payout.amount / 100,
          payout.payoutMethod || 'ach',
        ).catch(err => console.error("[AffPayoutAdmin] approved email failed [[id]/route.ts:89]"))
        break
      }
      case 'markPaid': {
        if (payout.status !== 'approved') {
          return NextResponse.json({ error: `Cannot mark paid from status: ${payout.status} (must be approved first)` }, { status: 400 })
        }
        if (body.operatorAttested !== true || !providerReference) {
          return NextResponse.json(
            { error: 'A provider reference and affirmative operator attestation are required.' },
            { status: 422 },
          )
        }
        const paymentRail = body.paymentRail === 'wise' ? 'wise'
          : body.paymentRail === 'mercury' ? 'mercury' : null
        if (!paymentRail) {
          return NextResponse.json(
            { error: 'An explicit Mercury or Wise payment rail is required.' },
            { status: 422 },
          )
        }
        updated = await recordAffiliatePayoutExternalPayment({
          payoutId: params.id,
          adminNotes: adminNotes ?? null,
          attestation: {
            actorId: admin.id,
            actorEmail: admin.email,
            paymentRail,
            providerReference,
            sentAt: String(body.sentAt ?? ''),
            affirmativelyAttested: true,
          },
        })
        if (!updated) {
          return NextResponse.json({ error: 'Payout not found.' }, { status: 404 })
        }
        console.log(`[AffPayoutAdmin] markPaid ${params.id}: receipt, paid transition, and commission settlement committed atomically`)
        sendAffiliatePayoutPaidEmail(
          affiliate.email,
          affiliate.name,
          payout.amount / 100,
          payout.payoutMethod || 'ach',
          providerReference,
        ).catch(err => console.error("[AffPayoutAdmin] paid email failed [[id]/route.ts:132]"))
        break
      }
      case 'reject': {
        if (payout.status === 'paid' || payout.status === 'rejected') {
          return NextResponse.json({ error: `Cannot reject a payout in status: ${payout.status}` }, { status: 400 })
        }
        if (payout.mercuryRequestId || payout.wiseTransferId
            || payout.mercurySendStatus || payout.wiseSendStatus) {
          return NextResponse.json(
            { error: 'A provider attempt exists. This payout stays reserved until exact terminal not-sent evidence is recorded.' },
            { status: 409 },
          )
        }
        const reason = adminNotes?.trim() || 'No reason provided'
        updated = await updateAffiliatePayout(params.id, {
          status: 'rejected',
          adminNotes: reason,
        })
        if (!updated) return NextResponse.json({ error: 'Rejection transition did not commit.' }, { status: 409 })
        sendAffiliatePayoutRejectedEmail(
          affiliate.email,
          affiliate.name,
          payout.amount / 100,
          reason,
        ).catch(err => console.error("[AffPayoutAdmin] rejected email failed [[id]/route.ts:157]"))
        break
      }
      case 'editAmount': {

        if (payout.status === 'rejected') {
          return NextResponse.json({ error: 'Cannot edit a rejected payout.' }, { status: 400 })
        }

        if (payout.mercuryRequestId || payout.wiseTransferId
            || payout.mercurySendStatus || payout.wiseSendStatus
            || payout.mercurySendTerminalAt || payout.wiseSendTerminalAt) {
          return NextResponse.json(
            { error: 'Cannot edit amount after a Mercury or Wise provider handoff has begun.' },
            { status: 409 },
          )
        }
        const newAmountUsd = Number(body.amountUsd)
        if (!Number.isFinite(newAmountUsd) || newAmountUsd <= 0) {
          return NextResponse.json({ error: 'amountUsd must be a positive number' }, { status: 400 })
        }
        updated = await updateAffiliatePayout(params.id, {
          amount: Math.round(newAmountUsd * 100),
          ...(adminNotes !== undefined ? { adminNotes } : {}),
        })
        break
      }
      default:
        return NextResponse.json({ error: 'Invalid action. Use approve, markPaid, reject, or editAmount' }, { status: 400 })
    }

    if (!updated) {
      return NextResponse.json({ error: 'Update failed' }, { status: 500 })
    }

    return NextResponse.json({ success: true, payout: updated })
  } catch (error: any) {
    console.error('[AffPayoutAdmin][PATCH FAIL]', { code: error?.code, message: error?.message, stack: error?.stack })
    return NextResponse.json({ error: 'Failed to update affiliate payout' }, { status: 500 })
  }
}
