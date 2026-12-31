import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, createPayment } from '@/lib/db'
import {
  rateLimit,
  RateLimitPresets,
  chargeCooldownActive,
  recordChargeDecline,
  claimChargeDup,
  releaseChargeDup,
} from '@/lib/rate-limit'
import { chargeBudgetGuard, recordChargeDeclineGlobal } from '@/lib/charge-budget'
import { clientIpFrom } from '@/lib/turnstile'
import {
  startL2Subscription,
  recordL2Active,
  activateL2Feeds,
  L2_PRICE_USD,
} from '@/lib/l2-billing'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }
    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rl = await rateLimit(
      request,
      { maxRequests: 5, windowMs: 60_000, message: 'Too many upgrade attempts. Please wait a minute.' },
      payload.userId,
    )
    if (rl) return rl

    const body = await request.json().catch(() => ({} as any))
    const dataDescriptor = String(body?.dataDescriptor || '')
    const dataValue = String(body?.dataValue || '')
    if (!dataDescriptor || !dataValue) {
      return NextResponse.json({ error: 'Missing payment token (Accept.js dataDescriptor/dataValue)' }, { status: 400 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.l2DataActive && user.l2DataExpiresAt) {
      const expiresMs = new Date(user.l2DataExpiresAt).getTime()
      if (Number.isFinite(expiresMs) && expiresMs > Date.now()) {
        return NextResponse.json({
          error: 'L2 subscription already active',
          status: 'already_active',
          expiresAt: user.l2DataExpiresAt,
        }, { status: 409 })
      }
    }

    const cooldown = await chargeCooldownActive(request, user.email)
    if (cooldown) return cooldown

    const budgetGuard = await chargeBudgetGuard()
    if (budgetGuard) return budgetGuard

    const chargeSignature = ['l2', user.id].join('|')
    const dupBlocked = await claimChargeDup(user.email, chargeSignature)
    if (dupBlocked) return dupBlocked

    let chargeResult
    try {
      chargeResult = await startL2Subscription({
        userId: user.id,
        email: user.email,
        dataDescriptor,
        dataValue,

        customerIP: clientIpFrom(request),
      })
    } catch (chargeErr: any) {

      await recordChargeDecline(request, user.email)
      await recordChargeDeclineGlobal()

      const rc = chargeErr?.declineInfo?.responseCode
      if (rc === '2' || rc === '3') {
        await releaseChargeDup(user.email, chargeSignature)
      } else {
        console.warn('[L2 Start] duplicate-charge claim NOT released (held/ambiguous/no-rc outcome) — kept to prevent a duplicate charge', { userId: user.id, responseCode: rc ?? null })
      }
      console.error('[L2 Start] charge failed for user', user.id, ':', chargeErr?.message || chargeErr)
      return NextResponse.json({
        error: chargeErr?.message || 'Card was declined. Please try a different card.',
      }, { status: 402 })
    }

    try {
      await recordL2Active({
        userId: user.id,
        customerProfileId: chargeResult.customerProfileId,
        paymentProfileId: chargeResult.paymentProfileId,
      })
    } catch (dbErr: any) {

      console.error('[L2 Start] CRITICAL: charged but DB update failed for user', user.id, '— transId:', chargeResult.transId, 'customerProfileId:', chargeResult.customerProfileId, 'paymentProfileId:', chargeResult.paymentProfileId, 'err:', dbErr?.message)
      return NextResponse.json({
        error: 'Payment processed but account update failed. Contact support@example.com with reference ' + chargeResult.refId,
        status: 'paid_but_unrecorded',
        refId: chargeResult.refId,
      }, { status: 500 })
    }

    await releaseChargeDup(user.email, chargeSignature)

    await createPayment({
      oderId: chargeResult.refId,
      userId: user.id,
      amount: Math.round(L2_PRICE_USD * 100),
      currency: 'usd',
      status: 'succeeded',
      paymentType: 'l2_subscription',
    }).catch(err => console.error('[L2 Start] createPayment (non-fatal):', err?.message))

    let volStatus: 'active' | 'pending_vol' | 'awaiting_agreement' = 'active'
    let dxAgreementLink: string | null = null
    try {
      const activation = await activateL2Feeds(user.volumetricaUserId)
      if (!activation.ok) {
        console.error('[L2 Start] Vol activation failed (trader charged, will retry via cron) for user', user.id, ':', activation.reason)
        volStatus = 'pending_vol'
      } else if (activation.dxAgreementSigned === false) {
        volStatus = 'awaiting_agreement'
        dxAgreementLink = activation.dxAgreementLink || null
      }
    } catch (volErr: any) {
      console.error('[L2 Start] Vol activation threw for user', user.id, ':', volErr?.message || volErr)
      volStatus = 'pending_vol'
    }

    return NextResponse.json({
      status: volStatus,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      refId: chargeResult.refId,
      transId: chargeResult.transId,
      amountUsd: L2_PRICE_USD,
      dxAgreementLink,
    })
  } catch (error: any) {
    console.error('[L2 Start] unexpected error:', error?.message || error)
    return NextResponse.json({ error: 'Unexpected error. Please try again.' }, { status: 500 })
  }
}
