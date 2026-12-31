import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getUserByAffiliateCode,
  createInstasettleOrder,
  getInstasettleOrderById,
  setAuthnetTransId,
  ensureSchema,
} from '@/lib/db'
import { chargeWithNonce } from '@/lib/authnet'
import { completeTradeseaPurchase } from '@/lib/order-completion'
import { chargeCooldownActive, recordChargeDecline, claimChargeDup, releaseChargeDup } from '@/lib/rate-limit'
import { chargeBudgetGuard, recordChargeDeclineGlobal } from '@/lib/charge-budget'
import { clientIpFrom } from '@/lib/turnstile'
import {
  getTradeseaStandardEvalPrice,
  type TradeseaSizeKey,
} from '@/lib/tradesea-pricing'
import {
  canAcceptTradeseaCustomerPurchase,
  getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED,
} from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

function generateOrderId(): string {
  return `cr_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`
}

function generateAuthnetRefId(): string {
  return 'rl' + crypto.randomBytes(9).toString('hex')
}

export async function POST(request: NextRequest) {
  if (!canAcceptTradeseaCustomerPurchase()) {
    const decision = getTradeseaReleaseDecision('new_eval_purchase')
    console.log(`[api/checkout/tradesea] blocked reason=${decision.reason} ceiling=${decision.ceiling}`)
    return NextResponse.json(TRADESEA_CUSTOMER_PURCHASE_DISABLED, { status: 503 })
  }

  const t0 = Date.now()
  try {

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    if (user.caseFrozenAt) {
      console.warn('[api/checkout/tradesea] case-frozen user blocked', user.id)
      return NextResponse.json(
        { error: 'This account is not eligible for new purchases. Please contact support@example.com.', purchaseBlocked: true },
        { status: 403 },
      )
    }

    if (!user.name || !user.surname) {
      return NextResponse.json({
        error: 'Please complete your profile (name + surname required) before purchasing a Tradesea account.',
        code: 'profile_incomplete',
      }, { status: 400 })
    }

    const cooldown = await chargeCooldownActive(request, user.email)
    if (cooldown) return cooldown

    const budgetGuard = await chargeBudgetGuard()
    if (budgetGuard) return budgetGuard

    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    const sizeKey: TradeseaSizeKey | undefined = body?.sizeKey
    const billingStyle = body?.billingStyle || 'standard'
    const paymentMethod = body?.paymentMethod || 'card'
    const rawAffiliateCode = body?.affiliateCode ?? null
    const couponId = body?.couponId ?? null
    const platform = body?.platform ?? null

    const accountStyle: 'track' | 'street' = (body?.accountStyle ?? body?.style) === 'street' ? 'street' : 'track'

    const validSizeKeys: TradeseaSizeKey[] = ['25k', '50k', '100k', '150k']
    if (!sizeKey || !validSizeKeys.includes(sizeKey)) {
      return NextResponse.json({ error: 'sizeKey must be one of 25k, 50k, 100k, 150k' }, { status: 400 })
    }
    if (billingStyle !== 'standard') {

      return NextResponse.json({
        error: 'Only standard-billing Tradesea evals are available via customer purchase at this time.',
        code: 'billing_style_not_supported',
      }, { status: 400 })
    }

    let affiliateCode: string | undefined = rawAffiliateCode ?? undefined
    if (rawAffiliateCode) {
      const resolved = await getUserByAffiliateCode(String(rawAffiliateCode)).catch(() => null)
      if (resolved?.affiliateCode) affiliateCode = resolved.affiliateCode
    }

    const pricing = getTradeseaStandardEvalPrice(sizeKey)
    if (!pricing) {
      return NextResponse.json({ error: `No price configured for sizeKey ${sizeKey}` }, { status: 400 })
    }
    const accountSize = pricing.numericSize
    const amountUsd = pricing.priceUsd
    const productLabel = pricing.label

    console.log("[api/checkout/tradesea] [tradesea/route.ts:116]")

    if (paymentMethod === 'card') {
      const { dataDescriptor, dataValue } = body
      if (!dataDescriptor || !dataValue) {
        return NextResponse.json({ error: 'Card payment token required (Accept.js dataDescriptor + dataValue)' }, { status: 400 })
      }

      const orderId = generateOrderId()
      const authnetRefId = generateAuthnetRefId()
      const nonce = crypto.randomBytes(32).toString('hex')

      await createInstasettleOrder({
        id: orderId,
        userId: user.id,
        email: user.email,
        nonce,
        amountUsd,
        productId: `tradesea:${sizeKey}`,
        accountSize: String(accountSize),
        billingStyle,
        accountStyle,
        affiliateCode,
        platform,
        addressIn: 'card_payment',
        paymentMethod: 'card',
        authnetRefId,
        couponId,
        isGuestCheckout: false,
        provider: 'tradesea',
      })

      const chargeSignature = [`tradesea:${sizeKey}`, accountStyle, Math.round(amountUsd * 100), couponId || ''].join('|')
      const dupBlocked = await claimChargeDup(user.email, chargeSignature)
      if (dupBlocked) return dupBlocked

      const { transId, cardLast4, cardBrand, cvvResult } = await chargeWithNonce({
        orderId: authnetRefId,
        amount: amountUsd,
        description: productLabel,
        customerEmail: user.email,
        dataDescriptor,
        dataValue,
        customerIP: clientIpFrom(request),
        context: { source: 'tradesea', userId: user.id },
      }).catch(async (chargeErr) => {

        await recordChargeDecline(request, user.email)
        await recordChargeDeclineGlobal()

        const rc = chargeErr?.declineInfo?.responseCode
        if (rc === '2' || rc === '3') {
          await releaseChargeDup(user.email, chargeSignature)
        } else {
          console.warn('[api/checkout/tradesea] duplicate-charge claim NOT released (held/ambiguous outcome) — kept to prevent a duplicate charge', { orderId, responseCode: rc ?? null })
        }
        throw chargeErr
      })

      await setAuthnetTransId(orderId, transId)

      const { screenChargeForFraud } = await import('@/lib/card-fraud-screen')
      await screenChargeForFraud({
        userId: user.id,
        email: user.email,
        cardLast4,
        cardBrand,
        cvvResult,
        source: 'tradesea',
      }).catch(() => {})

      const order = await getInstasettleOrderById(orderId)
      if (!order) {
        console.error('[api/checkout/tradesea] Order vanished after charge — manual recovery required', { orderId, transId, amountUsd })
        return NextResponse.json({
          error: 'Payment processed but order completion failed. Contact support with this transaction ID.',
          orderId, transId,
        }, { status: 500 })
      }

      const result = await completeTradeseaPurchase(order)

      console.log(`[api/checkout/tradesea] CARD complete orderId=${orderId} accountId=${result.accountId} batchId=${result.batchId} ms=${Date.now() - t0}`)
      return NextResponse.json({
        success: true,
        orderId,
        accountId: result.accountId,
        batchId: result.batchId,
        externalAccountId: result.externalAccountId,
        transId,
      })
    }

    return NextResponse.json({ error: `Crypto payments are no longer supported. Please pay with card.` }, { status: 400 })
  } catch (err: any) {
    console.error('[api/checkout/tradesea] FATAL:', err?.stack || err)
    return NextResponse.json({
      error: err?.message || 'Checkout failed',
      code: 'tradesea_checkout_error',
    }, { status: 500 })
  }
}
