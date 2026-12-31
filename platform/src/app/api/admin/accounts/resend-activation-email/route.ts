import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getUserByEmail,
  getAccountById,
  getAccountsByUserId,
  getActivationInvoiceByEvalAccount,
  createActivationInvoice,
  logWebhook,
} from '@/lib/db'
import { generateActivationToken } from '@/lib/activation'
import { sendActivationFeeEmail } from '@/lib/email'
import { classifyAccountGeneration } from '@/lib/accountRules'
import { getAccountConfig, numericToSizeKey } from '@/lib/volumetrica'
import { ACTIVATION_FEE } from '@/lib/whop'

export const dynamic = 'force-dynamic'

const ELIGIBLE_STATUSES = ['passed', 'pending_activation', 'awaiting_activation']

const ACTIVATION_BILLING_STYLES = new Set(['activation', 'activation_fee'])

interface ResendResult {
  accountId: string
  ok: boolean
  message: string
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))

    let ids: string[] = []
    let lookupContext = ''

    if (typeof body.userEmail === 'string' && body.userEmail.trim().length > 0) {
      const email = body.userEmail.trim().toLowerCase()
      lookupContext = `userEmail=${email}`
      const user = await getUserByEmail(email)
      if (!user) {
        return NextResponse.json({ error: `No user found with email ${email}` }, { status: 404 })
      }
      const accounts = await getAccountsByUserId(user.id)

      ids = accounts
        .filter(a => a.accountType === 'evaluation')
        .map(a => a.id)
      if (ids.length === 0) {
        return NextResponse.json({
          error: `${email} has no evaluation accounts.`,
          userId: user.id,
        }, { status: 404 })
      }
    } else if (Array.isArray(body.evalAccountIds)) {
      ids = body.evalAccountIds.filter((s: any) => typeof s === 'string' && s.length > 0)
      lookupContext = `evalAccountIds[${ids.length}]`
    } else if (typeof body.evalAccountId === 'string' && body.evalAccountId.length > 0) {
      ids = [body.evalAccountId]
      lookupContext = `evalAccountId=${body.evalAccountId}`
    }

    if (ids.length === 0) {
      return NextResponse.json({ error: 'evalAccountIds, evalAccountId, or userEmail required' }, { status: 400 })
    }
    if (ids.length > 50) {
      return NextResponse.json({ error: 'Max 50 ids per call' }, { status: 400 })
    }
    console.log("[AdminResendActivation] [resend-activation-email/route.ts:78]")

    const results: ResendResult[] = []

    for (const evalAccountId of ids) {
      try {
        const account = await getAccountById(evalAccountId)
        if (!account) {
          results.push({ accountId: evalAccountId, ok: false, message: 'Account not found' })
          continue
        }
        if (account.accountType !== 'evaluation') {
          results.push({ accountId: evalAccountId, ok: false, message: `Not an evaluation account (type=${account.accountType})` })
          continue
        }
        if (!account.billingStyle || !ACTIVATION_BILLING_STYLES.has(account.billingStyle)) {
          results.push({
            accountId: evalAccountId,
            ok: false,
            message: `Not eligible for activation email (billingStyle=${account.billingStyle || 'null'}). Standard-billing customers should use Tools → Backfill Missed Passes instead.`,
          })
          continue
        }
        if (!ELIGIBLE_STATUSES.includes(account.status)) {
          results.push({ accountId: evalAccountId, ok: false, message: `Status ${account.status} is not eligible for activation` })
          continue
        }

        const owner = await getUserById(account.userId)
        if (!owner?.email) {
          results.push({ accountId: evalAccountId, ok: false, message: 'Account owner not found or missing email' })
          continue
        }

        let invoice = await getActivationInvoiceByEvalAccount(evalAccountId)
        if (!invoice) {
          const newToken = generateActivationToken(evalAccountId, owner.id)
          invoice = await createActivationInvoice({
            userId: owner.id,
            evalAccountId,
            token: newToken,
            amount: ACTIVATION_FEE,
          })
          if (!invoice) {
            results.push({ accountId: evalAccountId, ok: false, message: 'Failed to create activation invoice' })
            continue
          }
          console.log(`[AdminResendActivation] Lazy-created invoice for eval ${evalAccountId}`)
        }
        if (invoice.status === 'paid') {
          results.push({ accountId: evalAccountId, ok: false, message: 'Activation already paid' })
          continue
        }

        const sizeKey = numericToSizeKey(account.accountSize)
        const config = getAccountConfig(sizeKey)

        await sendActivationFeeEmail(
          owner.email,
          owner.name || 'Trader',
          evalAccountId,
          config.size,
          config.maxDrawdown,
          undefined,
          undefined,
          classifyAccountGeneration(account),
          account.splitBasisAt ?? account.createdAt,
          account.accountStyle,
        )

        await logWebhook({
          source: 'admin-resend-activation',
          entityId: evalAccountId,
          entityType: 'account',
          statusBefore: account.status,
          statusAfter: account.status,
          payload: {
            admin: admin.email,
            ownerEmail: owner.email,
            invoiceId: invoice.id,
            amountCents: invoice.amount,
          },
          processed: true,
        }).catch(() => {})

        console.log("[AdminResendActivation] [resend-activation-email/route.ts:163]")
        results.push({ accountId: evalAccountId, ok: true, message: `Email sent to ${owner.email}` })
      } catch (perIdErr: any) {
        console.error(`[AdminResendActivation] Failed for ${evalAccountId}:`, perIdErr?.message)
        results.push({ accountId: evalAccountId, ok: false, message: perIdErr?.message || 'Unknown error' })
      }
    }

    const sent = results.filter(r => r.ok).length
    return NextResponse.json({ success: true, sent, total: results.length, results })
  } catch (error: any) {
    console.error('[AdminResendActivation][FAIL]', { code: error?.code, message: error?.message, stack: error?.stack })
    return NextResponse.json({ error: error?.message || 'Failed to resend activation email' }, { status: 500 })
  }
}
