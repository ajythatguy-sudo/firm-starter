import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { createToken, verifyToken } from '@/lib/auth'
import {
  getUserById, updateUser, getUserByAffiliateCode, createInstasettleOrder,
  getInstasettleOrderById, getCouponByCode,
  createPasswordlessUser, createAuthToken, getUserByEmail,
  claimAccountPowerup, logPowerupEvent, createPayment, ensureSchema,
  setOrderDeclineInfo, reserveFreeCouponSlot, releaseFreeCouponSlot,
  reserveOncePerPersonCoupon, releaseCouponRedemption, logWebhook,
  createPasswordResetToken, checkRateLimit, recordRateLimit,
  getInstasettleOrderByIdemToken, clearInstasettleOrderIdemToken,
  recordCheckoutAcknowledgment,
  type User,
} from '@/lib/db'
import { REFUND_POLICY_VERSION } from '@/lib/refundPolicy'
import { getOneTimePrice, getProductType, getEffectiveDiscountRate, computeCartTotal, type CartItem } from '@/lib/crypto-payments'
import {
  freeCouponSlotMatches, freeAccountSizeStyleMsg,
  restrictedDiscountCouponConfig, RESTRICTED_DISCOUNT_ELECTRIC_MSG, RESTRICTED_DISCOUNT_DIESEL_MSG, RESTRICTED_DISCOUNT_ONCE_MSG,
  RESTRICTED_DISCOUNT_EXPIRED_MSG, promoBoostedAffiliateRate, restrictedFreeItemCount,
} from '@/lib/promo'

import { freeAccountCouponConfig } from '@/lib/wc-summit-codes'
import { provisionAccountForUser, GrantAccountError } from '@/lib/grant-account'
import { provisionWealthchartsAccount, WealthChartsGrantError } from '@/lib/wealthcharts/grant'
import { getPowerup, type PowerupDef } from '@/lib/powerups'
import { isSessionBoostSlug } from '@/lib/session-boosts'
import { chargeWithNonce } from '@/lib/authnet'
import { getProductDisplayName } from '@/lib/stripe'
import { sendGuestCheckoutWelcomeEmail, sendPasswordResetEmail } from '@/lib/email'
import { rateLimit, RateLimitPresets, chargeCooldownActive, recordChargeDecline, claimChargeDup, releaseChargeDup, CHARGE_DUP_WINDOW_MS } from '@/lib/rate-limit'
import { chargeBudgetGuard, recordChargeDeclineGlobal } from '@/lib/charge-budget'
import { verifyTurnstile, clientIpFrom } from '@/lib/turnstile'
import { buildBillTo } from '@/lib/billing-address'
import { sql } from '@vercel/postgres'
import * as volumetrica from '@/lib/volumetrica'
import {
  getTradeseaReleaseDecision,
  resolveCheckoutAccountProvider,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED,
} from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'

const VALID_SIZES = ['25k', '50k', '100k', '150k']
const VALID_BILLING_STYLES = ['standard', 'activation', 'instant']

function normalizeAccountStyle(raw: unknown): 'track' | 'street' {
  return raw === 'street' ? 'street' : 'track'
}

function generateId(prefix: string): string {
  const timestamp = Date.now().toString(36)
  const randomPart = Math.random().toString(36).slice(2, 11)
  return `${prefix}_${timestamp}_${randomPart}`
}

function generateAuthnetRefId(): string {

  return 'rl' + crypto.randomBytes(9).toString('hex')
}

const PRO_DATA_FEE_USD = Number(process.env.PRO_DATA_FEE_USD) || 1000

function validateAndPriceSelectedPowerups(
  raw: unknown,
): { powerups: PowerupDef[]; totalUsd: number } {
  if (raw == null) return { powerups: [], totalUsd: 0 }
  if (!Array.isArray(raw)) {
    throw new Error('selectedPowerups must be an array of powerup type slugs')
  }
  const profitBonusEnabled = process.env.POWERUPS_PROFIT_BONUS_ENABLED === 'true'

  const conductWaiversEnabled = process.env.POWERUPS_CONDUCT_WAIVERS_ENABLED === 'true'
  const seen = new Set<string>()
  const powerups: PowerupDef[] = []
  let totalUsd = 0
  for (const entry of raw) {
    const type = typeof entry === 'string' ? entry.trim() : ''
    if (!type) throw new Error('Invalid powerup selection')

    if (seen.has(type)) continue
    seen.add(type)

    const def = getPowerup(type)
    if (!def) throw new Error(`Unknown powerup type: ${type}`)

    if (type === 'balance_boost') {
      throw new Error('Balance Boost cannot be purchased at checkout')
    }

    if (isSessionBoostSlug(type)) {
      throw new Error('Session Profit Boost cannot be purchased at checkout')
    }

    if (type === 'profit_bonus' && !profitBonusEnabled) {
      throw new Error('Profit Bonus is not currently available')
    }

    if (def.ruleKey && !conductWaiversEnabled) {
      throw new Error(`Powerup ${type} is not currently available`)
    }

    if (typeof def.usd !== 'number' || !Number.isFinite(def.usd) || def.usd <= 0) {
      throw new Error(`Powerup ${type} is not available for purchase`)
    }
    powerups.push(def)
    totalUsd += def.usd
  }
  return { powerups, totalUsd: Math.round(totalUsd * 100) / 100 }
}

