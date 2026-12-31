import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getAccountById,
  getUserById,
  getInstasettleOrderById,
  submitCryptoTxHash,
} from '@/lib/db'
import { verifyTransaction } from '@/lib/crypto-payments'
import { completePlanPurchase, completeActivationFee, completeMultiAccountPurchase } from '@/lib/order-completion'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { orderId, txHash } = await request.json()

    if (!orderId) return NextResponse.json({ error: 'Order ID required' }, { status: 400 })

    const order = await getInstasettleOrderById(orderId)
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    if (order.status === 'completed') {
      return NextResponse.json({ error: 'Order already completed' }, { status: 400 })
    }

    const isActivationFee =
      order.productId.startsWith('activation_fee:') ||
      order.billingStyle === 'activation_fee'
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

      const providerResolution = resolveStoredAccountProvider(evalAccount)
      if (providerResolution.kind === 'invalid') {
        return NextResponse.json({
          error: 'Evaluation provider attribution is invalid. Reconcile or refund this order manually.',
          code: 'account_provider_attribution_invalid',
          manualReconciliationRequired: true,
        }, { status: 409 })
      }

      const orderProvider = order.provider?.trim().toLowerCase()
      if (
        orderProvider === 'tradesea'
        || providerResolution.provider === 'tradesea'
      ) {

        return NextResponse.json({
          error: 'TradeSea activation recovery requires the exact captured Authnet order and payment evidence. Crypto verification cannot complete this order; reconcile or refund it manually.',
          code: 'tradesea_activation_legacy_rail_unsupported',
          manualReconciliationRequired: true,
        }, { status: 409 })
      }
    }

    const hash = (txHash || order.txHashSubmitted || '').trim().toLowerCase()
    if (!/^0x[0-9a-f]{64}$/.test(hash)) {
      return NextResponse.json({ error: 'No valid transaction hash. Enter one or ask the customer to submit it.' }, { status: 400 })
    }

    if (txHash && txHash.trim()) {
      try {
        await submitCryptoTxHash(orderId, hash)
      } catch (err: any) {
        if (err?.message?.includes('already claimed')) {
          return NextResponse.json({ error: err.message }, { status: 400 })
        }
        throw err
      }
    }

    const cryptoType = order.cryptoType || 'usdt'
    const network = order.network || 'ethereum'

    console.log("[AdminVerify] [crypto-verify/route.ts:101]")

    const result = await verifyTransaction({
      txHash: hash,
      cryptoType,
      expectedAmountUsd: order.amountUsd,
      network,
    })

    if (!result.verified) {
      return NextResponse.json({
        success: false,
        message: result.reason || 'Verification failed',
        confirmations: result.confirmations,
        actualAmount: result.actualAmount,
      }, { status: 400 })
    }

    console.log(`[AdminVerify] TX verified: $${result.actualAmount} (${result.confirmations} confirmations). Granting account.`)

    if (isActivationFee) {
      await completeActivationFee(order, hash, result.actualAmount)
    } else {
      if (order.cartItems && order.cartItems.length > 1) {
        await completeMultiAccountPurchase(order, hash, result.actualAmount)
      } else {
        await completePlanPurchase(order, hash, result.actualAmount)
      }
    }

    return NextResponse.json({
      success: true,
      message: `Payment verified ($${result.actualAmount?.toFixed(2)}) and account provisioned for ${order.email}`,
      actualAmount: result.actualAmount,
      confirmations: result.confirmations,
    })
  } catch (error: any) {
    console.error('[AdminVerify] Error:', error)
    return NextResponse.json({ error: error.message || 'Verification failed' }, { status: 500 })
  }
}
