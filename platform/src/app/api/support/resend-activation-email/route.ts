import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import {
  ensureSchema,
  getUserById,
  getAccountById,
  getActivationInvoiceByEvalAccount,
  createActivationInvoice,
} from '@/lib/db'
import { generateActivationToken } from '@/lib/activation'
import { sendActivationFeeEmail } from '@/lib/email'
import { classifyAccountGeneration } from '@/lib/accountRules'
import { getAccountConfig, numericToSizeKey } from '@/lib/volumetrica'
import { ACTIVATION_FEE } from '@/lib/whop'

export const dynamic = 'force-dynamic'

const ELIGIBLE_STATUSES = ['passed', 'pending_activation', 'awaiting_activation']

const ACTIVATION_BILLING_STYLES = new Set(['activation', 'activation_fee'])

export async function POST(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  let accountId = ''
  try {
    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : ''
    if (!accountId) {
      return supportJson({ error: 'accountId required' }, { status: 400 })
    }

    const fail = async (reason: string, message: string, status: number) => {
      await logSupportAudit({
        actorUserId: actor.id, actorEmail: actor.email, actorRole: role,
        action: 'support.resend_activation_email',
        targetAccountId: accountId,
        result: 'failure', failureReason: reason,
      })
      return supportJson({ error: message }, { status })
    }

    const account = await getAccountById(accountId)
    if (!account) return fail('account_not_found', 'Account not found', 404)
    if (account.accountType !== 'evaluation') {
      return fail('not_evaluation', `Not an evaluation account (type=${account.accountType})`, 400)
    }
    if (!account.billingStyle || !ACTIVATION_BILLING_STYLES.has(account.billingStyle)) {
      return fail(
        'not_activation_billing',
        `Not eligible for an activation email (billingStyle=${account.billingStyle || 'null'}). Standard-billing customers need an admin instead.`,
        400,
      )
    }
    if (!ELIGIBLE_STATUSES.includes(account.status)) {
      return fail('ineligible_status', `Status ${account.status} is not eligible for activation`, 400)
    }

    const owner = await getUserById(account.userId)
    if (!owner?.email) return fail('owner_missing', 'Account owner not found', 404)

    let invoice = await getActivationInvoiceByEvalAccount(accountId)
    if (!invoice) {
      const newToken = generateActivationToken(accountId, owner.id)
      invoice = await createActivationInvoice({
        userId: owner.id,
        evalAccountId: accountId,
        token: newToken,
        amount: ACTIVATION_FEE,
      })
      if (!invoice) return fail('invoice_create_failed', 'Failed to create activation invoice', 500)
    }
    if (invoice.status === 'paid') {
      return fail('already_paid', 'Activation is already paid — nothing to resend', 409)
    }

    const config = getAccountConfig(numericToSizeKey(account.accountSize))

    await sendActivationFeeEmail(
      owner.email,
      owner.name || 'Trader',
      accountId,
      config.size,
      config.maxDrawdown,
      undefined,
      undefined,
      classifyAccountGeneration(account),
      account.splitBasisAt ?? account.createdAt,
      account.accountStyle,
    )

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.resend_activation_email',
      targetUserId: owner.id,
      targetEmail: owner.email,
      targetAccountId: accountId,
      result: 'success',
      detail: `invoice=${invoice.id}`,
    })

    return supportJson({ ok: true, message: `Activation email sent to ${owner.email}` })
  } catch (error: any) {
    console.error('[SupportResendActivation] failed:', error?.message || error)
    await logSupportAudit({
      actorUserId: actor.id, actorEmail: actor.email, actorRole: role,
      action: 'support.resend_activation_email',
      targetAccountId: accountId || null,
      result: 'failure', failureReason: error?.message || 'unknown_error',
    })
    return supportJson({ error: 'Failed to resend activation email' }, { status: 500 })
  }
}
