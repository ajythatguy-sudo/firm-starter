import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getAccountById, getUserById, getInstasettleOrderById } from '@/lib/db'
import { completePlanPurchase, completeActivationFee, completeMultiAccountPurchase } from '@/lib/order-completion'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const body = await request.json()
    const { orderId } = body

    if (!orderId) {
      return NextResponse.json({ error: 'Order ID required' }, { status: 400 })
    }

    const order = await getInstasettleOrderById(orderId)
    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }

    if (order.status === 'completed') {
      return NextResponse.json({ error: 'Order already confirmed' }, { status: 400 })
    }

    console.log("[Admin Confirm] Admin [confirm-instasettle/route.ts:42]")

    const isActivationFee =
      order.productId.startsWith('activation_fee:') ||
      order.billingStyle === 'activation_fee'
    if (
      !isActivationFee
      && (
        order.provider?.trim().toLowerCase() === 'tradesea'
        || order.productId.trim().toLowerCase().startsWith('tradesea:')
      )
    ) {
      return NextResponse.json({
        error: 'TradeSea customer purchases are disabled. Manual confirmation cannot complete this order.',
        code: 'tradesea_customer_purchase_disabled',
      }, { status: 503 })
    }
    if (isActivationFee) {
      const evalAccountId = order.productId.split(':')[1]?.trim()
      if (!evalAccountId) {
        return NextResponse.json({
          error: 'Activation order has no evaluation lineage. Reconcile or refund it manually.',
          code: 'activation_order_lineage_missing',
          manualReconciliationRequired: true,
        }, { status: 409 })
      }

      const evalAccount = await getAccountById(evalAccountId)
      if (!evalAccount || evalAccount.userId !== order.userId) {
        return NextResponse.json({
          error: 'Activation order does not match an owned evaluation. Reconcile or refund it manually.',
          code: 'activation_order_lineage_mismatch',
          manualReconciliationRequired: true,
        }, { status: 409 })
      }

      const provider = resolveStoredAccountProvider(evalAccount)
      if (provider.kind === 'invalid') {
        return NextResponse.json({
          error: 'Evaluation provider attribution is invalid. Reconcile or refund this order manually.',
          code: 'account_provider_attribution_invalid',
          manualReconciliationRequired: true,
        }, { status: 409 })
      }

      if (
        order.provider?.trim().toLowerCase() === 'tradesea'
        || provider.provider === 'tradesea'
      ) {
        return NextResponse.json({
          error: 'TradeSea activation recovery requires the exact captured Authnet order and payment evidence. Manual confirmation cannot complete this order; reconcile or refund it manually.',
          code: 'tradesea_activation_legacy_rail_unsupported',
          manualReconciliationRequired: true,
        }, { status: 409 })
      }

      const result = await completeActivationFee(order, order.txHashSubmitted, order.cryptoAmount)
      console.log("[Admin Confirm] Order completed for [confirm-instasettle/route.ts:99]")
      return NextResponse.json({
        success: true,
        message: `Activation fee confirmed and provisioning started for ${order.email}`,
        paymentId: result.paymentId,
      })
    } else {
      if (order.cartItems && order.cartItems.length > 1) {
        const result = await completeMultiAccountPurchase(order, order.txHashSubmitted, order.cryptoAmount)
        console.log("[Admin Confirm] Order completed for [confirm-instasettle/route.ts:108]")
        return NextResponse.json({
          success: true,
          message: `Payment confirmed and account provisioning started for ${order.email}`,
          accountIds: result.accountIds,
          paymentId: result.paymentId,
        })
      } else {
        const result = await completePlanPurchase(order, order.txHashSubmitted, order.cryptoAmount)
        console.log("[Admin Confirm] Order completed for [confirm-instasettle/route.ts:117]")
        return NextResponse.json({
          success: true,
          message: `Payment confirmed and account provisioning started for ${order.email}`,
          accountId: result.accountId,
          paymentId: result.paymentId,
        })
      }
    }
  } catch (error: any) {
    console.error('[Admin Confirm] Error:', error)
    return NextResponse.json({ error: error.message || 'Failed to confirm payment' }, { status: 500 })
  }
}
