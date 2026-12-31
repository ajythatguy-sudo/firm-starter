import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireAdmin } from '@/lib/require-admin'
import {
  getInstasettleOrderById,
  recordOrderRefund,
  clawbackCommission,
  voidGiveawayEntriesForPayment,
  logWebhook,
  ensureSchema,
} from '@/lib/db'
import { refundTransaction } from '@/lib/authnet'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {

  await ensureSchema()

  const auth = await requireAdmin(request)
  if ('response' in auth) return auth.response
  const admin = auth.user

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const orderId = typeof body?.orderId === 'string' ? body.orderId.trim() : ''
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
  const dryRun = !!body?.dryRun
  const rawAmount = body?.amount

  if (!orderId) {
    return NextResponse.json({ error: 'orderId required' }, { status: 400 })
  }
  if (reason.length < 5) {
    return NextResponse.json({ error: 'reason required (min 5 chars)' }, { status: 400 })
  }

  const order = await getInstasettleOrderById(orderId)
  if (!order) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  }
  if (!order.authnetTransId) {
    return NextResponse.json(
      { error: 'Order has no Authnet trans id (crypto order? use a different flow)' },
      { status: 400 },
    )
  }

  const { rows: lockRows } = await sql.query(
    `SELECT amount_usd, COALESCE(refunded_amount, 0) AS refunded_amount
       FROM instasettle_orders
      WHERE id = $1`,
    [orderId],
  )
  if (!lockRows[0]) {
    return NextResponse.json({ error: 'Order disappeared' }, { status: 404 })
  }
  const origAmount = parseFloat(lockRows[0].amount_usd)
  const alreadyRefunded = parseFloat(lockRows[0].refunded_amount)
  const remaining = Math.max(0, +(origAmount - alreadyRefunded).toFixed(2))

  if (remaining <= 0) {
    return NextResponse.json(
      { error: `Order already fully refunded ($${alreadyRefunded.toFixed(2)} of $${origAmount.toFixed(2)})` },
      { status: 400 },
    )
  }

  let refundAmount: number
  if (rawAmount === undefined || rawAmount === null || rawAmount === '') {
    refundAmount = remaining
  } else {
    const parsed = typeof rawAmount === 'number' ? rawAmount : parseFloat(String(rawAmount))
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return NextResponse.json({ error: 'amount must be a positive number' }, { status: 400 })
    }
    refundAmount = +parsed.toFixed(2)
  }
  if (refundAmount > remaining + 0.005) {
    return NextResponse.json(
      { error: `Refund amount $${refundAmount.toFixed(2)} exceeds remaining refundable $${remaining.toFixed(2)}` },
      { status: 400 },
    )
  }

  if (dryRun) {
    return NextResponse.json({
      success: true,
      dryRun: true,
      plan: `Would refund $${refundAmount.toFixed(2)} of $${origAmount.toFixed(2)} (already refunded $${alreadyRefunded.toFixed(2)}, remaining $${remaining.toFixed(2)}) on Authnet trans ${order.authnetTransId}`,
      order: {
        id: order.id,
        email: order.email,
        amountUsd: origAmount,
        alreadyRefunded,
        remaining,
        authnetTransId: order.authnetTransId,
      },
    })
  }

  const refundRefId = ('R' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).slice(0, 20)
  let refundResult: { transId: string; responseCode: string }
  try {
    refundResult = await refundTransaction({
      parentTransId: order.authnetTransId,
      amount: refundAmount,
      refId: refundRefId,
      description: `Admin refund by ${admin.email}: ${reason.slice(0, 200)}`,
    })
  } catch (err: any) {
    const msg: string = err?.message || 'Authnet refund failed'

    const isUnsettled = msg.includes('code 54') || msg.includes('(54)')
    return NextResponse.json(
      {
        error: isUnsettled
          ? 'Authnet refused — original charge is not yet settled. Wait for nightly settlement, or void the transaction directly in the Authnet dashboard.'
          : `Authnet refund failed: ${msg}`,
        authnetError: msg,
      },
      { status: 502 },
    )
  }

  let refundedAmount = alreadyRefunded
  let fullyRefunded = false
  try {
    const rec = await recordOrderRefund({
      orderId,
      amount: refundAmount,
      authnetRefundTransId: refundResult.transId,
      adminId: admin.id,
      reason,
    })
    refundedAmount = rec.refundedAmount
    fullyRefunded = rec.fullyRefunded
  } catch (err: any) {

    console.error('[AdminRefund] Authnet refund succeeded but recordOrderRefund failed', {
      orderId,
      authnetRefundTransId: refundResult.transId,
      err: err?.message,
    })
  }

  let clawedBack = false
  let voidedGiveawayEntries = 0
  let deletedPaymentId: string | null = null
  if (fullyRefunded) {
    const { rows: payRows } = await sql.query(
      `SELECT id FROM payments WHERE whop_payment_id = $1 LIMIT 1`,
      [orderId],
    )
    const paymentRow = payRows[0]
    if (paymentRow) {
      try {
        await clawbackCommission(paymentRow.id, `admin_refund: ${reason.slice(0, 200)}`)
        clawedBack = true
      } catch (clawbackErr: any) {
        console.error('[AdminRefund] clawbackCommission failed', { paymentId: paymentRow.id, err: clawbackErr?.message })
      }
      try {
        voidedGiveawayEntries = await voidGiveawayEntriesForPayment(paymentRow.id, `admin_refund: ${reason.slice(0, 200)}`)
      } catch (giveawayErr: any) {
        console.error('[AdminRefund] voidGiveawayEntriesForPayment failed', { paymentId: paymentRow.id, err: giveawayErr?.message })
      }
    }
  }

  await logWebhook({
    source: 'admin-refund',
    entityId: orderId,
    entityType: 'order',
    statusBefore: order.status,
    statusAfter: fullyRefunded ? 'refunded' : 'partial_refund',
    payload: {
      admin: admin.email,
      adminId: admin.id,
      orderEmail: order.email,
      amountRefunded: refundAmount,
      remainingBefore: remaining,
      cumulativeRefunded: refundedAmount,
      fullyRefunded,
      authnetParentTransId: order.authnetTransId,
      authnetRefundTransId: refundResult.transId,
      reason,
      clawedBack,
      voidedGiveawayEntries,
      deletedPaymentId,
    },
  }).catch(() => {})

  console.log("[AdminRefund] [execute/route.ts:199]")

  return NextResponse.json({
    success: true,
    orderId,
    refundedAmount,
    fullyRefunded,
    authnetRefundTransId: refundResult.transId,
    clawedBack,
    voidedGiveawayEntries,
  })
}
