import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getAccountById,
  getAccountsByUserId,
  getActivationInvoiceByEvalAccount,
  enqueueProvisioningTask,
  enqueueTradeseaActivationTaskStrict,
  logWebhook,
} from '@/lib/db'
import { isLiveFundedAccount } from '@/lib/accountRules'
import { numericToSizeKey } from '@/lib/volumetrica'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import {
  loadTradeseaActivationContract,
  TradeseaActivationContractError,
  type TradeseaActivationContract,
} from '@/lib/tradesea-activation-contract'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const evalAccountId: string | undefined =
      typeof body.evalAccountId === 'string' && body.evalAccountId.trim().length > 0
        ? body.evalAccountId.trim()
        : undefined

    if (!evalAccountId) {
      return NextResponse.json({ error: 'evalAccountId required' }, { status: 400 })
    }

    const evalAccount = await getAccountById(evalAccountId)
    if (!evalAccount) {
      return NextResponse.json({ error: `Eval account ${evalAccountId} not found` }, { status: 404 })
    }
    if (evalAccount.accountType !== 'evaluation') {
      return NextResponse.json({
        error: `Account ${evalAccountId} is not an evaluation (type=${evalAccount.accountType})`,
      }, { status: 400 })
    }

    const providerResolution = resolveStoredAccountProvider(evalAccount)
    if (providerResolution.kind === 'invalid') {
      return NextResponse.json({
        error: 'Evaluation provider attribution is invalid. Reconcile this activation manually.',
        code: 'account_provider_attribution_invalid',
        manualReconciliationRequired: true,
      }, { status: 409 })
    }

    const invoice = await getActivationInvoiceByEvalAccount(evalAccountId)
    if (!invoice) {
      return NextResponse.json({
        error: 'No activation invoice for this eval — STUCK-PAID does not apply',
      }, { status: 400 })
    }
    if (invoice.status !== 'paid') {
      return NextResponse.json({
        error: `Activation invoice status='${invoice.status}', expected 'paid' — STUCK-PAID does not apply`,
        invoiceId: invoice.id,
      }, { status: 400 })
    }

    const userAccounts = await getAccountsByUserId(evalAccount.userId).catch(() => [])
    const liveFunded = userAccounts.find(a =>
      a.fundedEvalAccountId === evalAccountId
      && a.accountType === 'funded'
      && isLiveFundedAccount(a),
    )
    if (liveFunded) {
      return NextResponse.json({
        ok: false,
        message: `Eval ${evalAccountId} already has live funded counterpart ${liveFunded.id} (status=${liveFunded.status}). Not STUCK-PAID — auto-activate should be detecting this.`,
        liveFundedId: liveFunded.id,
      })
    }

    const user = await getUserById(evalAccount.userId)
    if (!user) {
      return NextResponse.json({ error: 'Eval account user not found' }, { status: 404 })
    }

    let tradeseaContract: TradeseaActivationContract | null = null
    if (providerResolution.provider === 'tradesea') {
      try {
        tradeseaContract = await loadTradeseaActivationContract({
          evalAccountId,
          expectedUserId: evalAccount.userId,
          expectedInvoiceId: invoice.id,
          phase: 'dispatch',
          requirePaymentEvidence: true,
        })
      } catch (error: any) {
        if (!(error instanceof TradeseaActivationContractError)) throw error
        console.error(
          `[AdminRepairStuckPaid] refusing TradeSea repair eval=${evalAccountId} evidence=${error.code}: ${error.message}`,
        )
        return NextResponse.json({
          error: 'TradeSea repair requires an exact captured Authnet invoice, order, and payment proof. Reconcile or refund this activation manually.',
          code: 'tradesea_activation_repair_evidence_invalid',
          evidenceCode: error.code,
          manualReconciliationRequired: true,
        }, { status: 409 })
      }
    }

    const taskRes = await sql.query(
      `SELECT id, status, attempts, max_attempts, last_error, next_attempt_at, created_at
         FROM provisioning_queue
        WHERE account_id = $1 AND task_type = 'activation_funded'
        ORDER BY created_at DESC`,
      [evalAccountId],
    )
    const tasks = taskRes.rows

    const pendingTask = tasks.find(r =>
      r.status === 'pending'
      || r.status === 'processing'
      || r.status === 'in_progress',
    )
    const failedTask = tasks.find(r => r.status === 'failed')

    let action: 'reset' | 'enqueue' | 'noop' | 'strict_reconcile'
    let taskId: string

    if (tradeseaContract) {
      try {
        taskId = await enqueueTradeseaActivationTaskStrict({
          accountId: tradeseaContract.evalAccount.id,
          userId: tradeseaContract.owner.id,
          payload: {
            evalAccountId: tradeseaContract.evalAccount.id,
            sizeKey: numericToSizeKey(tradeseaContract.accountSize),
            accountStyle: tradeseaContract.accountStyle,
            volumetricaUserId: tradeseaContract.owner.volumetricaUserId,
            userEmail: tradeseaContract.owner.email,
            userName: tradeseaContract.owner.name,
            activationInvoiceId: tradeseaContract.invoice.id,
            activationOrderId:
              tradeseaContract.invoice.stripePaymentIntentId!.trim(),
            activationPaymentId: tradeseaContract.payment!.id,
          },
        })
      } catch (error: any) {
        if (!error?.message?.includes('conflicting payment evidence')) throw error
        console.error(
          `[AdminRepairStuckPaid] refusing TradeSea repair eval=${evalAccountId}: ${error.message}`,
        )
        return NextResponse.json({
          error: 'The active TradeSea activation task has conflicting payment evidence. Reconcile or refund this activation manually.',
          code: 'tradesea_activation_repair_task_conflict',
          manualReconciliationRequired: true,
        }, { status: 409 })
      }
      action = pendingTask ? 'strict_reconcile' : 'enqueue'
    } else if (pendingTask) {
      action = 'noop'
      taskId = pendingTask.id
    } else if (failedTask) {
      action = 'reset'
      await sql.query(
        `UPDATE provisioning_queue
            SET status = 'pending',
                attempts = 0,
                next_attempt_at = NOW(),
                last_error = NULL,
                updated_at = NOW()
          WHERE id = $1`,
        [failedTask.id],
      )
      taskId = failedTask.id
    } else {
      action = 'enqueue'
      const sizeKey = numericToSizeKey(evalAccount.accountSize)
      taskId = await enqueueProvisioningTask({
        accountId: evalAccountId,
        userId: user.id,
        taskType: 'activation_funded',
        payload: {
          evalAccountId,
          sizeKey,
          volumetricaUserId: user.volumetricaUserId,
          userEmail: user.email,
          userName: user.name,
        },
      })
    }

    await logWebhook({
      source: 'admin-repair-stuck-paid',
      entityId: evalAccountId,
      entityType: 'account',
      payload: {
        admin: admin.email,
        ownerEmail: user.email,
        action,
        taskId,
        existingTaskCount: tasks.length,
        invoiceId: invoice.id,
        lastError: failedTask?.last_error ?? null,
      },
      processed: true,
    }).catch(() => {})

    console.log("[AdminRepairStuckPaid] [repair-stuck-paid/route.ts:218]"
    )

    return NextResponse.json({
      ok: true,
      action,
      evalAccountId,
      taskId,
      ownerEmail: user.email,
      existingTaskCount: tasks.length,
      message:
        action === 'reset'
          ? 'Reset failed activation_funded task to pending — next /api/cron/process-provisioning run will retry.'
          : action === 'strict_reconcile'
          ? 'Validated or hydrated the active TradeSea task with exact Authnet invoice, order, and payment evidence.'
          : action === 'enqueue'
          ? tradeseaContract
            ? 'Strictly enqueued a TradeSea activation task with exact Authnet invoice, order, and payment evidence.'
            : 'Enqueued fresh activation_funded task — next /api/cron/process-provisioning run will process.'
          : 'Existing activation_funded task already pending/processing — no action taken.',
    })
  } catch (error: any) {
    console.error('[AdminRepairStuckPaid] error:', error?.message)
    return NextResponse.json({ error: error?.message || 'Repair failed' }, { status: 500 })
  }
}
