import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  getUserById,
  getActivationInvoiceByEvalAccount,
  getAccountById,
  createInstasettleOrder,
  setAuthnetTransId,
  getInstasettleOrderById,
  createActivationInvoice,
  updateAccount,
  acquireUserProvisioningLock,
  releaseUserProvisioningLock,
  ensureSchema,
} from '@/lib/db'
import { generateActivationToken } from '@/lib/activation'
import { ACTIVATION_FEE } from '@/lib/whop'
import { ACTIVATION_FEE_USD } from '@/lib/crypto-payments'
import { chargeWithNonce } from '@/lib/authnet'
import { completeActivationFee } from '@/lib/order-completion'
import { rateLimit, chargeCooldownActive, recordChargeDecline, claimChargeDup, releaseChargeDup } from '@/lib/rate-limit'
import { chargeBudgetGuard, recordChargeDeclineGlobal } from '@/lib/charge-budget'
import { clientIpFrom } from '@/lib/turnstile'
import { sql } from '@vercel/postgres'
import { isActivationBilling } from '@/lib/accountRules'
import {
  getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED,
} from '@/lib/tradesea-release-policy'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

let columnWidened = false
async function ensureProductIdColumn() {
  if (columnWidened) return
  try {
    await sql`ALTER TABLE instasettle_orders ALTER COLUMN product_id TYPE VARCHAR(255)`
    columnWidened = true
  } catch { columnWidened = true }
}

export const dynamic = 'force-dynamic'

function generateId(prefix: string): string {
  const timestamp = Date.now().toString(36)
  const randomPart = Math.random().toString(36).slice(2, 11)
  return `${prefix}_${timestamp}_${randomPart}`
}

function generateAuthnetRefId(): string {
  return 'rl' + crypto.randomBytes(9).toString('hex')
}

