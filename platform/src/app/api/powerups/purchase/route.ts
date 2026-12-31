import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getAccountById,
  getAccountsByUserId,
  claimAccountPowerup,
  releaseAccountPowerup,
  createPayment,
  logPowerupEvent,
  addPowerupInventoryItem,
} from '@/lib/db'
import { rateLimit, chargeCooldownActive, recordChargeDecline, claimChargeDup, releaseChargeDup } from '@/lib/rate-limit'
import { chargeBudgetGuard, recordChargeDeclineGlobal } from '@/lib/charge-budget'
import { clientIpFrom } from '@/lib/turnstile'
import { chargeWithNonce, refundTransaction } from '@/lib/authnet'
import { getAccount, updateAccountBalanceOnce } from '@/lib/volumetrica'
import { POWERUP_CATALOG, getPowerup, computeBalanceBoostPriceUsd, isPowerupHeld } from '@/lib/powerups'
import { isSessionBoostSlug, SESSION_BOOST_PRICE_USD } from '@/lib/session-boosts'
import { checkPowerupOpenPositions } from '@/lib/powerup-open-positions'
import {
  getTradeseaReleaseDecision,
  TRADESEA_CUSTOMER_PURCHASE_DISABLED,
} from '@/lib/tradesea-release-policy'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

function getRequestIp(request: NextRequest): string | null {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    null
  )
}

function generateAuthnetRefId(): string {

  return 'rl' + crypto.randomBytes(9).toString('hex')
}

