import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyWebhookSignature, getTransactionDetails } from '@/lib/authnet'
import { resolveAuthnetWebhookReversal } from '@/lib/authnet-webhook-reversal'
import {
  getInstasettleOrderById, getOrderByAuthnetRef, setAuthnetTransId,
  tryClaimAuthnetEvent, releaseAuthnetEvent,
  getPaymentForOrderReversalStrict,
  clawbackCommission, voidGiveawayEntriesForPayment,
  updatePaymentReversalStatusStrict,
  markInstasettleOrderFullyRefunded, ensureSchema,
} from '@/lib/db'
import { completePlanPurchase, completeActivationFee, completeMultiAccountPurchase, completeTradeseaPurchase } from '@/lib/order-completion'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

const TERMINAL_REVERSAL_EVENTS = new Set([
  'net.authorize.payment.refund.created',
  'net.authorize.payment.void.created',
])
const AUTHNET_TRANSACTION_ID_RE = /^[1-9][0-9]{0,19}$/

export async function POST(request: NextRequest) {
  let rawBodyBytes: Uint8Array
  let rawBody: string
  try {
    rawBodyBytes = new Uint8Array(await request.arrayBuffer())
    rawBody = STRICT_UTF8_DECODER.decode(rawBodyBytes)
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  }

  const signature = request.headers.get('X-ANET-Signature') || ''
  if (!verifyWebhookSignature(rawBodyBytes, signature)) {
    console.error('[AuthNet Webhook] Signature verification failed')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let event: any
  try {
    event = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const eventType = event.eventType
  console.log("[AuthNet Webhook] Event [authnet/route.ts:49]")

  if (eventType === 'net.authorize.payment.fraud.held') {
    console.warn("[AuthNet Webhook] Fraud-held transaction requires pending review [authnet/route.ts:52]"
    )
    return NextResponse.json({
      received: true,
      fraud: 'held_pending_review',
    })
  }

  if (TERMINAL_REVERSAL_EVENTS.has(eventType)) {
    const refundTransId = event.payload?.id
    if (
      typeof refundTransId !== 'string'
      || !AUTHNET_TRANSACTION_ID_RE.test(refundTransId)
    ) {
      return NextResponse.json({
        received: true,
        warning: 'invalid_transaction_id',
      })
    }
    try {
      const tx = await getTransactionDetails(String(refundTransId))

      const parentTx =
        eventType === 'net.authorize.payment.refund.created'
        && typeof tx.refTransId === 'string'
        && AUTHNET_TRANSACTION_ID_RE.test(tx.refTransId)
          ? await getTransactionDetails(tx.refTransId)
          : undefined
      const reversal = resolveAuthnetWebhookReversal({
        eventType,
        payload: event.payload,
        transaction: tx,
        parentTransaction: parentTx,
      })
      const ref = reversal.lookupReference
      if (!ref.startsWith('L2-')) {

        try {
          const order = ref ? await getOrderByAuthnetRef(ref) : null
          if (!order) {
            console.warn(`[AuthNet Webhook] Refund event ${eventType} for refId ${ref} transId ${refundTransId} — no matching order found, no clawback executed`)
            return NextResponse.json(
              {
                received: false,
                refund: 'order_not_found',
                refId: ref,
              },
              { status: 503 },
            )
          }
          const payment = await getPaymentForOrderReversalStrict({
            orderId: order.id,
            userId: order.userId,
            amountCents: Math.round(order.amountUsd * 100),
            provider: order.provider || 'volumetrica',
          })

          const isFullRefund = !tx.amount || tx.amount >= (payment.amount / 100)

          await updatePaymentReversalStatusStrict(
            payment.id,
            isFullRefund ? 'refunded' : 'partially_refunded',
          )

          if (isFullRefund) {
            await markInstasettleOrderFullyRefunded(order.id)
          }
          await clawbackCommission(payment.id, isFullRefund ? 'refunded' : 'partially_refunded').catch(err => {
            console.error('[AuthNet Webhook] Failed to clawback commission:', err)
          })
          await voidGiveawayEntriesForPayment(payment.id, isFullRefund ? 'refunded' : 'partially_refunded').catch(err => {
            console.error('[AuthNet Webhook] Failed to void giveaway entries:', err)
          })

          console.log(`[AuthNet Webhook] Refund processed for order ${order.id} payment ${payment.id} (${isFullRefund ? 'full' : 'partial'})`)
          return NextResponse.json({ received: true, refund: 'processed', orderId: order.id, paymentId: payment.id })
        } catch (err: any) {
          console.error('[AuthNet Webhook] Refund clawback path failed:', err?.message)
          return NextResponse.json(
            { received: false, refund_error: err?.message },
            { status: 503 },
          )
        }
      }

      console.warn(`[AuthNet Webhook] L2 deactivation event ${eventType} for refId ${ref} transId ${refundTransId}`)

      const usersResult = await sql.query(
        `SELECT id FROM users WHERE l2_data_active = TRUE ORDER BY l2_data_expires_at ASC LIMIT 100`,
        [],
      )
      if (usersResult.rows.length === 0) {
        return NextResponse.json({ received: true, l2: 'no_active_users' })
      }

      console.error(`[AuthNet Webhook] L2 deactivation event needs admin action — refId ${ref} transId ${refundTransId}`)
      return NextResponse.json({ received: true, l2: 'needs_admin_action', refId: ref })
    } catch (err: any) {
      console.error('[AuthNet Webhook] L2 deactivation lookup failed:', err?.message)
      return NextResponse.json(
        { received: false, l2_error: err?.message },
        { status: 503 },
      )
    }
  }

  if (eventType !== 'net.authorize.payment.authcapture.created') {
    return NextResponse.json({ received: true })
  }

  const transId = event.payload?.id || event.payload?.transId || event.id
  if (!transId) {

    console.error("[AuthNet Webhook] No transId found. Full event [authnet/route.ts:167]")

    return NextResponse.json({ received: true, warning: 'no_transaction_id' })
  }

  const notificationId = String(event.notificationId || event.payload?.notificationId || `${eventType}:${transId}`)
  let claimed = false
  try {
    claimed = await tryClaimAuthnetEvent(notificationId, eventType, String(transId))
  } catch {

    return NextResponse.json({ received: true, error: 'claim_failed' })
  }
  if (!claimed) {
    console.log('[AuthNet Webhook] Duplicate delivery, already claimed:', notificationId)
    return NextResponse.json({ received: true, duplicate: true })
  }

  try {

    await ensureSchema()

    const txDetails = await getTransactionDetails(String(transId))
    const ref = txDetails.invoiceNumber
    if (!ref) {
      console.error('[AuthNet Webhook] Transaction has no invoiceNumber:', transId)
      return NextResponse.json({ received: true })
    }

    console.log('[AuthNet Webhook] Transaction', transId, '→ Ref:', ref, 'Amount:', txDetails.amount)

    if (typeof ref === 'string' && ref.startsWith('L2-')) {
      console.log('[AuthNet Webhook] L2 capture (informational) — refId', ref, 'transId', transId)
      return NextResponse.json({ received: true, l2: 'capture_acknowledged' })
    }

    let order = await getOrderByAuthnetRef(ref)
    if (!order) {
      order = await getInstasettleOrderById(ref)
    }
    if (!order) {
      console.error('[AuthNet Webhook] Order not found for ref:', ref, 'transId:', transId)
      return NextResponse.json({ received: true })
    }
    const orderId = order.id

    if (order.status === 'completed') {
      console.log('[AuthNet Webhook] Order already completed:', orderId)
      return NextResponse.json({ received: true, alreadyCompleted: true })
    }

    if (Math.abs(txDetails.amount - order.amountUsd) > 1) {
      console.error('[AuthNet Webhook] Amount mismatch: expected', order.amountUsd, 'got', txDetails.amount)

      return NextResponse.json({ received: true, warning: 'amount_mismatch' })
    }

    await setAuthnetTransId(orderId, String(transId))

    if (order.productId.startsWith('tradesea:')) {
      const decision = getTradeseaReleaseDecision('new_eval_purchase')
      if (!decision.allowed) {
        console.error(
          `[AuthNet Webhook] blocked TradeSea completion order=${order.id} ` +
          `reason=${decision.reason} ceiling=${decision.ceiling}`,
        )
        return NextResponse.json({
          received: true,
          orderId: order.id,
          warning: 'tradesea_customer_purchase_disabled',
        })
      }
    }

    const isActivationFee =
      order.productId.startsWith('activation_fee:') ||
      order.billingStyle === 'activation_fee'
    if (isActivationFee) {
      await completeActivationFee(order, undefined, undefined)
      console.log('[AuthNet Webhook] Activation fee completed for order:', orderId)
    } else if (order.productId.startsWith('tradesea:')) {

      await completeTradeseaPurchase(order, undefined, undefined)
      console.log('[AuthNet Webhook] Tradesea order completed for order:', orderId)
    } else {
      if (order.cartItems && order.cartItems.length > 1) {
        await completeMultiAccountPurchase(order, undefined, undefined)
      } else {
        await completePlanPurchase(order, undefined, undefined)
      }
      console.log('[AuthNet Webhook] Order completed for order:', orderId)
    }

    return NextResponse.json({ received: true, orderId, status: 'completed' })
  } catch (error: any) {
    console.error('[AuthNet Webhook] Processing error:', error.message)

    await releaseAuthnetEvent(notificationId)
    return NextResponse.json({ received: true, error: error.message })
  }
}
