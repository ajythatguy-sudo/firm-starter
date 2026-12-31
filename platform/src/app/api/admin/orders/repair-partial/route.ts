import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getInstasettleOrderById, getUserById, type InstasettleOrder } from '@/lib/db'
import { repairPartialPlanPurchase } from '@/lib/order-completion'
import {
  assertVolumetricaRepairOrderProvider,
  UnsupportedGenericOrderProviderError,
} from '@/lib/order-provider-routing'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const orderId: string | undefined = body.orderId
    const dryRun: boolean = body.dryRun !== false

    if (!orderId || typeof orderId !== 'string') {
      return NextResponse.json({ error: 'orderId required' }, { status: 400 })
    }

    const order = await getInstasettleOrderById(orderId)
    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }

    try {
      assertVolumetricaRepairOrderProvider(
        order.provider,
        'Admin partial-order repair',
        order.productId,
      )
    } catch (error) {
      if (error instanceof UnsupportedGenericOrderProviderError) {
        return NextResponse.json({
          error: error.message,
          code: error.code,
        }, { status: 409 })
      }
      throw error
    }

    const isActivationFee =
      order.productId.startsWith('activation_fee:') ||
      order.billingStyle === 'activation_fee'
    if (isActivationFee) {
      return NextResponse.json(
        { error: 'Activation-fee orders are not repaired through this endpoint. Use /api/admin/backfill-purchases.' },
        { status: 400 },
      )
    }

    if (dryRun) {

      return NextResponse.json({
        success: true,
        dryRun: true,
        order: {
          id: order.id,
          email: order.email,
          userId: order.userId,
          accountSize: order.accountSize,
          billingStyle: order.billingStyle,
          amountUsd: order.amountUsd,
          provider: order.provider,
          authnetTransId: order.authnetTransId,
          status: order.status,
        },
        plan: 'Would create local account row + enqueue provisioning task, reusing existing payment row, and mark order completed.',
      })
    }

    const result = await repairPartialPlanPurchase(order as InstasettleOrder)

    console.log("[AdminRepairPartial] [repair-partial/route.ts:82]")

    return NextResponse.json({
      success: true,
      dryRun: false,
      orderId: order.id,
      accountId: result.accountId,
      reusedPaymentId: result.reusedPaymentId,
      message: `Repaired. Account ${result.accountId} is now in 'provisioning' state — the cron will pick it up and create the Volumetrica side within 1 minute.`,
    })
  } catch (error: any) {
    console.error('[AdminRepairPartial] Error:', error)
    return NextResponse.json({ error: error?.message || 'Repair failed' }, { status: 500 })
  }
}