export async function POST(request: NextRequest) {
  try {
    const jwt = request.cookies.get('token')?.value
    if (!jwt) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(jwt)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const body = await request.json().catch(() => ({}))
    const evalAccountId: string | undefined = body.evalAccountId
    if (!evalAccountId) {
      return NextResponse.json({ error: 'evalAccountId required' }, { status: 400 })
    }

    const evalAccount = await getAccountById(evalAccountId)
    if (!evalAccount || evalAccount.userId !== payload.userId) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    const providerResolution = resolveStoredAccountProvider(evalAccount)
    if (providerResolution.kind === 'invalid') {
      console.error(
        `[Activate] invalid provider attribution account=${evalAccount.id} reason=${providerResolution.reason}`,
      )
      return NextResponse.json({
        error: 'Account provider attribution is invalid. Please contact support.',
        code: 'account_provider_attribution_invalid',
      }, { status: 409 })
    }
    const evalProvider = providerResolution.provider

    if (evalProvider === 'tradesea') {
      const decision = getTradeseaReleaseDecision('activation_purchase')
      if (!decision.allowed) {
        console.log(`[Activate] TradeSea activation blocked reason=${decision.reason} ceiling=${decision.ceiling}`)
        return NextResponse.json(TRADESEA_CUSTOMER_PURCHASE_DISABLED, { status: 503 })
      }
    }

    const rlResult = await rateLimit(
      request,
      { maxRequests: 10, windowMs: 60_000, message: 'Too many activation attempts. Please wait a minute.' },
      payload.userId,
    )
    if (rlResult) return rlResult

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    if (user.caseFrozenAt) {
      console.warn('[Activate] case-frozen user blocked', user.id)
      return NextResponse.json(
        { error: 'This account is not eligible for activation right now. Please contact support@example.com.' },
        { status: 403 },
      )
    }

    const cooldown = await chargeCooldownActive(request, user.email)
    if (cooldown) return cooldown

    const budgetGuard = await chargeBudgetGuard()
    if (budgetGuard) return budgetGuard

    await ensureSchema()

    if (!['passed', 'pending_activation', 'awaiting_activation'].includes(evalAccount.status)) {
      return NextResponse.json({ error: 'Account is not eligible for activation' }, { status: 400 })
    }

    if (evalProvider === 'wealthcharts') {
      return NextResponse.json({
        error: 'This WealthCharts account does not require an activation fee — your funded account is created automatically when you pass. Refresh the dashboard or contact support.',
      }, { status: 400 })
    }

    if (!isActivationBilling(evalAccount.billingStyle)) {
      return NextResponse.json({
        error: 'This account does not require an activation fee. If your funded account hasn\'t appeared yet, refresh the dashboard or contact support.',
      }, { status: 400 })
    }

    await ensureProductIdColumn()

    let invoice = await getActivationInvoiceByEvalAccount(evalAccountId)

    let failBranch: 'none' | 'lock-busy' | 'createInvoice-null' | 'unknown' = 'none'
    if (!invoice) {

      const gotLock = await acquireUserProvisioningLock(user.id)
      if (gotLock) {
        try {
          invoice = await getActivationInvoiceByEvalAccount(evalAccountId)
          if (!invoice) {
            console.log(`[Activate] No invoice for eval ${evalAccountId} — creating lazily under user lock`)
            const token = generateActivationToken(evalAccountId, user.id)
            invoice = await createActivationInvoice({
              userId: user.id,
              evalAccountId,
              token,
              amount: ACTIVATION_FEE,
            })

            if (invoice && evalAccount.status === 'passed') {
              await updateAccount(evalAccountId, { status: 'awaiting_activation' }).catch(() => {})
            }
            if (!invoice) failBranch = 'createInvoice-null'
          }
        } finally {
          await releaseUserProvisioningLock(user.id)
        }
      } else {

        for (let i = 0; i < 5; i++) {
          await new Promise(r => setTimeout(r, 500))
          invoice = await getActivationInvoiceByEvalAccount(evalAccountId)
          if (invoice) break
        }
        if (!invoice) failBranch = 'lock-busy'
      }
      if (!invoice) {
        if (failBranch === 'none') failBranch = 'unknown'
        console.error(`[Activate] Failed to lazy-create activation invoice for eval ${evalAccountId} user=${user.id} branch=${failBranch}`)
        return NextResponse.json({ error: 'Could not initialise activation invoice — please contact support' }, { status: 500 })
      }
    }
    if (invoice.status === 'paid') {
      return NextResponse.json({ error: 'Activation already paid', alreadyPaid: true }, { status: 400 })
    }

    const orderId = generateId('craf')
    const nonce = crypto.randomBytes(32).toString('hex')
    const productIdStr = `activation_fee:${evalAccountId}:${invoice.id}`
    const paymentMethod = body.paymentMethod || 'card'

    if (paymentMethod !== 'card') {
      return NextResponse.json(
        { error: 'Crypto payments are no longer supported. Please pay with card.' },
        { status: 400 },
      )
    }

    if (paymentMethod === 'card') {
      const dataDescriptor = body.dataDescriptor
      const dataValue = body.dataValue
      if (!dataDescriptor || !dataValue) {
        return NextResponse.json({ error: 'Card payment token required' }, { status: 400 })
      }

      const authnetRefId = generateAuthnetRefId()

      await createInstasettleOrder({
        id: orderId,
        userId: user.id,
        email: user.email,
        nonce,
        amountUsd: ACTIVATION_FEE_USD,
        productId: productIdStr,
        accountSize: String(evalAccount.accountSize ?? 50000),

        billingStyle: 'activation',
        platform: 0,
        addressIn: 'card_payment',
        paymentMethod: 'card',
        authnetRefId,
        provider: evalProvider,
      })

      const chargeSignature = [productIdStr, Math.round(ACTIVATION_FEE_USD * 100)].join('|')
      const dupBlocked = await claimChargeDup(user.email, chargeSignature)
      if (dupBlocked) return dupBlocked

      let transId: string
      try {
        const charge = await chargeWithNonce({
          orderId: authnetRefId,
          amount: ACTIVATION_FEE_USD,
          description: 'Pilot Firm - Activation Fee',
          customerEmail: user.email,
          dataDescriptor,
          dataValue,
          customerIP: clientIpFrom(request),
          context: { source: 'activate', userId: user.id },
        })
        transId = charge.transId

        const { screenChargeForFraud } = await import('@/lib/card-fraud-screen')
        await screenChargeForFraud({ userId: user.id, email: user.email, cardLast4: charge.cardLast4, cardBrand: charge.cardBrand, cvvResult: charge.cvvResult, source: 'activate' }).catch(() => {})
      } catch (chargeErr: any) {

        await recordChargeDecline(request, user.email)
        await recordChargeDeclineGlobal()

        const rc = chargeErr?.declineInfo?.responseCode
        if (rc === '2' || rc === '3') {
          await releaseChargeDup(user.email, chargeSignature)
        } else {
          console.warn('[Activate] duplicate-charge claim NOT released (held/ambiguous outcome) — kept to prevent a duplicate charge', { orderId, responseCode: rc ?? null })
        }

        console.error('[Activate] Card charge failed:', chargeErr)
        return NextResponse.json({ error: chargeErr?.message || 'Card declined' }, { status: 402 })
      }

      await setAuthnetTransId(orderId, transId)

      const order = await getInstasettleOrderById(orderId)
      if (!order) {
        console.error('[Activate] Order re-fetch returned null after write:', orderId)
        return NextResponse.json(
          { error: 'Order write race — please contact support', orderId, transId },
          { status: 500 }
        )
      }

      await completeActivationFee(order)

      console.log('[Activate] Card activation fee charged:', orderId, 'AuthNet:', transId)

      return NextResponse.json({
        orderId,
        transId,
        amountUsd: ACTIVATION_FEE_USD,
        status: 'completed',
        paymentMethod: 'card',
      })
    }

    return NextResponse.json({ error: 'No payment branch matched' }, { status: 500 })
  } catch (error: any) {
    console.error('[Activate API] Error:', error)
    return NextResponse.json({ error: error?.message || 'Activation checkout failed' }, { status: 500 })
  }
}
