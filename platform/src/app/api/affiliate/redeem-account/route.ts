import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  assertPayoutMoneyAuthoritySchemaReady,
  getUserById,
  getAffiliatePayoutByCreditToken,
  consumeAffiliateCommissionForCredit,
  claimCommissionCreditToken,
  failCommissionCreditClaim,
  finalizeCommissionCreditGrant,
  getAffiliateLifetimePaidAndPending,
  tryStampAffiliateTaxEmailCooldown,
  setAccountGrantAudit,
  type AffiliatePayout,
} from '@/lib/db'
import { provisionAccountForUser, GrantAccountError, type GrantBillingStyle } from '@/lib/grant-account'
import { provisionWealthchartsAccount, WealthChartsGrantError } from '@/lib/wealthcharts/grant'
import { getOneTimePrice } from '@/lib/crypto-payments'
import { walletDiscountedPrice } from '@/lib/promo'
import { flagAffiliateSelfDealing } from '@/lib/affiliate-fraud'
import { AFFILIATE_TAX_FORM_THRESHOLD_CENTS } from '@/lib/affiliate-auto-payout-core'
import { sendAffiliateTaxFormRequestEmail } from '@/lib/email'
import { canonicalCheckoutProvider } from '@/lib/checkout-provider-canonicalization'
import {
  getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED,
} from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

const VALID_SIZES = ['25k', '50k', '100k', '150k']

const VALID_BILLING_STYLES: GrantBillingStyle[] = ['standard', 'activation']

