import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, getInstasettleOrderById, type InstasettleOrder } from '@/lib/db'
import { completePlanPurchase, completeActivationFee, completeTradeseaPurchase } from '@/lib/order-completion'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const daysBack = Math.min(14, Math.max(1, Number(body.daysBack) || 1))
    const dryRun = body.dryRun !== false

    const targetOrderIds: string[] | null =
      Array.isArray(body.orderIds) && body.orderIds.length > 0
        ? body.orderIds.map((x: any) => String(x)).slice(0, 200)
        : null

    const { rows: orderRows } = targetOrderIds
      ? await sql.query(
          `SELECT * FROM instasettle_orders
             WHERE id = ANY($1)
               AND COALESCE(status, '') NOT IN ('refunded', 'chargeback', 'cancelled')
             ORDER BY created_at DESC`,
          [targetOrderIds],
        )
      : await sql`
      SELECT * FROM instasettle_orders
      WHERE created_at >= NOW() - INTERVAL '1 day' * ${daysBack}
        AND COALESCE(status, '') NOT IN ('refunded', 'chargeback', 'failed', 'cancelled')
        AND (authnet_trans_id IS NOT NULL OR status = 'completed')
      ORDER BY created_at DESC
    `

    const orderIds = orderRows.map(r => r.id)

    let accountRows: any[] = []
    if (orderIds.length > 0) {
      const accRes = await sql.query(
        `SELECT * FROM accounts WHERE stripe_payment_id = ANY($1)`,
        [orderIds],
      )
      accountRows = accRes.rows
    }
    const accountsByOrderId = new Map<string, any[]>()
    for (const a of accountRows) {
      const k = a.stripe_payment_id as string
      const arr = accountsByOrderId.get(k) || []
      arr.push(a)
      accountsByOrderId.set(k, arr)
    }

    const report: Array<{
      orderId: string
      userEmail: string
      amountUsd: number
      productId: string
      billingStyle: string
      paymentMethod: string
      orderStatus: string
      authnetTransId?: string
      createdAt: string
      diagnosis: 'OK' | 'MISSING_ACCOUNT' | 'STUCK_PROVISIONING' | 'ERROR'
      action: 'none' | 'completed_purchase' | 'completed_tradesea_purchase' | 'completed_activation_fee' | 'reset_provisioning' | 'error'
      message?: string
    }> = []

    let okCount = 0
    let fixedCount = 0
    let errorCount = 0
    let wouldFix = 0

    for (const row of orderRows) {
      const orderId = row.id as string
      const productId = (row.product_id || '') as string
      const billingStyle = (row.billing_style || 'standard') as string
      const isActivationFee = productId.startsWith('activation_fee:') || billingStyle === 'activation_fee'

      const base = {
        orderId,
        userEmail: row.email,
        amountUsd: Number(row.amount_usd),
        productId,
        billingStyle,
        paymentMethod: row.payment_method || (row.authnet_trans_id ? 'card' : 'crypto'),
        orderStatus: row.status || 'pending',
        authnetTransId: row.authnet_trans_id || undefined,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      }

      try {
        if (isActivationFee) {

          const evalAccountId = productId.split(':')[1]
          if (!evalAccountId) {
            report.push({ ...base, diagnosis: 'ERROR', action: 'error', message: 'Malformed activation_fee productId' })
            errorCount++
            continue
          }

          const fundedRes = await sql.query(
            `SELECT id, volumetrica_account_id, provisioning_status
             FROM accounts WHERE funded_eval_account_id = $1 AND account_type = 'funded' LIMIT 1`,
            [evalAccountId],
          )
          const funded = fundedRes.rows[0]
          if (funded && funded.volumetrica_account_id && funded.volumetrica_account_id !== 'pending') {
            report.push({ ...base, diagnosis: 'OK', action: 'none' })
            okCount++
          } else if (funded) {
            if (dryRun) {
              report.push({ ...base, diagnosis: 'STUCK_PROVISIONING', action: 'none', message: `Funded account ${funded.id} stuck pending — would reset provisioning` })
              wouldFix++
            } else {
              await sql.query(
                `UPDATE accounts SET provisioning_status = 'pending', provisioning_error = NULL, updated_at = NOW() WHERE id = $1`,
                [funded.id],
              )
              report.push({ ...base, diagnosis: 'STUCK_PROVISIONING', action: 'reset_provisioning', message: `Reset ${funded.id} — cron will retry` })
              fixedCount++
            }
          } else {

            if (dryRun) {
              report.push({ ...base, diagnosis: 'MISSING_ACCOUNT', action: 'none', message: 'Would re-run completeActivationFee' })
              wouldFix++
            } else {
              const order = await getInstasettleOrderById(orderId)
              if (!order) throw new Error('Order disappeared')
              await completeActivationFee(order as InstasettleOrder)
              report.push({ ...base, diagnosis: 'MISSING_ACCOUNT', action: 'completed_activation_fee', message: 'Re-enqueued activation_funded task' })
              fixedCount++
            }
          }
          continue
        }

        const linkedAccounts = accountsByOrderId.get(orderId) || []

        const cartItems = (row as any).cart_items_json
        const expectedFromCart = Array.isArray(cartItems) ? cartItems.length : 0
        const actualAccounts = linkedAccounts.length
        if (expectedFromCart > 1 && actualAccounts < expectedFromCart) {
          if (dryRun) {
            report.push({
              ...base,
              diagnosis: 'MISSING_ACCOUNT',
              action: 'none',
              message: `Multi-cart under-grant: expected ${expectedFromCart} slots, found ${actualAccounts} — would heal via repairPartialMultiCartPurchase`,
            })
            wouldFix++
          } else {
            const { repairPartialMultiCartPurchase } = await import('@/lib/order-completion')
            try {
              const order = await getInstasettleOrderById(orderId)
              if (!order) throw new Error('Order disappeared')
              const repairResult = await repairPartialMultiCartPurchase(order as InstasettleOrder)
              const healedIds = (repairResult as any)?.healedAccountIds || []
              report.push({
                ...base,
                diagnosis: 'MISSING_ACCOUNT',
                action: 'completed_purchase',
                message: `MULTI_CART_HEALED: expected ${expectedFromCart}, previous ${actualAccounts}, healed accountIds=${JSON.stringify(healedIds)}`,
              })
              fixedCount++
            } catch (err: any) {
              report.push({
                ...base,
                diagnosis: 'ERROR',
                action: 'error',
                message: `MULTI_CART_HEAL_FAILED: ${err?.message || String(err)}`,
              })
              errorCount++
            }
          }
          continue
        }

        if (linkedAccounts.length === 0) {

          const isTradesea = productId.startsWith('tradesea:')
          if (dryRun) {
            report.push({ ...base, diagnosis: 'MISSING_ACCOUNT', action: 'none', message: isTradesea ? 'Would re-run completeTradeseaPurchase (Rithmic grant)' : 'Would re-run completePlanPurchase' })
            wouldFix++
          } else {
            const order = await getInstasettleOrderById(orderId)
            if (!order) throw new Error('Order disappeared')
            if (isTradesea) {
              await completeTradeseaPurchase(order as InstasettleOrder)
              report.push({ ...base, diagnosis: 'MISSING_ACCOUNT', action: 'completed_tradesea_purchase', message: 'Granted Rithmic (Tradesea) account + enqueued provisioning' })
            } else {
              await completePlanPurchase(order as InstasettleOrder)
              report.push({ ...base, diagnosis: 'MISSING_ACCOUNT', action: 'completed_purchase', message: 'Created account + enqueued provisioning' })
            }
            fixedCount++
          }
        } else {

          const pending = linkedAccounts.filter(a =>
            !a.volumetrica_account_id ||
            a.volumetrica_account_id === 'pending' ||
            a.provisioning_status === 'failed'
          )

          const pendingVol = pending.filter(a => !String(a.volumetrica_account_id || '').startsWith('tradesea:'))
          const skippedTradesea = pending.length - pendingVol.length
          if (pendingVol.length === 0) {
            report.push({ ...base, diagnosis: 'OK', action: 'none', ...(skippedTradesea ? { message: `${skippedTradesea} tradesea (Rithmic) account(s) present — not Vol-provisioned, left untouched` } : {}) })
            okCount++
          } else {
            if (dryRun) {
              report.push({ ...base, diagnosis: 'STUCK_PROVISIONING', action: 'none', message: `${pendingVol.length} account(s) stuck — would reset provisioning${skippedTradesea ? `; ${skippedTradesea} tradesea skipped` : ''}` })
              wouldFix++
            } else {
              for (const acc of pendingVol) {
                await sql.query(
                  `UPDATE accounts SET provisioning_status = 'pending', provisioning_error = NULL, updated_at = NOW() WHERE id = $1`,
                  [acc.id],
                )
              }
              report.push({ ...base, diagnosis: 'STUCK_PROVISIONING', action: 'reset_provisioning', message: `Reset ${pendingVol.length} account(s) — cron will retry${skippedTradesea ? `; ${skippedTradesea} tradesea skipped` : ''}` })
              fixedCount++
            }
          }
        }
      } catch (err: any) {
        console.error(`[BackfillPurchases] ${orderId} failed:`, err?.message)
        report.push({ ...base, diagnosis: 'ERROR', action: 'error', message: err?.message || 'Unknown error' })
        errorCount++
      }
    }

    return NextResponse.json({
      mode: targetOrderIds ? 'targeted' : `scan_${daysBack}d`,
      requestedOrderIds: targetOrderIds ?? undefined,
      scanned: orderRows.length,
      ok: okCount,
      fixed: fixedCount,
      wouldFix,
      errors: errorCount,
      dryRun,
      report,
    })
  } catch (error: any) {
    console.error('[BackfillPurchases] Error:', error)
    return NextResponse.json({ error: error.message || 'Scan failed' }, { status: 500 })
  }
}
