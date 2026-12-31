import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getUserById,
  getAffiliatePayoutById,
  resolveStuckCommissionCreditClaim,
  logWebhook,
} from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    await assertPayoutMoneyAuthoritySchemaReady()

    const body = await request.json().catch(() => ({}))
    const payoutId: string | undefined = typeof body.payoutId === 'string' ? body.payoutId.trim() : undefined
    const notes: string = typeof body.notes === 'string' ? body.notes.trim() : ''

    if (!payoutId) {
      return NextResponse.json({ error: 'payoutId required' }, { status: 400 })
    }

    const payout = await getAffiliatePayoutById(payoutId)
    if (!payout) {
      return NextResponse.json({ error: `Affiliate payout ${payoutId} not found` }, { status: 404 })
    }
    if (payout.payoutKind !== 'commission_credit') {
      return NextResponse.json(
        { error: `Payout ${payoutId} is not a commission-credit row (kind=${payout.payoutKind || 'cash'}). This route only resolves stuck credit claims.` },
        { status: 400 },
      )
    }
    if (payout.grantedAccountId) {

      return NextResponse.json(
        {
          error: `Credit row ${payoutId} already has a granted account (${payout.grantedAccountId}) — it is not stuck. To reverse the grant use /api/admin/affiliate-credit/revoke.`,
          grantedAccountId: payout.grantedAccountId,
        },
        { status: 409 },
      )
    }
    if (payout.status !== 'processing') {

      return NextResponse.json(
        {
          error: `Credit row ${payoutId} is '${payout.status}', not 'processing' — nothing stuck to resolve.`,
          status: payout.status,
        },
        { status: 409 },
      )
    }

    const resolved = await resolveStuckCommissionCreditClaim(payoutId)
    if (!resolved.resolved) {

      const current = await getAffiliatePayoutById(payoutId)
      return NextResponse.json(
        {
          error: `Could not resolve ${payoutId} — it changed state concurrently (now '${current?.status || 'unknown'}'${current?.grantedAccountId ? `, account ${current.grantedAccountId}` : ''}). Re-check before acting.`,
          status: current?.status || null,
          grantedAccountId: current?.grantedAccountId || null,
        },
        { status: 409 },
      )
    }

    const finalizedRecovered = resolved.action === 'finalized-recovered'
    const statusAfter = finalizedRecovered ? 'paid' : 'failed'

    await logWebhook({
      source: 'admin-affiliate-credit-resolve-stuck',
      entityId: payoutId,
      entityType: 'affiliate_payout',
      statusBefore: 'processing',
      statusAfter,
      payload: {
        admin: admin.email,
        notes: notes || null,
        affiliateUserId: payout.affiliateUserId,
        amountCents: payout.amount,
        grantedAccountSize: payout.grantedAccountSize,
        grantedBillingStyle: payout.grantedBillingStyle,
        creditIdempotencyToken: payout.creditIdempotencyToken,

        action: resolved.action,
        commissionRestored: resolved.restored,
        restoredCents: resolved.restoredCents,
        grantedAccountId: finalizedRecovered ? resolved.accountId : null,
      },
      processed: true,
    }).catch(() => {})

    console.log("Application diagnostic [resolve-stuck/route.ts:106]"
    )

    const message = finalizedRecovered
      ? `Stuck credit claim recovered (processing -> paid). The eval account (${resolved.accountId}) WAS minted but never finalized, so the claim has been FINALIZED and the account stamped — NO balance restore (the affiliate received the account they paid for). Verify the account is the intended one (a false-match is logged as [ALERT]).`
      : resolved.restored
        ? `Stuck credit claim resolved (processing -> failed). The consume HAD settled and NO minted account was found, so the affiliate's balance was AUTO-RESTORED ($${(resolved.restoredCents / 100).toFixed(2)}) via a compensating commission. The affiliate is unblocked for new credit redemptions AND their monthly cash payout. STILL verify MANUALLY in Volumetrica that no orphan eval slipped past the account-match.`
        : 'Stuck credit claim resolved (processing -> failed). commission_consumed_at was NULL, so NOTHING was consumed and no balance restore was needed. The affiliate is unblocked for new credit redemptions AND their monthly cash payout.'

    return NextResponse.json({
      success: true,
      payoutId,
      status: statusAfter,
      action: resolved.action,
      payout: resolved.payout,
      commissionRestored: resolved.restored,
      restoredCents: resolved.restoredCents,
      grantedAccountId: finalizedRecovered ? resolved.accountId : null,
      message,
      verifyManually: {
        accountMinted: finalizedRecovered
          ? 'Confirm the auto-matched account is correct (a false-match is logged loudly as [ALERT]).'
          : 'Check Volumetrica + accounts for an orphan eval minted by this affiliate near created_at; disable it if it was provisioned without finalize (the account-match should have caught it).',
      },
    })
  } catch (error: any) {

    console.error('[AdminAffiliateCreditResolveStuck][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Resolve failed — support has been notified.' }, { status: 500 })
  }
}