export async function POST(request: NextRequest) {

  let mintedGuestJwt: string | null = null

  try {
    const token = request.cookies.get('token')?.value
    const payload = token ? verifyToken(token) : null

    const body = await request.json().catch(() => ({}))

    const providerResolution = resolveCheckoutAccountProvider(body)
    if (providerResolution.kind === 'invalid') {
      return NextResponse.json(
        {
          error: 'Invalid or conflicting account provider.',
          code: 'account_provider_invalid',
        },
        { status: 400 },
      )
    }
    if (providerResolution.provider === 'tradesea') {
      const decision = getTradeseaReleaseDecision('new_eval_purchase')
      console.log(`[Checkout] TradeSea provider blocked reason=${decision.reason} ceiling=${decision.ceiling}`)
      return NextResponse.json(TRADESEA_CUSTOMER_PURCHASE_DISABLED, { status: 503 })
    }

    await ensureSchema()

    const turnstile = await verifyTurnstile(body.turnstileToken, clientIpFrom(request))

    void (async () => {
      try {
        const actor = payload?.userId ?? (body.guestEmail ? 'guest' : 'anon')
        await sql`INSERT INTO turnstile_debug (outcome, has_token, enforced, actor)
          VALUES (${turnstile.outcome}, ${!!body.turnstileToken}, ${process.env.TURNSTILE_ENFORCE !== 'false'}, ${actor})`
      } catch {   }
    })()
    if (turnstile.block) {
      console.warn('[Checkout] blocked by Turnstile:', turnstile.outcome, turnstile.errorCodes ?? '')
      return NextResponse.json(
        { error: 'We could not verify your request. Please refresh the page and try again.', turnstile: 'failed' },
        { status: 403 },
      )
    }

    let user: User | null = null
    let isGuestCheckout = false

    if (payload) {

      const rateLimitResult = await rateLimit(request, RateLimitPresets.API_GENERAL, payload.userId)
      if (rateLimitResult) return rateLimitResult
      user = await getUserById(payload.userId)
      if (!user) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 })
      }
      if (user.purchaseBlocked) {
        console.warn('[Checkout] purchase blocked for user', user.id)
        return NextResponse.json(
          { error: 'This account is not eligible for new purchases. Please contact support@example.com.', purchaseBlocked: true },
          { status: 403 },
        )
      }

      if (user.caseFrozenAt) {
        console.warn('[Checkout] case-frozen user blocked', user.id)
        return NextResponse.json(
          { error: 'This account is not eligible for new purchases. Please contact support@example.com.', purchaseBlocked: true },
          { status: 403 },
        )
      }

      const cooldown = await chargeCooldownActive(request, user.email)
      if (cooldown) return cooldown
    } else {

      const ipLimit = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
      if (ipLimit) return ipLimit

      const guestEmailRaw = typeof body.guestEmail === 'string' ? body.guestEmail.trim().toLowerCase() : ''
      const guestNameRaw = typeof body.guestName === 'string' ? body.guestName.trim() : ''
      if (!guestEmailRaw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmailRaw) || guestEmailRaw.length > 255) {
        return NextResponse.json({ error: 'Valid email required' }, { status: 400 })
      }
      if (!guestNameRaw || guestNameRaw.length < 2 || guestNameRaw.length > 100) {
        return NextResponse.json({ error: 'Full name required' }, { status: 400 })
      }
      const nameParts = guestNameRaw.split(/\s+/)
      const guestFirstName = nameParts[0]
      const guestLastName = nameParts.slice(1).join(' ') || guestFirstName

      const guestCooldown = await chargeCooldownActive(request, guestEmailRaw)
      if (guestCooldown) return guestCooldown

      const existingByEmail = await getUserByEmail(guestEmailRaw)
      if (existingByEmail) {

        if (existingByEmail.purchaseBlocked) {
          console.warn("[Checkout/guest] purchase blocked for email [checkout/route.ts:212]")
          return NextResponse.json(
            { error: 'This email is not eligible for new purchases. Please contact support@example.com.', purchaseBlocked: true },
            { status: 403 },
          )
        }

        if (existingByEmail.caseFrozenAt) {
          console.warn("[Checkout/guest] case-frozen email blocked [checkout/route.ts:220]")
          return NextResponse.json(
            { error: 'This email is not eligible for new purchases. Please contact support@example.com.', purchaseBlocked: true },
            { status: 403 },
          )
        }

        if (!existingByEmail.passwordHash) {
          try {

            const mailKey = `mail:reset:${existingByEmail.email.toLowerCase()}`
            if (await checkRateLimit(mailKey, 60 * 60 * 1000, 3)) {
              await recordRateLimit(mailKey, 60 * 60 * 1000)
              const resetToken = await createPasswordResetToken(existingByEmail.email)
              await sendPasswordResetEmail(existingByEmail.email, existingByEmail.name, resetToken)
            }
          } catch (err: any) {
            console.error('[Checkout/guest] passwordless set-password send failed:', err?.message)
          }
          return NextResponse.json(
            {
              error: 'This email already has an account but no password set yet. We just emailed you a link to set one — set your password, log in, then come back to finish your purchase.',
              requiresLogin: true,
              requiresPasswordSetup: true,
            },
            { status: 409 },
          )
        }
        return NextResponse.json(
          { error: 'Email already registered. Please log in to continue.', requiresLogin: true },
          { status: 409 },
        )
      }

      let volumetricaUserId: string | undefined
      let volumetricaPassword: string | undefined
      try {
        const volResult = await volumetrica.getOrCreateUser({
          email: guestEmailRaw,
          name: guestFirstName,
          surname: guestLastName,
        })
        if (volResult.success && volResult.data) {
          volumetricaUserId = volResult.data.userId
          volumetricaPassword = volResult.data.password
        }
      } catch (err) {
        console.warn('[Checkout/guest] Volumetrica getOrCreateUser failed:', err)
      }

      const referralCode =
        typeof body.referralCode === 'string' && /^[A-Z0-9_]{3,20}$/i.test(body.referralCode.trim())
          ? body.referralCode.trim().toUpperCase()
          : undefined

      try {
        user = await createPasswordlessUser({
          email: guestEmailRaw,
          name: guestFirstName,
          surname: guestLastName,
          referredBy: referralCode,
          volumetricaUserId,
          volumetricaPassword,
          traderAgreementAccepted: true,
          traderAgreementAcceptedAt: new Date().toISOString(),
          traderAgreementVersion: '1.2',
        })
      } catch (err: any) {
        if (err?.message === 'Email already registered') {
          return NextResponse.json(
            { error: 'Email already registered. Please log in to continue.', requiresLogin: true },
            { status: 409 },
          )
        }
        console.error('[Checkout/guest] createPasswordlessUser failed:', err?.message)
        return NextResponse.json({ error: 'Failed to create account' }, { status: 500 })
      }

      mintedGuestJwt = createToken({
        userId: user.id,
        email: user.email,
        isAdmin: false,
        emailVerified: false,
      })
      isGuestCheckout = true
      console.log('[Checkout/guest] created user', user.id)
    }

    const MAX_CART_SLOTS = 5
    const rawItems = Array.isArray(body.items) ? body.items : null

    if (rawItems && rawItems.length > 1 && (body.paymentMethod || 'crypto') !== 'card') {
      return NextResponse.json(
        { error: 'Multi-account checkout (items[]) is currently only supported on card payments.' },
        { status: 400 },
      )
    }
    let cartItems: CartItem[]
    if (rawItems && rawItems.length > 0) {

      cartItems = []
      for (let i = 0; i < rawItems.length; i++) {
        const raw = rawItems[i] ?? {}
        const size = typeof raw.accountSize === 'string' ? raw.accountSize : ''
        const style = typeof raw.billingStyle === 'string' ? raw.billingStyle : ''
        const qty = Number.isInteger(raw.qty) ? raw.qty : 1
        if (!VALID_SIZES.includes(size)) {
          return NextResponse.json({ error: `items[${i}].accountSize invalid` }, { status: 400 })
        }
        if (!VALID_BILLING_STYLES.includes(style)) {
          return NextResponse.json({ error: `items[${i}].billingStyle invalid` }, { status: 400 })
        }
        if (size === '25k' && style === 'activation') {
          return NextResponse.json({ error: `items[${i}]: $25K is not available with Activation billing.` }, { status: 400 })
        }
        if (qty < 1 || qty > MAX_CART_SLOTS) {
          return NextResponse.json({ error: `items[${i}].qty must be 1..${MAX_CART_SLOTS}` }, { status: 400 })
        }
        for (let k = 0; k < qty; k++) {
          cartItems.push({ accountSize: size, billingStyle: style as 'standard' | 'activation' | 'instant' })
        }
        if (cartItems.length > MAX_CART_SLOTS) {
          return NextResponse.json(
            { error: `Cart exceeds maximum ${MAX_CART_SLOTS} accounts per checkout.` },
            { status: 400 },
          )
        }
      }
      if (cartItems.length === 0) {
        return NextResponse.json({ error: 'Cart is empty.' }, { status: 400 })
      }
    } else {

      const legacySize = body.accountSize || '50k'
      const legacyStyle = body.billingStyle || 'standard'
      if (!VALID_SIZES.includes(legacySize)) {
        return NextResponse.json({ error: 'Invalid account size' }, { status: 400 })
      }
      if (!VALID_BILLING_STYLES.includes(legacyStyle)) {
        return NextResponse.json({ error: 'Invalid billing style' }, { status: 400 })
      }
      if (legacySize === '25k' && legacyStyle === 'activation') {
        return NextResponse.json({ error: 'The $25K account is not available with Activation billing — please choose Standard or Instant Funded.' }, { status: 400 })
      }
      cartItems = [{ accountSize: legacySize, billingStyle: legacyStyle as 'standard' | 'activation' | 'instant' }]
    }

    const accountSize = cartItems[0].accountSize
    const billingStyle = cartItems[0].billingStyle
    const isMultiCart = cartItems.length > 1

    const rawLeadItemStyle = rawItems?.[0]?.accountStyle ?? rawItems?.[0]?.style
    const accountStyle = normalizeAccountStyle(body.accountStyle ?? body.style ?? rawLeadItemStyle)

    for (const it of cartItems) {
      it.accountStyle = accountStyle
    }

    const wcCustomerEnabled = process.env.WEALTHCHARTS_CUSTOMER_PURCHASE_ENABLED === 'true'
    const requestedProvider = providerResolution.provider

    const earlyPromoCode = typeof body.promoCode === 'string' ? body.promoCode.trim().toUpperCase() : ''
    const wcFreeGiveaway = freeAccountCouponConfig(earlyPromoCode)?.requiredProvider === 'wealthcharts'

    if (requestedProvider === 'wealthcharts' && !wcCustomerEnabled && !wcFreeGiveaway) {
      return NextResponse.json(
        {
          error:
            'WealthCharts is coming soon and not available for purchase yet. Please choose DeepCharts.',
        },
        { status: 400 },
      )
    }

    let accountProvider: 'volumetrica' | 'wealthcharts' =
      (wcCustomerEnabled || wcFreeGiveaway) && requestedProvider === 'wealthcharts' ? 'wealthcharts' : 'volumetrica'

    if (accountProvider === 'wealthcharts' && cartItems.some((it) => it.billingStyle === 'activation')) {
      return NextResponse.json(
        { error: 'Activation billing is not available on WealthCharts. Choose Standard or Instant.' },
        { status: 400 },
      )
    }

    const promoCode = typeof body.promoCode === 'string' ? body.promoCode.trim().toUpperCase() : ''
    const platform = 0
    const provider = body.provider || 'instasettle'

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'

    let affiliateCode: string | undefined
    let customDiscountRate: number | null = null
    let couponId: string | undefined

    let freeAccountCoupon = false

    let restrictedOncePerPerson = false

    let bundleFreeCount = 0

    if (promoCode) {

      const affiliate = await getUserByAffiliateCode(promoCode)
      if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {

        affiliateCode = affiliate.affiliateCode || promoCode

        customDiscountRate = promoBoostedAffiliateRate(affiliate.affiliateDiscountRate ?? null)

        if (!user.referredBy) {

          await updateUser(user.id, { referredBy: affiliate.affiliateCode || promoCode })
        }
      } else {

        const coupon = await getCouponByCode(promoCode)
        if (coupon && coupon.active && (!coupon.maxUses || coupon.useCount < coupon.maxUses)) {
          customDiscountRate = coupon.discountRate
          couponId = coupon.id

          const freeCfg = freeAccountCouponConfig(promoCode)
          if (freeCfg) {
            if (coupon.discountRate < 1) {

              return NextResponse.json({ error: 'This giveaway code is not available right now.' }, { status: 400 })
            }

            const slotOk = cartItems.every(it => freeCouponSlotMatches(freeCfg, it))
            const providerOk = !freeCfg.requiredProvider || accountProvider === freeCfg.requiredProvider
            if (!slotOk || !providerOk) {
              return NextResponse.json(
                { error: freeAccountSizeStyleMsg(freeCfg) },
                { status: 400 },
              )
            }

            if (cartItems.length !== 1) {
              return NextResponse.json(
                { error: 'This code can only be used for a single Electric account.' },
                { status: 400 },
              )
            }
            if (Array.isArray(body.selectedPowerups) && body.selectedPowerups.length > 0) {
              return NextResponse.json(
                { error: 'Power-ups cannot be added to a free giveaway account.' },
                { status: 400 },
              )
            }

            {
              const sizeSlug = freeCfg.requiredSize === 25000 ? '25k'
                : freeCfg.requiredSize === 100000 ? '100k'
                : freeCfg.requiredSize === 150000 ? '150k' : '50k'
              cartItems = [{
                accountSize: sizeSlug,
                billingStyle: 'standard',
                accountStyle: freeCfg.electricOnly ? 'street' : 'track',
              }]
              if (freeCfg.requiredProvider) accountProvider = freeCfg.requiredProvider
            }
            freeAccountCoupon = true
          }

          const restrictedCfg = restrictedDiscountCouponConfig(promoCode)
          if (restrictedCfg) {

            if (restrictedCfg.endsAt && Date.now() > Date.parse(restrictedCfg.endsAt)) {
              return NextResponse.json({ error: RESTRICTED_DISCOUNT_EXPIRED_MSG }, { status: 400 })
            }

            if (Math.abs((coupon.discountRate ?? 0) - restrictedCfg.discountRate) > 1e-9) {
              console.error('[Checkout] restricted-coupon rate mismatch', { code: promoCode, db: coupon.discountRate, cfg: restrictedCfg.discountRate })
              return NextResponse.json({ error: 'This code is not available right now.' }, { status: 400 })
            }

            if (restrictedCfg.electricOnly || restrictedCfg.requiredSize != null || restrictedCfg.excludeDiesel) {
              const allMatch = cartItems.every(it => freeCouponSlotMatches(restrictedCfg, it))
              if (!allMatch) {
                const msg = restrictedCfg.excludeDiesel && !restrictedCfg.electricOnly
                  ? RESTRICTED_DISCOUNT_DIESEL_MSG
                  : RESTRICTED_DISCOUNT_ELECTRIC_MSG
                return NextResponse.json({ error: msg }, { status: 400 })
              }
            }

            if (restrictedCfg.oncePerPerson && cartItems.length !== 1) {
              return NextResponse.json(
                { error: 'This code can only be used for a single Electric account.' },
                { status: 400 },
              )
            }
            if (restrictedCfg.oncePerPerson) {
              restrictedOncePerPerson = true
            }

            if (restrictedCfg.buyNGetFree) {
              const lead = cartItems[0]
              const uniform = cartItems.every(it =>
                it.accountSize === lead.accountSize &&
                it.billingStyle === lead.billingStyle &&
                (it.accountStyle ?? 'track') === (lead.accountStyle ?? 'track'))
              if (!uniform) {
                return NextResponse.json(
                  { error: 'This code applies to a cart of identical accounts (same size and type).' },
                  { status: 400 },
                )
              }

              const { buy, free } = restrictedCfg.buyNGetFree
              const grp = buy + free
              if (grp > 0 && cartItems.length % grp >= buy) {
                const freeToAppend = Math.min(free, MAX_CART_SLOTS - cartItems.length)
                for (let k = 0; k < freeToAppend; k++) cartItems.push({ ...lead })
              }
              bundleFreeCount = restrictedFreeItemCount(restrictedCfg, cartItems.length)
            }
          }

          if (coupon.discountRate >= 1 && !freeCfg && !restrictedCfg) {
            return NextResponse.json({ error: 'This code is not available right now.' }, { status: 400 })
          }
        } else if (!coupon || !coupon.active) {
          return NextResponse.json({ error: 'Invalid promo code' }, { status: 400 })
        } else {

          const limitMsg = freeAccountCouponConfig(promoCode)
            ? 'This giveaway code has reached its limit.'
            : 'This coupon has reached its usage limit'
          return NextResponse.json({ error: limitMsg }, { status: 400 })
        }
      }
    } else if (user.referredBy) {

      const affiliate = await getUserByAffiliateCode(user.referredBy)
      if (affiliate && affiliate.isAffiliate) {
        affiliateCode = user.referredBy

        customDiscountRate = promoBoostedAffiliateRate(affiliate.affiliateDiscountRate ?? null)
      }
    }

    const hasDiscount = !!affiliateCode || !!couponId

    const { totalUsd: accountsUsd, perItemUsd } = computeCartTotal(
      cartItems,
      hasDiscount,
      customDiscountRate,

      bundleFreeCount,
    )

    let selectedPowerupDefs: PowerupDef[]
    let powerupsUsd: number
    try {
      const priced = validateAndPriceSelectedPowerups(body.selectedPowerups)
      selectedPowerupDefs = priced.powerups
      powerupsUsd = priced.totalUsd
    } catch (puErr: any) {
      return NextResponse.json(
        { error: puErr?.message || 'Invalid power-up selection' },
        { status: 400 },
      )
    }

    const isProfessional = body.professional === true
    const proDataUsd = isProfessional ? PRO_DATA_FEE_USD : 0

    const amountUsd = Math.round((accountsUsd + powerupsUsd + proDataUsd) * 100) / 100

    const productId = getProductType(accountSize, billingStyle as 'standard' | 'activation' | 'instant')

    const leadProductName = getProductDisplayName(accountSize, billingStyle as 'standard' | 'activation' | 'instant', accountStyle)
    const productName = (isMultiCart
      ? `${leadProductName} + ${cartItems.length - 1} more`
      : leadProductName) + (isProfessional ? ' + Pro Data' : '')

    const paymentMethod = body.paymentMethod || 'card'

    if (paymentMethod !== 'card') {
      return NextResponse.json(
        { error: 'Crypto payments are no longer supported. Please pay with card.' },
        { status: 400 },
      )
    }

    if (freeAccountCoupon && couponId) {
      if (amountUsd !== 0) {

        console.error('[Checkout/free] non-zero amount on free-coupon path — refusing', { amountUsd, promoCode })
        return NextResponse.json({ error: 'This giveaway code is not available right now.' }, { status: 400 })
      }

      const orderId = generateId('cr')

      if (!user.name || !user.surname) {
        console.error('[Checkout/free] profile incomplete — cannot provision (slot NOT reserved)', { userId: user.id })
        return NextResponse.json(
          { error: 'Please complete your name before claiming this account.' },
          { status: 400 },
        )
      }

      const requireVerifiedEmail = process.env.FREE_GIVEAWAY_REQUIRE_VERIFIED_EMAIL === 'true'
      if (requireVerifiedEmail && !user.emailVerified) {
        console.warn("[Checkout/free] blocked $0 mint — email not verified [checkout/route.ts:624]")
        return NextResponse.json(
          {
            error: 'Please verify your email before claiming a free account. Check your inbox for a verification link, then try again.',
            emailVerificationRequired: true,
          },
          { status: 403 },
        )
      }

      const reservation = await reserveFreeCouponSlot(couponId, user.id, user.email, orderId)
      if (reservation.status === 'limit_reached') {
        return NextResponse.json(
          { error: 'This giveaway code has reached its limit.' },
          { status: 400 },
        )
      }
      if (reservation.status === 'already_claimed') {

        return NextResponse.json(
          { error: 'You have already redeemed this giveaway code.' },
          { status: 400 },
        )
      }

      const giveawayCfg = freeAccountCouponConfig(promoCode)
      const numericSize = (
        giveawayCfg?.requiredSize ??
        (accountSize === '25k' ? 25000 :
         accountSize === '100k' ? 100000 :
         accountSize === '150k' ? 150000 : 50000)
      ) as 25000 | 50000 | 100000 | 150000

      const grantProvider: 'volumetrica' | 'wealthcharts' = giveawayCfg?.requiredProvider ?? 'volumetrica'

      try {

        const grant = grantProvider === 'wealthcharts'
          ? await provisionWealthchartsAccount(user, {
              accountType: 'evaluation',
              accountSize: numericSize,
              billingStyle: 'standard',
              accountStyle: 'street',
              requiresAgreement: true,

              giveawayStatus: 'confirmed',
            })
          : await provisionAccountForUser(user, {
              accountType: 'evaluation',
              accountSize: numericSize,
              billingStyle: 'standard',
              accountStyle: 'street',
            })
        console.log('[Checkout/free] free-account granted', { code: promoCode, provider: grantProvider, orderId, userId: user.id, accountId: grant.account?.id, size: numericSize })

        if ('vendorEnabled' in grant && (grant as { vendorEnabled?: boolean }).vendorEnabled !== true) {
          console.error("Application diagnostic [checkout/route.ts:680]"
          )
        }

        const response = NextResponse.json({
          orderId,
          amountUsd: 0,
          status: 'completed',
          paymentMethod: 'free',
          isGuestCheckout,
          freeAccount: true,
        })
        if (mintedGuestJwt) {
          response.cookies.set('token', mintedGuestJwt, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            maxAge: 60 * 60 * 24 * 7,
            path: '/',
          })
        }
        return response
      } catch (grantErr: any) {

        const isGrantErr = grantErr instanceof GrantAccountError || grantErr instanceof WealthChartsGrantError
        const stage = isGrantErr ? grantErr.stage : undefined

        const orphanVendorAccountId = grantErr instanceof WealthChartsGrantError
          ? grantErr.vendorAccountId
          : grantErr instanceof GrantAccountError
            ? grantErr.volumetricaAccountId
            : undefined
        const detail = isGrantErr ? grantErr.message : (grantErr?.message ?? 'unknown')

        if (stage === 'precondition' || stage === 'wc_user' || stage === 'vol_user') {
          await releaseFreeCouponSlot(couponId, user.id)
          console.error('[Checkout/free] provisioning failed pre-vendor-account — slot RELEASED for retry', { orderId, userId: user.id, provider: grantProvider, stage, detail })
          return NextResponse.json(
            { error: 'Account creation hit a temporary error and your code was not used — please try again in a moment.' },
            { status: 502 },
          )
        }

        console.error('[Checkout/free] CRITICAL: slot reserved but provisioning failed — manual grant required', { orderId, userId: user.id, provider: grantProvider, stage, orphanVendorAccountId, detail })
        return NextResponse.json(
          { error: 'Your giveaway slot is reserved but account creation hit an error. Please contact support@example.com.', orderId },
          { status: 500 },
        )
      }
    }

    if (paymentMethod === 'card') {
      const dataDescriptor = body.dataDescriptor
      const dataValue = body.dataValue
      if (!dataDescriptor || !dataValue) {
        return NextResponse.json({ error: 'Card payment token required' }, { status: 400 })
      }

      const idempotencyToken: string | null =
        typeof body.idempotencyToken === 'string' && body.idempotencyToken.trim()
          ? body.idempotencyToken.trim().slice(0, 80)
          : null
      const idemReplayResponse = (existingOrderId: string) => NextResponse.json({
        orderId: existingOrderId,
        status: 'completed',
        paymentMethod: 'card',
        alreadyCompleted: true,
      })
      const idemInProgressResponse = () => NextResponse.json(
        {
          error:
            "This purchase is already processing. To avoid charging you twice, we stopped this attempt — please check your email and your dashboard before trying again. If you don't see your account(s) within a few minutes, contact support@example.com.",
          code: 'duplicate_charge_blocked',
        },
        { status: 409 },
      )
      if (idempotencyToken) {
        const existing = await getInstasettleOrderByIdemToken(idempotencyToken)
        if (existing) {
          const sameBuyer =
            existing.userId === user.id
            || (existing.email || '').toLowerCase() === user.email.toLowerCase()
          if (!sameBuyer) {

            return NextResponse.json({ error: 'Checkout session conflict — please refresh and try again.' }, { status: 409 })
          }
          if (existing.status === 'completed') {
            console.warn('[Checkout] idempotent replay — same token re-submitted after a COMPLETED charge; returning prior order, no new charge', { orderId: existing.id })
            return idemReplayResponse(existing.id)
          }
          if (existing.declinedAt) {

            await clearInstasettleOrderIdemToken(existing.id)
          } else if (Date.parse(existing.createdAt) > Date.now() - CHARGE_DUP_WINDOW_MS) {

            console.warn('[Checkout] idempotent guard — same token re-submitted while prior attempt is pending; refused, no charge', { orderId: existing.id })
            return idemInProgressResponse()
          } else {

            await clearInstasettleOrderIdemToken(existing.id)
          }
        }
      }

      const orderId = generateId('cr')
      const authnetRefId = generateAuthnetRefId()
      const nonce = crypto.randomBytes(32).toString('hex')

      const metaFbp = typeof body.fbp === 'string' && body.fbp.trim() ? body.fbp.trim() : null
      const metaFbc = typeof body.fbc === 'string' && body.fbc.trim() ? body.fbc.trim() : null
      const metaClientIp = clientIpFrom(request)
      const metaClientUa = request.headers.get('user-agent') || null

      try {
        await createInstasettleOrder({
          id: orderId,
          userId: user.id,
          email: user.email,
          nonce,
          amountUsd,
          productId,
          accountSize,
          billingStyle,
          accountStyle,
          provider: accountProvider,
          affiliateCode,
          platform,
          addressIn: 'card_payment',
          paymentMethod: 'card',
          authnetRefId,
          couponId,
          isGuestCheckout,
          guestEmail: isGuestCheckout ? user.email : undefined,
          guestName: isGuestCheckout ? `${user.name} ${user.surname}`.trim() : undefined,

          cartItems: isMultiCart
            ? cartItems.map((it, i) => ({ ...it, paidUsd: perItemUsd[i] }))
            : null,

          metaFbp,
          metaFbc,
          metaClientIp,
          metaClientUa,

          idempotencyToken,
        })
      } catch (insertErr: any) {

        if (insertErr?.code === '23505' && idempotencyToken) {
          const winner = await getInstasettleOrderByIdemToken(idempotencyToken)
          if (winner?.status === 'completed') return idemReplayResponse(winner.id)
          console.warn('[Checkout] idempotent guard — lost same-token INSERT race; refused, no charge', { winnerOrderId: winner?.id ?? null })
          return idemInProgressResponse()
        }
        throw insertErr
      }

      const ackNoRefund = body.acknowledgedNoRefund === true
      const ackRisk = body.acknowledgedRisk === true
      const ackSimulated = body.acknowledgedSimulated === true
      if (ackNoRefund) {
        try {
          await recordCheckoutAcknowledgment({
            orderId,
            acknowledgments: { risk: ackRisk, simulated: ackSimulated, noRefund: ackNoRefund },

            refundPolicyVersion: REFUND_POLICY_VERSION,
            ip: metaClientIp,
            userAgent: metaClientUa,
          })
        } catch (ackErr: any) {
          console.error('[Checkout] failed to record checkout acknowledgment — order proceeds', {
            orderId,
            error: ackErr?.message || String(ackErr),
          })
        }
      } else {
        console.warn('[Checkout] no no-refund acknowledgment in body — leaving disclosure record NULL', {
          orderId,
        })
      }

      const budgetGuard = await chargeBudgetGuard({
        isGuest: isGuestCheckout,
        turnstilePassed: turnstile.outcome === 'pass',
      })
      if (budgetGuard) return budgetGuard

      const chargeSignature = [
        productId,
        accountSize,
        accountStyle,
        accountProvider,
        Math.round(amountUsd * 100),
        couponId || '',
        isMultiCart ? `m${cartItems.length}` : 's1',
      ].join('|')
      const dupBlocked = await claimChargeDup(user.email, chargeSignature)
      if (dupBlocked) return dupBlocked

      let restrictedRedemptionId: string | null = null
      if (restrictedOncePerPerson && couponId) {
        const res = await reserveOncePerPersonCoupon(couponId, user.id, user.email, orderId)
        if (res.status === 'already_claimed') {

          await releaseChargeDup(user.email, chargeSignature)
          return NextResponse.json({ error: RESTRICTED_DISCOUNT_ONCE_MSG }, { status: 400 })
        }
        restrictedRedemptionId = res.redemptionId
      }

      const billTo = buildBillTo({
        billingStreet: body.billingStreet,
        billingCity: body.billingCity,
        billingState: body.billingState,
        billingZip: body.billingZip,
        billingCountry: body.billingCountry,
      })

      const { transId, cardLast4, cardBrand, cvvResult } = await chargeWithNonce({
        orderId: authnetRefId,
        amount: amountUsd,
        description: productName,
        customerEmail: user.email,
        dataDescriptor,
        dataValue,

        customerIP: clientIpFrom(request),

        ...(billTo ? { billTo } : {}),
        context: {
          source: 'checkout',
          userId: user.id,

          cardholderName: typeof body.cardholderName === 'string'
            ? body.cardholderName.trim().slice(0, 100) || undefined
            : undefined,
        },
      }).catch(async (chargeErr) => {

        await recordChargeDecline(request, user.email)
        await recordChargeDeclineGlobal()

        try {
          await setOrderDeclineInfo(orderId, chargeErr?.declineInfo ?? { reason: chargeErr?.message })
        } catch (logErr: any) {
          console.error('[Checkout] setOrderDeclineInfo failed (non-fatal):', logErr?.message)
        }

        const rc = chargeErr?.declineInfo?.responseCode

        if (rc === '2' || rc === '3') {
          await releaseChargeDup(user.email, chargeSignature)
        } else {
          console.warn('[Checkout] duplicate-charge claim NOT released (held/ambiguous outcome) — kept to prevent a duplicate charge', { orderId, responseCode: rc ?? null })
        }
        if (restrictedRedemptionId && (rc === '2' || rc === '3')) {
          await releaseCouponRedemption(restrictedRedemptionId)
        } else if (restrictedRedemptionId) {
          console.warn('[Checkout] restricted-coupon redemption NOT released (held/ambiguous outcome) — kept to prevent reuse', { orderId, responseCode: rc ?? null })
        }
        throw chargeErr
      })

      const { setAuthnetTransId } = await import('@/lib/db')
      await setAuthnetTransId(orderId, transId)

      const { screenChargeForFraud } = await import('@/lib/card-fraud-screen')
      await screenChargeForFraud({
        userId: user.id,
        email: user.email,
        cardLast4,
        cardBrand,
        cvvResult,
        source: 'checkout',
      }).catch(() => {})

      const { completePlanPurchase, completeMultiAccountPurchase } = await import('@/lib/order-completion')
      const order = await getInstasettleOrderById(orderId)
      if (!order) {
        console.error('[Checkout] Order vanished after charge — manual recovery required', { orderId, transId, amountUsd })
        return NextResponse.json(
          { error: 'Payment processed but order completion failed. Contact support with this transaction ID.', orderId, transId },
          { status: 500 },
        )
      }

      let grantAccountId: string | null = null
      if (isMultiCart) {
        const res = await completeMultiAccountPurchase(order)
        grantAccountId = res.accountIds[0] ?? null
      } else {
        const res = await completePlanPurchase(order)
        grantAccountId = res.accountId
      }

      await releaseChargeDup(user.email, chargeSignature)

      if (isProfessional) {
        try {
          await updateUser(user.id, {
            isProfessional: true,
            professionalTraderDisclosedAt: new Date().toISOString(),
          })
        } catch (proErr: any) {
          console.error('[Checkout] failed to flag professional trader (non-fatal):', proErr?.message)
        }
        await logWebhook({
          source: 'professional-signup',
          entityId: user.id,
          entityType: 'user',
          payload: { email: user.email, orderId, transId, proDataUsd, accountId: grantAccountId, product: productName },
          processed: true,
        }).catch(() => {})
        console.log("[Checkout] PROFESSIONAL TRADER purchase [checkout/route.ts:996]")
      }

      if (selectedPowerupDefs.length > 0) {
        if (!grantAccountId) {
          console.error('[Checkout] CRITICAL: power-ups paid for but no account id to attach — manual grant required', { orderId, transId, powerups: selectedPowerupDefs.map(p => p.type) })
        } else {
          const requestIp = clientIpFrom(request)

          for (const def of selectedPowerupDefs) {
            try {
              const purchasedAt = new Date().toISOString()
              const claimed = await claimAccountPowerup(grantAccountId, def.type, {
                purchasedAt,
                orderRef: authnetRefId,
                source: 'checkout',
              })
              if (!claimed) {

                console.log('[Checkout] power-up already present, skipping re-grant', { orderId, accountId: grantAccountId, type: def.type })
                continue
              }

              await createPayment({
                oderId: authnetRefId,
                userId: user.id,
                accountId: grantAccountId,
                amount: Math.round((def.usd as number) * 100),
                currency: 'usd',
                status: 'succeeded',
                paymentType: 'powerup_' + def.type,
              }).catch(err => console.error('[Checkout] createPayment (powerup, non-fatal):', err?.message))

              await logPowerupEvent({
                accountId: grantAccountId,
                userId: user.id,
                powerupType: def.type,
                source: 'purchase',
                occurredAt: purchasedAt,
                orderRef: authnetRefId,
                ipAddress: requestIp,
              }).catch(err => console.error('[Checkout] logPowerupEvent (powerup, non-fatal):', err?.message))
              console.log('[Checkout] power-up granted', { orderId, accountId: grantAccountId, type: def.type, usd: def.usd })
            } catch (grantErr: any) {
              console.error('[Checkout] CRITICAL: power-up grant failed after charge — manual grant required', { orderId, transId, accountId: grantAccountId, type: def.type, error: grantErr?.message })
            }
          }
        }
      }

      if (isGuestCheckout) {
        ;(async () => {
          try {
            const setPwdToken = await createAuthToken({
              userId: user!.id,
              source: 'welcome_email',
              expiresInSeconds: 7 * 24 * 60 * 60,
              requestedBy: 'guest_checkout',
            })
            await sendGuestCheckoutWelcomeEmail({
              to: user!.email,
              name: user!.name,
              setPasswordToken: setPwdToken,
              productName,
              amountUsd,
              orderId,
            })
          } catch (err: any) {
            console.error("[Checkout/guest] welcome email failed [checkout/route.ts:1064]")
          }
        })()
      }

      console.log('[Checkout] Card -', productId, '- $' + amountUsd, '- AuthNet:', transId, affiliateCode ? `(affiliate: ${affiliateCode})` : '', couponId ? `(coupon: ${promoCode})` : '', isGuestCheckout ? '(guest)' : '', '- Order:', orderId)

      const response = NextResponse.json({
        orderId,
        transId,
        amountUsd,
        status: 'completed',
        paymentMethod: 'card',
        hasAffiliateDiscount: hasDiscount,
        discountRate: hasDiscount ? (customDiscountRate ?? getEffectiveDiscountRate(billingStyle, null)) : undefined,
        isGuestCheckout,
      })
      if (mintedGuestJwt) {
        response.cookies.set('token', mintedGuestJwt, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          maxAge: 60 * 60 * 24 * 7,
          path: '/',
        })
      }
      return response
    }

    return NextResponse.json({ error: 'No payment branch matched' }, { status: 500 })
  } catch (error: any) {
    console.error('Checkout error:', error)
    return NextResponse.json({ error: 'Checkout failed' }, { status: 500 })
  }
}
