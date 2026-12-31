import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  getInstasettleOrderById,
  getUserById,
  updateInstasettleOrderStatus,
  logWebhook,
  clawbackCommission,
  voidGiveawayEntriesForPayment,
} from '@/lib/db'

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
    const reason: string | undefined = body.reason
    const removePaymentRow: boolean = !!body.removePaymentRow
    const dryRun: boolean = body.dryRun !== false

    if (!orderId || typeof orderId !== 'string') {
      return NextResponse.json({ error: 'orderId required' }, { status: 400 })
    }
    if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
      return NextResponse.json({ error: 'reason required (min 5 chars) — explain why this order is being cancelled' }, { status: 400 })
    }

    const order = await getInstasettleOrderById(orderId)
    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }

    const { rows: accRows } = await sql.query(
      `SELECT id FROM accounts WHERE stripe_payment_id = $1 LIMIT 1`,
      [orderId],
    )
    if (accRows[0]) {
      return NextResponse.json(
        { error: `Order has a linked account (${accRows[0].id}). Cancelling would orphan a real account. Use a different repair flow.` },
        { status: 400 },
      )
    }

    const { rows: payRows } = await sql.query(
      `SELECT id, amount, status FROM payments WHERE whop_payment_id = $1 LIMIT 1`,
      [orderId],
    )
    const paymentRow = payRows[0]

    if (dryRun) {
      return NextResponse.json({
        success: true,
        dryRun: true,
        order: {
          id: order.id,
          status: order.status,
          email: order.email,
          amountUsd: order.amountUsd,
          authnetTransId: order.authnetTransId,
        },
        linkedPayment: paymentRow ? { id: paymentRow.id, amount: paymentRow.amount, status: paymentRow.status } : null,
        plan: removePaymentRow
          ? `Would mark order cancelled AND delete payment row ${paymentRow?.id || '(none)'}`
          : `Would mark order cancelled. Payment row ${paymentRow?.id || '(none)'} would remain.`,
        reason,
      })
    }

    await updateInstasettleOrderStatus(orderId, 'cancelled')

    let clawedBack = false
    let voidedGiveawayEntries = 0
    if (paymentRow) {
      try {
        await clawbackCommission(paymentRow.id, `manual_authnet_refund: ${reason.trim().slice(0, 200)}`)
        clawedBack = true
      } catch (clawbackErr: any) {
        console.error(`[AdminCancelOrder] clawbackCommission failed for payment ${paymentRow.id}:`, clawbackErr?.message)

      }
      try {
        voidedGiveawayEntries = await voidGiveawayEntriesForPayment(paymentRow.id, `manual_cancel: ${reason.trim().slice(0, 200)}`)
      } catch (giveawayErr: any) {
        console.error(`[AdminCancelOrder] voidGiveawayEntriesForPayment failed for payment ${paymentRow.id}:`, giveawayErr?.message)
      }
    }

    let deletedPaymentId: string | null = null
    if (removePaymentRow && paymentRow) {
      await sql.query('DELETE FROM payments WHERE id = $1', [paymentRow.id])
      deletedPaymentId = paymentRow.id
    }

    await logWebhook({
      source: 'admin-cancel-order',
      entityId: orderId,
      entityType: 'order',
      statusBefore: order.status,
      statusAfter: 'cancelled',
      payload: {
        admin: admin.email,
        reason: reason.trim(),
        authnetTransId: order.authnetTransId,
        deletedPaymentId,
        removePaymentRow,
        clawedBack,
      },
    }).catch(() => {})

    console.log("[AdminCancelOrder] [cancel/route.ts:119]")

    return NextResponse.json({
      success: true,
      dryRun: false,
      orderId,
      previousStatus: order.status,
      newStatus: 'cancelled',
      deletedPaymentId,
      clawedBack,
      reason: reason.trim(),
    })
  } catch (error: any) {
    console.error('[AdminCancelOrder] Error:', error)
    return NextResponse.json({ error: error?.message || 'Cancel failed' }, { status: 500 })
  }
}