export async function POST(request: NextRequest) {
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }
    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rl = await rateLimit(
      request,
      { maxRequests: 5, windowMs: 60_000, message: 'Too many powerup purchase attempts. Please wait a minute.' },
      payload.userId,
    )
    if (rl) return rl

    const requestIp = getRequestIp(request)

    const body = await request.json().catch(() => ({} as any))
    const accountId = String(body?.accountId || '')
    const powerupType = String(body?.powerupType || '')
    const dataDescriptor = String(body?.dataDescriptor || '')
    const dataValue = String(body?.dataValue || '')

    const rawAmountUsd = body?.amountUsd

    const powerup = getPowerup(powerupType)
    if (!powerup) {
      return NextResponse.json({ error: 'Unknown powerup type' }, { status: 400 })
    }

    const sessionVariant = powerup.sessionVariant ?? null
    const isSessionBoost = isSessionBoostSlug(powerupType) && sessionVariant !== null
    const isConductWaiver = powerup.ruleKey !== null && !isSessionBoost
    const isInventoryBuy = isSessionBoost || isConductWaiver
    if (!accountId && !isInventoryBuy && powerupType !== 'balance_boost') {
      return NextResponse.json({ error: 'Missing accountId' }, { status: 400 })
    }

    if (!dataDescriptor || !dataValue) {
      return NextResponse.json({ error: 'Missing payment token (Accept.js dataDescriptor/dataValue)' }, { status: 400 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.caseFrozenAt) {
      console.warn('[Powerups] case-frozen user blocked from purchase', user.id)
      return NextResponse.json(
        { error: 'Your account is under review. Please contact support.' },
        { status: 403 },
      )
    }

    const account = accountId ? await getAccountById(accountId) : null
    if (accountId) {
      if (!account || account.userId !== user.id) {
        return NextResponse.json({ error: 'Account not found' }, { status: 404 })
      }

      const providerResolution = resolveStoredAccountProvider(account)
      if (providerResolution.kind === 'invalid') {
        return NextResponse.json({
          error: 'Account provider attribution is invalid.',
          code: 'account_provider_attribution_invalid',
        }, { status: 409 })
      }
      if (providerResolution.provider === 'tradesea') {
        const decision = getTradeseaReleaseDecision('powerup_purchase')
        if (!decision.allowed) {
          console.log(`[Powerups] TradeSea purchase blocked reason=${decision.reason} ceiling=${decision.ceiling}`)
          return NextResponse.json(TRADESEA_CUSTOMER_PURCHASE_DISABLED, { status: 503 })
        }
      }
    }

    const cooldown = await chargeCooldownActive(request, user.email)
    if (cooldown) return cooldown

    const budgetGuard = await chargeBudgetGuard()
    if (budgetGuard) return budgetGuard

    if (isSessionBoost && sessionVariant) {

      if (process.env.POWERUPS_PROFIT_BONUS_ENABLED !== 'true') {
        return NextResponse.json({ error: 'Not yet available' }, { status: 503 })
      }

      const catalogUsd = typeof powerup.usd === 'number' ? powerup.usd : NaN
      const canonicalUsd = SESSION_BOOST_PRICE_USD[sessionVariant]
      if (!Number.isFinite(catalogUsd) || catalogUsd <= 0 || catalogUsd !== canonicalUsd) {
        console.error('[Powerups] session-boost price misconfig', powerupType, 'catalog', catalogUsd, 'canonical', canonicalUsd)
        return NextResponse.json({ error: 'This powerup is temporarily unavailable.' }, { status: 503 })
      }
      const priceUsd = canonicalUsd

      const refId = generateAuthnetRefId()
      const purchasedAt = new Date().toISOString()

      const dupSig = ['powerup_session', powerupType, sessionVariant, Math.round(priceUsd * 100)].join('|')
      const dupBlocked = await claimChargeDup(user.email, dupSig)
      if (dupBlocked) return dupBlocked

      let charge: { transId: string; responseCode: string; authCode: string; cardLast4?: string; cardBrand?: string; cvvResult?: string }
      try {
        charge = await chargeWithNonce({
          orderId: refId,
          amount: priceUsd,
          description: `Powerup: ${powerup.label}`,
          customerEmail: user.email,
          dataDescriptor,
          dataValue,
          customerIP: clientIpFrom(request),
          context: { source: 'powerup_session', userId: user.id },
        })

        {
          const { screenChargeForFraud } = await import('@/lib/card-fraud-screen')
          await screenChargeForFraud({ userId: user.id, email: user.email, cardLast4: charge.cardLast4, cardBrand: charge.cardBrand, cvvResult: charge.cvvResult, source: 'powerup_session' }).catch(() => {})
        }
      } catch (chargeErr: any) {
        await recordChargeDecline(request, user.email)
        await recordChargeDeclineGlobal()

        const rc = chargeErr?.declineInfo?.responseCode
        if (rc === '2' || rc === '3') await releaseChargeDup(user.email, dupSig)
        console.error('[Powerups] session-boost charge failed for user', user.id, 'type', powerupType, 'refId', refId, ':', chargeErr?.message || chargeErr)
        return NextResponse.json({
          error: chargeErr?.message || 'Card was declined. Please try a different card.',
        }, { status: 402 })
      }

      let delivered = false
      try {
        delivered = await addPowerupInventoryItem(user.id, {
          id: refId,
          type: powerupType,
          purchasedAt,
          orderRef: refId,
        })
      } catch (invErr: any) {
        console.error('[Powerups] CRITICAL: session-boost charged but inventory write FAILED — manual delivery needed. user', user.id, 'type', powerupType, 'refId', refId, 'transId', charge.transId, ':', invErr?.message)
      }

      await createPayment({
        oderId: refId,
        userId: user.id,
        amount: Math.round(priceUsd * 100),
        currency: 'usd',
        status: 'succeeded',
        paymentType: 'powerup_' + powerupType,
      }).catch(err => console.error('[Powerups] createPayment (session-boost, non-fatal):', err?.message))

      await logPowerupEvent({
        accountId: accountId || 'inventory',
        userId: user.id,
        powerupType,
        source: 'purchase',
        occurredAt: purchasedAt,
        amountUsd: priceUsd,
        orderRef: refId,
        ipAddress: requestIp,
      }).catch(err => console.error('[Powerups] logPowerupEvent (session-boost, non-fatal):', err?.message))

      return NextResponse.json({
        status: delivered ? 'purchased' : 'processing',
        powerupType,
        sessionVariant,
        toInventory: true,
        priceUsd,
        refId,
        transId: charge.transId,
        message: delivered
          ? 'Added to your inventory. Activate it on an account to schedule your next session boost.'
          : "Your payment went through and we're finalizing delivery to your inventory. It will appear shortly — no action needed.",
      })
    }

    if (isConductWaiver) {

      if (process.env.POWERUPS_CONDUCT_WAIVERS_ENABLED !== 'true') {
        return NextResponse.json({ error: 'Not yet available' }, { status: 503 })
      }

      if (typeof powerup.usd !== 'number' || !Number.isFinite(powerup.usd) || powerup.usd <= 0) {
        console.error('[Powerups] misconfigured fixed price for', powerupType, '— usd:', powerup.usd)
        return NextResponse.json({ error: 'This powerup is temporarily unavailable.' }, { status: 503 })
      }
      const priceUsd = powerup.usd

      const refId = generateAuthnetRefId()
      const purchasedAt = new Date().toISOString()

      const dupSig = ['powerup_conduct', powerupType, Math.round(priceUsd * 100)].join('|')
      const dupBlocked = await claimChargeDup(user.email, dupSig)
      if (dupBlocked) return dupBlocked

      let charge: { transId: string; responseCode: string; authCode: string; cardLast4?: string; cardBrand?: string; cvvResult?: string }
      try {
        charge = await chargeWithNonce({
          orderId: refId,
          amount: priceUsd,
          description: `Powerup: ${powerup.label}`,
          customerEmail: user.email,
          dataDescriptor,
          dataValue,
          customerIP: clientIpFrom(request),
          context: { source: 'powerup_conduct', userId: user.id },
        })

        {
          const { screenChargeForFraud } = await import('@/lib/card-fraud-screen')
          await screenChargeForFraud({ userId: user.id, email: user.email, cardLast4: charge.cardLast4, cardBrand: charge.cardBrand, cvvResult: charge.cvvResult, source: 'powerup_conduct' }).catch(() => {})
        }
      } catch (chargeErr: any) {
        await recordChargeDecline(request, user.email)
        await recordChargeDeclineGlobal()

        const rc = chargeErr?.declineInfo?.responseCode
        if (rc === '2' || rc === '3') await releaseChargeDup(user.email, dupSig)
        console.error('[Powerups] conduct-waiver charge failed for user', user.id, 'type', powerupType, 'refId', refId, ':', chargeErr?.message || chargeErr)
        return NextResponse.json({
          error: chargeErr?.message || 'Card was declined. Please try a different card.',
        }, { status: 402 })
      }

      let delivered = false
      try {
        delivered = await addPowerupInventoryItem(user.id, {
          id: refId,
          type: powerupType,
          purchasedAt,
          orderRef: refId,
        })
      } catch (invErr: any) {
        console.error('[Powerups] CRITICAL: conduct-waiver charged but inventory write FAILED — manual delivery needed. user', user.id, 'type', powerupType, 'refId', refId, 'transId', charge.transId, ':', invErr?.message)
      }

      await createPayment({
        oderId: refId,
        userId: user.id,
        amount: Math.round(priceUsd * 100),
        currency: 'usd',
        status: 'succeeded',
        paymentType: 'powerup_' + powerupType,
      }).catch(err => console.error('[Powerups] createPayment (conduct-waiver, non-fatal):', err?.message))

      await logPowerupEvent({
        accountId: accountId || 'inventory',
        userId: user.id,
        powerupType,
        source: 'purchase',
        occurredAt: purchasedAt,
        amountUsd: priceUsd,
        orderRef: refId,
        ipAddress: requestIp,
      }).catch(err => console.error('[Powerups] logPowerupEvent (conduct-waiver, non-fatal):', err?.message))

      return NextResponse.json({
        status: delivered ? 'purchased' : 'processing',
        powerupType,
        toInventory: true,
        priceUsd,
        refId,
        transId: charge.transId,
        message: delivered
          ? 'Added to your inventory. Activate it on an account to apply it to your next payout.'
          : "Your payment went through and we're finalizing delivery to your inventory. It will appear shortly, no action needed.",
      })
    }

    if (accountId && account) {

      if ((account.accountType !== 'funded' && account.accountType !== 'evaluation') || account.status !== 'active') {
        return NextResponse.json({ error: 'Powerups are only available on active evaluation or funded accounts' }, { status: 400 })
      }

      const openGate = await checkPowerupOpenPositions(account)
      if (openGate.blocked) {
        console.log(`[Powerups] purchase BLOCKED open-positions gate account=${accountId} type=${powerupType} reason=${openGate.reason} count=${openGate.count ?? 'n/a'}`)
        return NextResponse.json(
          { error: openGate.message, reason: openGate.reason, openPositions: openGate.count },
          { status: openGate.reason === 'open' ? 409 : 400 },
        )
      }
    }

    if (powerupType !== 'balance_boost' && isPowerupHeld(powerupType, account?.powerups?.[powerupType])) {
      return NextResponse.json({
        error: 'This powerup is already active on this account',
        status: 'already_owned',
        powerupType,
      }, { status: 409 })
    }

    if (powerupType === 'balance_boost') {

      if (process.env.POWERUPS_BALANCE_BOOST_ENABLED !== 'true') {
        return NextResponse.json({ error: 'Not yet available' }, { status: 503 })
      }

      const amountUsd = Number(rawAmountUsd)
      if (
        !Number.isFinite(amountUsd) ||
        !Number.isInteger(amountUsd) ||
        amountUsd < 100 ||
        amountUsd % 100 !== 0
      ) {
        return NextResponse.json({
          error: 'Enter a whole-dollar amount in $100 increments (minimum $100).',
        }, { status: 400 })
      }

      let gateVolIds: Array<{ id: string; volId: string }> = []
      if (account) {

        const providerResolution = resolveStoredAccountProvider(account)
        if (providerResolution.kind === 'invalid') {
          return NextResponse.json({
            error: 'Account provider attribution is invalid.',
            code: 'account_provider_attribution_invalid',
          }, { status: 409 })
        }
        const provider = providerResolution.provider
        const volId = account.volumetricaAccountId
        if (provider !== 'volumetrica' || !volId) {
          return NextResponse.json({
            error: 'Balance Boost is only available on Volumetrica-hosted accounts.',
          }, { status: 400 })
        }
        gateVolIds = [{ id: account.id, volId }]
      } else {
        const mine = await getAccountsByUserId(user.id).catch(() => [])
        gateVolIds = (mine || [])
          .filter((a: any) => {
            const providerResolution = resolveStoredAccountProvider(a)
            return a.status === 'active'
              && (a.accountType === 'funded' || a.accountType === 'evaluation')
              && providerResolution.kind === 'resolved'
              && providerResolution.provider === 'volumetrica'
              && a.volumetricaAccountId
              && a.volumetricaAccountId !== 'pending'
          })
          .slice(0, 12)
          .map((a: any) => ({ id: a.id, volId: a.volumetricaAccountId }))
        if (gateVolIds.length === 0) {
          return NextResponse.json({
            error: 'Balance Boost needs an active Volumetrica-hosted account.',
          }, { status: 400 })
        }
      }
      const gateReads = await Promise.all(gateVolIds.map(async (g) => {
        const r = await getAccount(g.volId).catch(() => null)
        const live = r?.success ? r.data?.balance : undefined
        const initial = r?.success ? r.data?.initialBalance : undefined
        const gap = typeof live === 'number' && typeof initial === 'number' ? initial - live : null
        return { ...g, gap }
      }))
      const readable = gateReads.filter(g => g.gap !== null)
      if (readable.length === 0) {
        console.error('[Powerups] balance_boost drawdown-gate read failed — refusing before charge. accounts', gateVolIds.map(g => g.volId).join(','))
        return NextResponse.json({
          error: "We couldn't read your live account balance just now. Please try again in a moment.",
        }, { status: 400 })
      }
      const best = readable.reduce((a, b) => ((b.gap as number) > (a.gap as number) ? b : a))
      const drawdownGap = best.gap as number
      if (drawdownGap <= 0) {
        return NextResponse.json({
          error: account
            ? 'Balance Boost is only available while your account is in drawdown.'
            : 'Balance Boost is only available while at least one of your accounts is in drawdown.',
        }, { status: 400 })
      }
      const allowedMaxUsd = Math.floor(drawdownGap / 100) * 100
      if (amountUsd > allowedMaxUsd) {

        return NextResponse.json({
          error: `You can add up to $${allowedMaxUsd.toLocaleString()} (the deepest drawdown across your accounts).`,
          allowedMaxUsd,
        }, { status: 400 })
      }

      const bookkeepingAccountId = account?.id ?? best.id

      const priceUsd = computeBalanceBoostPriceUsd(amountUsd)
      if (priceUsd === null || priceUsd <= 0) {
        console.error('[Powerups] balance_boost misconfigured pricePer100Usd — refusing before charge. amountUsd', amountUsd, 'priceUsd', priceUsd)
        return NextResponse.json({ error: 'Balance Boost is temporarily unavailable.' }, { status: 503 })
      }

      const refId = generateAuthnetRefId()

      const dupSig = ['powerup_balance', accountId || 'inventory', Math.round(priceUsd * 100), amountUsd].join('|')
      const dupBlocked = await claimChargeDup(user.email, dupSig)
      if (dupBlocked) return dupBlocked

      const INFLIGHT_KEY = 'balance_boost_inflight'
      let lockHeld = false
      if (accountId) {
        const lockClaimed = await claimAccountPowerup(accountId, INFLIGHT_KEY, {
          purchasedAt: new Date().toISOString(),
          orderRef: refId,
        })
        if (!lockClaimed) {
          return NextResponse.json({
            error: 'A balance boost is already processing on this account. Please wait a moment and try again.',
            status: 'in_progress',
            powerupType,
          }, { status: 409 })
        }
        lockHeld = true
      }

      try {

        let charge: { transId: string; responseCode: string; authCode: string; cardLast4?: string; cardBrand?: string; cvvResult?: string }
        try {
          charge = await chargeWithNonce({
            orderId: refId,
            amount: priceUsd,
            description: `Powerup: ${powerup.label} (+$${amountUsd.toLocaleString()})`,
            customerEmail: user.email,
            dataDescriptor,
            dataValue,
            customerIP: clientIpFrom(request),
            context: { source: 'powerup_balance', userId: user.id },
          })

          {
            const { screenChargeForFraud } = await import('@/lib/card-fraud-screen')
            await screenChargeForFraud({ userId: user.id, email: user.email, cardLast4: charge.cardLast4, cardBrand: charge.cardBrand, cvvResult: charge.cvvResult, source: 'powerup_balance' }).catch(() => {})
          }
        } catch (chargeErr: any) {

          await recordChargeDecline(request, user.email)
          await recordChargeDeclineGlobal()

          const rc = chargeErr?.declineInfo?.responseCode
          if (rc === '2' || rc === '3') await releaseChargeDup(user.email, dupSig)
          console.error('[Powerups] balance_boost charge failed for user', user.id, 'account', accountId, 'amountUsd', amountUsd, 'priceUsd', priceUsd, 'refId', refId, ':', chargeErr?.message || chargeErr)
          return NextResponse.json({
            error: chargeErr?.message || 'Card was declined. Please try a different card.',
          }, { status: 402 })
        }

        const item = {
          id: `bb_${refId}`,
          type: 'balance_boost',
          purchasedAt: new Date().toISOString(),
          orderRef: refId,
          amountUsd,
        }
        let stored = false
        try {
          await addPowerupInventoryItem(user.id, item)
          stored = true
        } catch (invErr: any) {
          console.error('[Powerups] balance_boost inventory write FAILED after charge — auto-refunding. user', user.id, 'amountUsd', amountUsd, 'priceUsd', priceUsd, 'refId', refId, 'transId', charge.transId, ':', invErr?.message)
        }
        if (!stored) {

          let refunded = false
          try {
            await refundTransaction({
              parentTransId: charge.transId,
              amount: priceUsd,
              refId,
              description: 'Balance Boost not recorded — auto refund',
            })
            refunded = true
          } catch (refundErr: any) {
            console.error('[Powerups] CRITICAL: balance_boost inventory-write failed AND auto-refund failed — manual refund needed. user', user.id, 'refId', refId, 'transId', charge.transId, 'refundError', refundErr?.message)
          }
          return NextResponse.json({
            error: refunded
              ? 'We could not record your Balance Boost, so you were not charged. Please try again.'
              : 'We could not record your Balance Boost. A refund is being processed and our team has been notified.',
          }, { status: 502 })
        }

        console.log('[Powerups] balance_boost purchased to INVENTORY. user', user.id, 'account(view)', accountId || '(none — v4 inventory buy)', 'amountUsd', amountUsd, 'priceUsd', priceUsd, 'refId', refId, 'transId', charge.transId)
        await createPayment({
          oderId: refId,
          userId: user.id,
          accountId: bookkeepingAccountId,
          amount: Math.round(priceUsd * 100),
          currency: 'usd',
          status: 'succeeded',
          paymentType: 'powerup_balance_boost',
        }).catch(err => console.error('[Powerups] createPayment (balance_boost inventory, non-fatal):', err?.message))
        await logPowerupEvent({
          accountId: bookkeepingAccountId,
          userId: user.id,
          powerupType,
          source: 'purchase',
          occurredAt: new Date().toISOString(),
          amountUsd,
          orderRef: refId,
          ipAddress: requestIp,
        }).catch(err => console.error('[Powerups] logPowerupEvent (balance_boost inventory, non-fatal):', err?.message))

        return NextResponse.json({
          status: 'inventory',
          powerupType,
          amountUsd,
          priceUsd,
          itemId: item.id,
          refId,
          transId: charge.transId,
          message: `+$${amountUsd.toLocaleString()} Balance Boost added to your inventory — activate it on an account to apply the credit.`,
        })
      } finally {

        if (lockHeld) {
          try {
            await releaseAccountPowerup(accountId, INFLIGHT_KEY)
          } catch (relErr: any) {

            console.error('[Powerups] CRITICAL: balance_boost in-flight lock release failed — future boosts blocked until manual clear. account', accountId, 'refId', refId, 'releaseError', relErr?.message)
          }
        }
      }
    }

    console.error('[Powerups] unclassified powerup type reached account path — refusing:', powerupType)
    return NextResponse.json({ error: 'This powerup is temporarily unavailable.' }, { status: 400 })
  } catch (error: any) {
    console.error('[Powerups] unexpected error:', error?.message || error)
    return NextResponse.json({ error: 'Unexpected error. Please try again.' }, { status: 500 })
  }
}