const SIZE_KEY_TO_NUMERIC: Record<string, 25000 | 50000 | 100000 | 150000> = {
  '25k': 25000,
  '50k': 50000,
  '100k': 100000,
  '150k': 150000,
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const hasExplicitProvider =
      body !== null
      && typeof body === 'object'
      && !Array.isArray(body)
      && Object.prototype.hasOwnProperty.call(body, 'provider')

    let provider: 'volumetrica' | 'wealthcharts' = 'volumetrica'
    if (hasExplicitProvider) {
      const requestedProvider = canonicalCheckoutProvider(body.provider)
      if (!requestedProvider) {
        return NextResponse.json(
          {
            error: 'Invalid account provider.',
            code: 'account_provider_invalid',
          },
          { status: 400 },
        )
      }
      if (requestedProvider === 'tradesea') {
        const decision = getTradeseaReleaseDecision('new_eval_purchase')
        console.log(
          `[affiliate/redeem-account] TradeSea redemption blocked reason=${decision.reason} ceiling=${decision.ceiling}`,
        )
        return NextResponse.json(TRADESEA_CUSTOMER_PURCHASE_DISABLED, { status: 503 })
      }
      provider = requestedProvider
    }

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
    if (!user.isAffiliate) {
      return NextResponse.json({ error: 'Not an affiliate' }, { status: 403 })
    }

    await assertPayoutMoneyAuthoritySchemaReady()

    try {
      const idx = await sql.query(
        `SELECT indexname FROM pg_indexes
          WHERE indexname IN ('uq_affiliate_credit_inflight', 'uq_affiliate_payouts_credit_idem')`,
      )
      const present = new Set(idx.rows.map((r: any) => r.indexname))
      const missing = ['uq_affiliate_credit_inflight', 'uq_affiliate_payouts_credit_idem'].filter(n => !present.has(n))
      if (missing.length > 0) {
        console.error(
          `[affiliate/redeem-account] credit-rail guard index(es) MISSING after ensureSchema: ${missing.join(', ')} — refusing redemption (no concurrency/idempotency guard).`,
        )
        return NextResponse.json(
          { error: 'Redemption temporarily unavailable — please retry shortly.' },
          { status: 503 },
        )
      }
    } catch (idxErr: any) {

      console.error('[affiliate/redeem-account] credit-rail guard index presence check failed:', idxErr?.message)
      return NextResponse.json(
        { error: 'Redemption temporarily unavailable — please retry shortly.' },
        { status: 503 },
      )
    }

    if (user.purchaseBlocked) {
      console.warn(`[affiliate/redeem-account] BLOCKED — affiliate ${user.id} is chargeback-banned (purchase_blocked); redemption refused.`)
      return NextResponse.json({ error: 'This account is not eligible.' }, { status: 403 })
    }

    if (user.caseFrozenAt) {
      console.warn(`[affiliate/redeem-account] BLOCKED — affiliate ${user.id} is case-frozen; redemption refused.`)
      return NextResponse.json({ error: 'This account is not eligible.' }, { status: 403 })
    }

    const ptDayOfMonth = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', day: 'numeric' }).format(new Date()),
    )
    if (Number.isFinite(ptDayOfMonth) && ptDayOfMonth <= 8) {
      return NextResponse.json(
        {
          error: 'Wallet purchases are paused during the first 8 days of each month while affiliate payouts process. Redemptions reopen on the 9th (Pacific time).',
          payoutGap: true,
        },
        { status: 403 },
      )
    }

    const accountSize: string = typeof body.accountSize === 'string' ? body.accountSize.trim() : ''
    const billingStyle: string = typeof body.billingStyle === 'string' ? body.billingStyle.trim() : ''
    const idempotencyToken: string = typeof body.idempotencyToken === 'string' ? body.idempotencyToken.trim() : ''

    const accountStyle: 'track' | 'street' = body.accountStyle === 'street' ? 'street' : 'track'

    if (!idempotencyToken) {
      return NextResponse.json({ error: 'idempotencyToken is required' }, { status: 400 })
    }
    if (idempotencyToken.length > 80) {
      return NextResponse.json({ error: 'idempotencyToken too long (max 80)' }, { status: 400 })
    }
    if (!VALID_SIZES.includes(accountSize)) {
      return NextResponse.json({ error: 'Invalid account size' }, { status: 400 })
    }
    if (!VALID_BILLING_STYLES.includes(billingStyle as GrantBillingStyle)) {

      return NextResponse.json(
        { error: 'Invalid billing style — only Standard and Activation evals can be redeemed with commission credit.' },
        { status: 400 },
      )
    }
    if (accountSize === '25k' && billingStyle === 'activation') {

      return NextResponse.json(
        { error: 'The $25K account is not available with Activation billing — please choose Standard.' },
        { status: 400 },
      )
    }
    if (accountStyle === 'street' && billingStyle !== 'standard') {

      return NextResponse.json(
        { error: 'Electric evaluations are Standard billing only.' },
        { status: 400 },
      )
    }

    const numericSize = SIZE_KEY_TO_NUMERIC[accountSize]
    const finalBillingStyle = billingStyle as GrantBillingStyle

    if (!user.name || !user.surname) {
      return NextResponse.json(
        { error: 'Your profile is incomplete — add your first and last name before redeeming an account.' },
        { status: 422 },
      )
    }

    const stickerUsd = getOneTimePrice(accountSize, finalBillingStyle,   false, null, accountStyle)
    const priceCents = Math.round(
      walletDiscountedPrice(stickerUsd, { accountStyle, billingStyle: finalBillingStyle }) * 100,
    )
    if (!(priceCents > 0)) {
      return NextResponse.json({ error: 'Could not price this product' }, { status: 400 })
    }

    const existing = await getAffiliatePayoutByCreditToken(idempotencyToken)
    if (existing) {

      return resolveExistingClaim(existing, user.id, accountSize, finalBillingStyle)
    }

    const selfDeal = await flagAffiliateSelfDealing(user.id)
    if (selfDeal.flagged) {
      return NextResponse.json(
        { error: 'This account is on hold pending a manual affiliate review.', held: true, reason: selfDeal.summary },
        { status: 403 },
      )
    }

    const lifetime = await getAffiliateLifetimePaidAndPending(user.id)
    if (lifetime + priceCents >= AFFILIATE_TAX_FORM_THRESHOLD_CENTS && !user.taxFormOnFile) {

      const shouldSend = await tryStampAffiliateTaxEmailCooldown(user.id)
      if (shouldSend) {
        await sendAffiliateTaxFormRequestEmail(
          user.email,
          user.name || 'there',
          (lifetime + priceCents) / 100,
        ).catch(err => console.error("[affiliate/redeem-account] tax-form email failed [redeem-account/route.ts:216]"))
      }
      return NextResponse.json(
        {
          error: 'A signed W-9 / W-8BEN is required before this redemption — redeeming would cross your $2,000 lifetime threshold. Check your email.',
          held: true,
          reason: 'tax_form_required',
        },
        { status: 402 },
      )
    }

    const { claimed, blocked, payout } = await claimCommissionCreditToken({
      affiliateUserId: user.id,
      amountCents: priceCents,
      creditIdempotencyToken: idempotencyToken,
      grantedAccountSize: accountSize,
      grantedBillingStyle: finalBillingStyle,
    })

    if (blocked) {

      return NextResponse.json(
        {
          error: 'You already have a redemption in progress — please wait for it to finish before redeeming another account.',
          inProgress: true,
        },
        { status: 409 },
      )
    }

    if (!claimed) {

      if (!payout) {

        return NextResponse.json(
          { error: 'Redemption is being processed — retry in a moment.', inProgress: true },
          { status: 202 },
        )
      }
      return resolveExistingClaim(payout, user.id, accountSize, finalBillingStyle)
    }

    const payoutId = payout!.id

    let settledCents: number
    try {

      const consumed = await consumeAffiliateCommissionForCredit(user.id, priceCents, payoutId)
      settledCents = consumed.settledCents
    } catch (consumeErr) {

      await failCommissionCreditClaim(payoutId).catch(e =>
        console.error('[affiliate/redeem-account] failCommissionCreditClaim after consume error failed:', e?.message),
      )
      throw consumeErr
    }

    if (settledCents !== priceCents) {

      await failCommissionCreditClaim(payoutId).catch(e =>
        console.error('[affiliate/redeem-account] failCommissionCreditClaim after insufficient balance failed:', e?.message),
      )
      return NextResponse.json(
        {
          error: 'Insufficient aged commission balance to redeem this account.',
          required: priceCents,
          settled: settledCents,
        },
        { status: 402 },
      )
    }

    return await grantAndFinish({
      user,
      payoutId,
      numericSize,
      finalBillingStyle,
      accountStyle,
      accountSize,
      priceCents,
      provider,
    })
  } catch (error: any) {

    console.error('[affiliate/redeem-account][FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Redemption failed — support has been notified.' }, { status: 500 })
  }
}

