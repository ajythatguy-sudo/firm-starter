import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { ensureSchema, getInstasettleOrderById } from '@/lib/db'
import {
  repairPartialMultiCartPurchase, repairPartialPlanPurchase,
  completePlanPurchase, completeActivationFee, completeMultiAccountPurchase,
} from '@/lib/order-completion'
import { getTransactionDetails } from '@/lib/authnet'
import { sendAdminProvisioningFailureAlert } from '@/lib/email'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const AUTO_DRIVE_MAX_AGE_DAYS = 30

const ACTIVATION_TASK_MAX_AGE_DAYS = 60

const WC_AUTO_RECOVERY_WINDOW_DAYS = 7

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const ALERT_CAP = 10
  let alertsSent = 0
  const alert = async (taskId: string, entityId: string, taskType: string, message: string) => {
    if (alertsSent >= ALERT_CAP) return
    try {

      await sendAdminProvisioningFailureAlert(taskId, entityId, taskType, message)
      alertsSent++
    } catch (err: any) {
      console.error('[ProvisioningRecovery] alert send failed:', err?.message)
    }
  }

  try {

    await ensureSchema()

    const { rows } = await sql.query(`
      SELECT
        o.id AS order_id,
        o.email,
        o.user_id,
        o.amount_usd,
        o.status,
        COALESCE(o.provider, 'volumetrica') AS provider,
        jsonb_array_length(o.cart_items_json) AS cart_count,
        COALESCE(acc.cnt, 0) AS actual_count,
        o.authnet_trans_id,
        o.created_at
      FROM instasettle_orders o
      LEFT JOIN (
        SELECT stripe_payment_id, COUNT(*)::int AS cnt
        FROM accounts WHERE stripe_payment_id IS NOT NULL
        GROUP BY stripe_payment_id
      ) acc ON acc.stripe_payment_id = o.id
      WHERE o.cart_items_json IS NOT NULL
        AND jsonb_typeof(o.cart_items_json) = 'array'
        AND jsonb_array_length(o.cart_items_json) > COALESCE(acc.cnt, 0)
        AND (
          o.status = 'completed'
          OR (
            o.status = 'pending'
            AND o.authnet_trans_id IS NOT NULL
            AND o.created_at < NOW() - INTERVAL '10 minutes'
          )
        )
      ORDER BY o.created_at DESC
      LIMIT 50
    `)

    const REPAIR_CAP = 25
    let repaired = 0
    let repairFailed = 0
    const results: any[] = []

    for (const row of rows) {
      const cartCount = Number(row.cart_count)
      const actualCount = Number(row.actual_count)
      const missing = cartCount - actualCount
      const base = {
        orderId: row.order_id,
        email: row.email,
        cartCount,
        actualCount,
        missing,
        amount: row.amount_usd,
        createdAt: row.created_at,
      }

      if (row.provider === 'volumetrica' && repaired < REPAIR_CAP) {
        try {
          const order = await getInstasettleOrderById(row.order_id)
          if (!order || !Array.isArray(order.cartItems) || order.cartItems.length === 0) {
            throw new Error('order not found or missing cart_items_json')
          }
          const res = await repairPartialMultiCartPurchase(order)
          repaired++
          results.push({
            ...base,
            action: 'auto_repaired',
            healed: res.healedAccountIds.length,
            alreadyComplete: res.alreadyComplete,
          })
          console.log('[DetectMultiCartUndergrants] auto-repaired', {
            orderId: row.order_id, healed: res.healedAccountIds.length,
          })
          continue
        } catch (err: any) {
          repairFailed++
          console.error('[DetectMultiCartUndergrants] auto-repair failed for', row.order_id, ':', err?.message)

        }
      }

      await alert(
        `multi-cart-undergrant:${row.order_id}`,
        row.order_id,
        'multi_cart_undergrant',
        `Order ${row.order_id} (${row.email}, provider ${row.provider}) paid ${row.amount_usd} for ${cartCount} accounts, only ${actualCount} exist (missing ${missing}). Auto-repair did not complete — run POST /api/admin/orders/repair-multi-cart with body { orderId: "${row.order_id}" }.`,
      )
      results.push({ ...base, action: 'alerted' })
    }

    const singleStage = { found: 0, repaired: 0, failed: 0, alerted: 0 }
    try {
      const { rows: singleRows } = await sql.query(`
        SELECT o.id AS order_id, o.email, o.amount_usd, o.status, o.created_at,
               COALESCE(o.provider, 'volumetrica') AS provider
        FROM instasettle_orders o
        WHERE (
            o.cart_items_json IS NULL
            OR jsonb_typeof(o.cart_items_json) <> 'array'
            OR jsonb_array_length(o.cart_items_json) = 0
          )
          AND (
            COALESCE(o.provider, 'volumetrica') = 'volumetrica'
            OR (
              COALESCE(o.provider, 'volumetrica') = 'wealthcharts'
              AND o.created_at < NOW() - INTERVAL '${WC_AUTO_RECOVERY_WINDOW_DAYS} days'
            )
          )
          AND o.product_id NOT LIKE 'activation_fee:%'
          AND o.product_id NOT LIKE 'tradesea:%'
          AND o.billing_style <> 'activation_fee'
          AND o.refunded_at IS NULL
          AND EXISTS (SELECT 1 FROM payments p WHERE p.whop_payment_id = o.id)
          AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.stripe_payment_id = o.id)
          AND (
            o.status = 'completed'
            OR (
              o.status = 'pending'
              AND o.authnet_trans_id IS NOT NULL
              AND o.created_at < NOW() - INTERVAL '10 minutes'
            )
          )
        ORDER BY o.created_at DESC
        LIMIT 25
      `)
      singleStage.found = singleRows.length

      const SINGLE_REPAIR_CAP = 10
      for (const row of singleRows) {
        const ageDays = (Date.now() - new Date(row.created_at).getTime()) / 86_400_000
        const base = { orderId: row.order_id, email: row.email, amount: row.amount_usd, createdAt: row.created_at, provider: row.provider }

        if (row.provider !== 'volumetrica') {
          singleStage.alerted++
          await alert(
            `single-cart-partial:${row.order_id}`,
            row.order_id,
            'single_cart_partial',
            `Order ${row.order_id} (${row.email}, provider ${row.provider}) has a payment row but NO account (single-cart partial completion, ${Math.floor(ageDays)}d old — past the ${WC_AUTO_RECOVERY_WINDOW_DAYS}d auto-recovery window). NOT auto-repaired: the auto-repair path is Volumetrica-only. Grant the account manually or refund the order.`,
          )
          results.push({ ...base, stage: 'single_cart_partial', action: 'alerted_non_vol' })
          continue
        }

        if (ageDays > AUTO_DRIVE_MAX_AGE_DAYS || singleStage.repaired >= SINGLE_REPAIR_CAP) {
          singleStage.alerted++
          await alert(
            `single-cart-partial:${row.order_id}`,
            row.order_id,
            'single_cart_partial',
            `Order ${row.order_id} (${row.email}) has a payment row but NO account (single-cart partial completion, ${Math.floor(ageDays)}d old). ${ageDays > AUTO_DRIVE_MAX_AGE_DAYS ? 'Too old to auto-heal — verify no out-of-band resolution, then' : 'Auto-repair cap hit this run —'} run POST /api/admin/orders/repair-partial with body { orderId: "${row.order_id}" }.`,
          )
          results.push({ ...base, stage: 'single_cart_partial', action: 'alerted' })
          continue
        }

        try {
          const order = await getInstasettleOrderById(row.order_id)
          if (!order) throw new Error('order not found')

          const res = await repairPartialPlanPurchase(order)
          singleStage.repaired++
          results.push({ ...base, stage: 'single_cart_partial', action: 'auto_repaired', accountId: res.accountId })
          console.log('[ProvisioningRecovery:single] auto-repaired', {
            orderId: row.order_id, accountId: res.accountId, reusedPaymentId: res.reusedPaymentId,
          })
        } catch (err: any) {
          singleStage.failed++
          console.error('[ProvisioningRecovery:single] repair failed for', row.order_id, ':', err?.message)
          await alert(
            `single-cart-partial:${row.order_id}`,
            row.order_id,
            'single_cart_partial',
            `Auto-repair FAILED for single-cart partial order ${row.order_id} (${row.email}): ${err?.message}. Run POST /api/admin/orders/repair-partial with body { orderId: "${row.order_id}" }.`,
          )
          results.push({ ...base, stage: 'single_cart_partial', action: 'repair_failed', error: err?.message })
        }
      }
    } catch (stageErr: any) {
      console.error('[ProvisioningRecovery:single] stage error:', stageErr?.message)
    }

    const pendingStage = { found: 0, redriven: 0, failed: 0, alerted: 0, frozenSkipped: 0 }
    try {
      const { rows: pendingRows } = await sql.query(`
        SELECT o.id AS order_id, o.email, o.amount_usd, o.product_id, o.authnet_trans_id, o.created_at,
               EXISTS (
                 SELECT 1 FROM users u
                 WHERE u.id = o.user_id AND u.case_frozen_at IS NOT NULL
               ) AS user_case_frozen
        FROM instasettle_orders o
        WHERE o.status = 'pending'
          AND o.authnet_trans_id IS NOT NULL
          AND o.declined_at IS NULL
          AND o.refunded_at IS NULL
          AND o.created_at < NOW() - INTERVAL '30 minutes'
          AND (
            o.cart_items_json IS NULL
            OR jsonb_typeof(o.cart_items_json) <> 'array'
            OR jsonb_array_length(o.cart_items_json) = 0
          )
          AND o.product_id NOT LIKE 'tradesea:%'
          AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.whop_payment_id = o.id)
          AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.stripe_payment_id = o.id)
        ORDER BY o.created_at DESC
        LIMIT 10
      `)
      pendingStage.found = pendingRows.length

      for (const row of pendingRows) {
        const ageDays = (Date.now() - new Date(row.created_at).getTime()) / 86_400_000
        const base = { orderId: row.order_id, email: row.email, amount: row.amount_usd, createdAt: row.created_at }

        if (row.user_case_frozen === true) {
          pendingStage.frozenSkipped++
          console.log('[ProvisioningRecovery:pending] SKIP — order owner is case-frozen', { orderId: row.order_id })
          results.push({ ...base, stage: 'paid_but_pending', action: 'user_case_frozen_skipped' })
          continue
        }

        if (ageDays > AUTO_DRIVE_MAX_AGE_DAYS) {
          pendingStage.alerted++
          await alert(
            `paid-pending:${row.order_id}`,
            row.order_id,
            'paid_but_pending',
            `Order ${row.order_id} (${row.email}, $${row.amount_usd}) has a captured Authnet transId ${row.authnet_trans_id} but no payment/account rows, and is ${Math.floor(ageDays)}d old — too old to auto-drive. Verify no out-of-band resolution (manual grant / panel refund), then complete or refund manually.`,
          )
          results.push({ ...base, stage: 'paid_but_pending', action: 'alerted' })
          continue
        }

        try {

          const txDetails = await getTransactionDetails(String(row.authnet_trans_id))
          if (Math.abs(txDetails.amount - parseFloat(row.amount_usd)) > 1) {
            pendingStage.alerted++
            await alert(
              `paid-pending:${row.order_id}`,
              row.order_id,
              'paid_but_pending',
              `Order ${row.order_id} (${row.email}) amount mismatch on re-drive: order $${row.amount_usd} vs Authnet $${txDetails.amount} (transId ${row.authnet_trans_id}). Not auto-completing — investigate.`,
            )
            results.push({ ...base, stage: 'paid_but_pending', action: 'amount_mismatch' })
            continue
          }

          const captureGood = ['capturedPendingSettlement', 'settledSuccessfully']
          if (!captureGood.includes(String(txDetails.status))) {
            pendingStage.alerted++
            await alert(
              `paid-pending:${row.order_id}`,
              row.order_id,
              'paid_but_pending',
              `Order ${row.order_id} (${row.email}) transId ${row.authnet_trans_id} has Authnet status '${txDetails.status}' — not auto-completing (charge may have been voided/refunded in the panel). Investigate.`,
            )
            results.push({ ...base, stage: 'paid_but_pending', action: 'tx_status_not_captured' })
            continue
          }

          const order = await getInstasettleOrderById(row.order_id)
          if (!order) throw new Error('order not found')

          const isActivationFee =
            order.productId.startsWith('activation_fee:') ||
            order.billingStyle === 'activation_fee'
          console.log('[ProvisioningRecovery:pending] re-driving completion', {
            orderId: order.id, isActivationFee, transId: row.authnet_trans_id,
          })
          if (isActivationFee) {
            await completeActivationFee(order, undefined, undefined)
          } else if (order.cartItems && order.cartItems.length > 1) {

            await completeMultiAccountPurchase(order, undefined, undefined)
          } else {
            await completePlanPurchase(order, undefined, undefined)
          }
          pendingStage.redriven++
          results.push({ ...base, stage: 'paid_but_pending', action: 'redriven' })
          console.log('[ProvisioningRecovery:pending] re-drive complete', { orderId: order.id })
        } catch (err: any) {
          pendingStage.failed++
          console.error('[ProvisioningRecovery:pending] re-drive failed for', row.order_id, ':', err?.message)
          await alert(
            `paid-pending:${row.order_id}`,
            row.order_id,
            'paid_but_pending',
            `Re-drive FAILED for paid-but-pending order ${row.order_id} (${row.email}, transId ${row.authnet_trans_id}): ${err?.message}`,
          )
          results.push({ ...base, stage: 'paid_but_pending', action: 'redrive_failed', error: err?.message })
        }
      }
    } catch (stageErr: any) {
      console.error('[ProvisioningRecovery:pending] stage error:', stageErr?.message)
    }

    const activationStage = { found: 0, redriven: 0, failed: 0, alerted: 0 }
    try {
      const { rows: stuckRows } = await sql.query(`
        SELECT
          ai.id AS invoice_id,
          ai.eval_account_id,
          ai.user_id,
          ai.stripe_payment_intent_id AS order_id,
          q.id AS failed_task_id,
          q.last_error,
          q.updated_at AS task_updated_at,
          (SELECT COUNT(*)::int FROM provisioning_queue q3
            WHERE q3.account_id = ai.eval_account_id AND q3.task_type = 'activation_funded') AS task_generations
        FROM activation_invoices ai
        JOIN LATERAL (
          SELECT id, last_error, updated_at
          FROM provisioning_queue
          WHERE account_id = ai.eval_account_id
            AND task_type = 'activation_funded'
            AND status = 'failed'
          ORDER BY created_at DESC
          LIMIT 1
        ) q ON TRUE
        WHERE ai.status = 'paid'
          AND ai.stripe_payment_intent_id IS NOT NULL
          AND q.updated_at < NOW() - INTERVAL '30 minutes'
          AND NOT EXISTS (
            SELECT 1 FROM provisioning_queue q2
            WHERE q2.account_id = ai.eval_account_id
              AND q2.task_type = 'activation_funded'
              AND q2.status IN ('pending', 'processing', 'in_progress')
          )
          AND NOT EXISTS (
            SELECT 1 FROM accounts f
            WHERE f.funded_eval_account_id = ai.eval_account_id
              AND f.account_type = 'funded'
              AND f.status NOT IN ('cancelled', 'failed', 'provisioning_failed', 'disabled')
          )
        ORDER BY q.updated_at ASC
        LIMIT 10
      `)
      activationStage.found = stuckRows.length

      for (const row of stuckRows) {
        const taskAgeDays = (Date.now() - new Date(row.task_updated_at).getTime()) / 86_400_000
        const base = { invoiceId: row.invoice_id, evalAccountId: row.eval_account_id, orderId: row.order_id }

        if (Number(row.task_generations) >= 3 || taskAgeDays > ACTIVATION_TASK_MAX_AGE_DAYS) {
          activationStage.alerted++
          await alert(
            `activation-stuck:${row.eval_account_id}`,
            row.eval_account_id,
            'activation_funded_stuck',
            `Paid activation invoice ${row.invoice_id} (eval ${row.eval_account_id}) has a terminal-failed activation_funded task (${row.task_generations} generations, last error: ${String(row.last_error || 'unknown').slice(0, 300)}). ${Number(row.task_generations) >= 3 ? 'Retry budget exhausted' : 'Task too old to auto-drive'} — the trader is hard-blocked by 'Activation already paid'. Manual repair or refund required.`,
          )
          results.push({ ...base, stage: 'activation_stuck', action: 'alerted' })
          continue
        }

        try {
          const order = await getInstasettleOrderById(row.order_id)
          if (!order) {

            activationStage.alerted++
            await alert(
              `activation-stuck:${row.eval_account_id}`,
              row.eval_account_id,
              'activation_funded_stuck',
              `Paid activation invoice ${row.invoice_id} (eval ${row.eval_account_id}) has a terminal-failed activation_funded task but no matching order for payment ref ${row.order_id}. Manual reconciliation required.`,
            )
            results.push({ ...base, stage: 'activation_stuck', action: 'order_not_found' })
            continue
          }
          console.log('[ProvisioningRecovery:activation] re-driving completeActivationFee', {
            orderId: order.id, evalAccountId: row.eval_account_id, failedTaskId: row.failed_task_id,
          })
          await completeActivationFee(order, undefined, undefined)
          activationStage.redriven++
          results.push({ ...base, stage: 'activation_stuck', action: 'redriven' })
        } catch (err: any) {
          activationStage.failed++
          console.error('[ProvisioningRecovery:activation] re-drive failed for eval', row.eval_account_id, ':', err?.message)
          await alert(
            `activation-stuck:${row.eval_account_id}`,
            row.eval_account_id,
            'activation_funded_stuck',
            `Re-drive FAILED for paid activation invoice ${row.invoice_id} (eval ${row.eval_account_id}): ${err?.message}`,
          )
          results.push({ ...base, stage: 'activation_stuck', action: 'redrive_failed', error: err?.message })
        }
      }
    } catch (stageErr: any) {
      console.error('[ProvisioningRecovery:activation] stage error:', stageErr?.message)
    }

    console.log('[DetectMultiCartUndergrants]', {
      found: rows.length, repaired, repairFailed, alertsSent,
      singleCart: singleStage, pendingRedrive: pendingStage, activationStuck: activationStage,
    })
    return NextResponse.json({
      success: true,
      found: rows.length,
      repaired,
      repairFailed,
      alertsSent,
      singleCart: singleStage,
      pendingRedrive: pendingStage,
      activationStuck: activationStage,
      orders: results,
    })
  } catch (error: any) {
    console.error('[DetectMultiCartUndergrants] error:', error?.message || error)
    return NextResponse.json({ error: error?.message || 'Detection failed' }, { status: 500 })
  }
}
