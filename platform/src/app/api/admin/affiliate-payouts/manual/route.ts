import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { verifyPayoutApprovalPin } from '@/lib/payout-approval-pin'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getUserById,
  getAffiliateAvailableBalance,
  createManualAffiliatePayout,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const pinFailure = verifyPayoutApprovalPin(request)
    if (pinFailure) {
      console.log(`[AffPayoutManual] blocked by approval PIN gate (${pinFailure.gate})`)
      return NextResponse.json(
        { error: pinFailure.error, gate: pinFailure.gate },
        { status: pinFailure.status },
      )
    }

    await assertPayoutMoneyAuthoritySchemaReady()

    const body = await request.json()
    const affiliateUserId: string = body.affiliateUserId
    const amountUsd = Number(body.amountUsd)
    const method = String(body.method ?? '').trim()
    const reference = String(body.reference ?? '').trim()
    const notes: string | undefined = body.notes

    if (!affiliateUserId) return NextResponse.json({ error: 'affiliateUserId required' }, { status: 400 })
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      return NextResponse.json({ error: 'amountUsd must be a positive number' }, { status: 400 })
    }
    const normalizedMethod = method.toLowerCase()
    const paymentRail = normalizedMethod === 'wise'
      ? 'wise'
      : normalizedMethod === 'ach' || normalizedMethod === 'mercury'
        ? 'mercury'
        : null
    if (!paymentRail) {
      return NextResponse.json(
        { error: 'Manual paid records require a typed ACH/Mercury or Wise rail. Crypto, Other, manual, and ambiguous wire references remain held for review.' },
        { status: 422 },
      )
    }
    if (!reference || body.operatorAttested !== true) {
      return NextResponse.json(
        { error: 'Provider reference and affirmative operator attestation are required.' },
        { status: 422 },
      )
    }

    const affiliate = await getUserById(affiliateUserId)
    if (!affiliate) return NextResponse.json({ error: 'Affiliate user not found' }, { status: 404 })

    const amountCents = Math.round(amountUsd * 100)
    const available = await getAffiliateAvailableBalance(affiliateUserId)
    if (amountCents > available) {
      return NextResponse.json(
        { error: `Amount $${amountUsd.toFixed(2)} exceeds the affiliate's available balance of $${(available / 100).toFixed(2)}.` },
        { status: 422 },
      )
    }

    const payout = await createManualAffiliatePayout({
      affiliateUserId,
      amount: amountCents,
      payoutMethod: method,
      adminNotes: notes ? `[manual] ${notes}` : `[manual] recorded by ${admin.email}`,
      attestation: {
        actorId: admin.id,
        actorEmail: admin.email,
        paymentRail,
        providerReference: reference,
        sentAt: String(body.sentAt ?? ''),
        affirmativelyAttested: true,
      },
    })
    if (!payout) {
      return NextResponse.json(
        { error: 'The exact attested amount is no longer fully available, or this affiliate has another money reservation. Nothing was recorded; reconcile the provider payment before retrying.' },
        { status: 409 },
      )
    }

    const insertedCents = Math.round(Number(payout.amount))
    console.log("[AffPayoutManual] atomically recorded and settled $ [manual/route.ts:97]")

    return NextResponse.json({
      success: true,
      payout,
      settledCommissionsCents: insertedCents,
    })
  } catch (error: any) {
    console.error('[AffPayoutManual][POST FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to record manual payout' }, { status: 500 })
  }
}