function resolveExistingClaim(
  existing: AffiliatePayout,
  userId: string,
  accountSize: string,
  finalBillingStyle: GrantBillingStyle,
): NextResponse {

  if (existing.affiliateUserId !== userId) {
    return NextResponse.json({ error: 'Idempotency token conflict' }, { status: 409 })
  }
  if (existing.grantedAccountId) {

    return NextResponse.json({
      ok: true,
      alreadyGranted: true,
      accountId: existing.grantedAccountId,
      payoutId: existing.id,
      accountSize: existing.grantedAccountSize || accountSize,
      billingStyle: (existing.grantedBillingStyle as GrantBillingStyle) || finalBillingStyle,
      amountCents: existing.amount,
    })
  }
  if (existing.status === 'failed') {

    return NextResponse.json(
      {
        error: 'A previous redemption with this request failed (insufficient balance). Start a new redemption to try again.',
        failed: true,
        payoutId: existing.id,
      },
      { status: 409 },
    )
  }

  return NextResponse.json(
    { error: 'Redemption is being processed — retry in a moment.', inProgress: true, payoutId: existing.id },
    { status: 202 },
  )
}

async function grantAndFinish(params: {
  user: Awaited<ReturnType<typeof getUserById>>
  payoutId: string
  numericSize: 25000 | 50000 | 100000 | 150000
  finalBillingStyle: GrantBillingStyle
  accountStyle: 'track' | 'street'
  accountSize: string
  priceCents: number
  provider: 'volumetrica' | 'wealthcharts'
}): Promise<NextResponse> {
  const { user, payoutId, numericSize, finalBillingStyle, accountStyle, accountSize, priceCents, provider } = params
  if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  let result
  try {

    if (provider === 'wealthcharts') {
      result = await provisionWealthchartsAccount(user, {
        accountType: 'evaluation',
        accountSize: numericSize,
        billingStyle: finalBillingStyle,
        accountStyle,
        skipHoldingCap: true,
        requiresAgreement: true,
      })
    } else {
      result = await provisionAccountForUser(user, {
        accountType: 'evaluation',
        accountSize: numericSize,
        billingStyle: finalBillingStyle,
        accountStyle,
      })
    }
  } catch (err: any) {
    if (err instanceof GrantAccountError || err instanceof WealthChartsGrantError) {

      const vendorAcctId = (err as any).volumetricaAccountId ?? (err as any).vendorAccountId ?? 'none'
      console.error(
        `[ALERT][affiliate-credit] redeem grant FAILED — commission already spent, NO account delivered. ` +
        `payoutId=${payoutId} provider=${provider} stage=${err.stage} vendorAccountId=${vendorAcctId} affiliate=${user.id} message=${err.message}`,
      )
      console.error('[affiliate/redeem-account] grant failed', {
        provider,
        stage: err.stage,
        vendorAccountId: vendorAcctId,
        payoutId,
        message: err.message,
      })
      return NextResponse.json(
        {
          error: 'Your commission was applied but the account could not be provisioned. Support has been notified — do not retry; we will finish provisioning or refund the commission.',
          payoutId,
          stage: err.stage,
        },
        { status: 500 },
      )
    }
    throw err
  }

  const accountId = result.account.id
  await finalizeCommissionCreditGrant(payoutId, accountId)

  await setAccountGrantAudit(
    accountId,
    'Affiliate Redemption',
    `Commission-credit redemption by ${user.email} — $${(priceCents / 100).toFixed(2)} spent (${provider}, ${accountSize} ${finalBillingStyle}, payout ${payoutId})`,
  ).catch(() => {})

  return NextResponse.json({
    ok: true,
    accountId,
    payoutId,
    accountSize,
    billingStyle: finalBillingStyle,
    provider,
    amountCents: priceCents,
    emailSent: result.emailSent,
    ...(result.emailError ? { emailError: result.emailError } : {}),
  })
}
