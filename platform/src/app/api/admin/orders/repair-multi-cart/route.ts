import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getInstasettleOrderById } from '@/lib/db'
import { repairPartialMultiCartPurchase } from '@/lib/order-completion'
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
    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : ''
    if (!orderId) {
      return NextResponse.json({ error: 'orderId required in body' }, { status: 400 })
    }

    const order = await getInstasettleOrderById(orderId)
    if (!order) {
      return NextResponse.json({ error: `Order not found: ${orderId}` }, { status: 404 })
    }

    try {
      assertVolumetricaRepairOrderProvider(
        order.provider,
        'Admin multi-cart repair',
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

    if (!order.cartItems || !Array.isArray(order.cartItems) || order.cartItems.length === 0) {
      return NextResponse.json({ error: 'Not a multi-cart order (no cart_items_json)' }, { status: 400 })
    }

    console.log('[AdminRepairMultiCart] ▶', { orderId, expectedSlots: order.cartItems.length, adminId: admin.id })
    const result = await repairPartialMultiCartPurchase(order)
    console.log('[AdminRepairMultiCart] ◀', { orderId, ...result, adminId: admin.id })

    return NextResponse.json({
      success: true,
      orderId,
      expectedSlots: order.cartItems.length,
      ...result,
    })
  } catch (error: any) {
    console.error('[AdminRepairMultiCart] error:', error?.message || error)
    return NextResponse.json({ error: error?.message || 'Repair failed' }, { status: 500 })
  }
}
