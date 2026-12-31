import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getAccountById,
  claimAccountPowerup,
  releaseAccountPowerup,
  removePowerupInventoryItem,
  logPowerupEvent,
  insertSessionBoost,
  addPowerupInventoryItem,
} from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import { getPowerup, isPowerupHeld, POWERUP_CATALOG } from '@/lib/powerups'
import { getAccount, updateAccountBalanceOnce } from '@/lib/volumetrica'
import {
  parseSessionBoostSlug,
  nextSessionWindow,
  SESSION_WINDOWS,
} from '@/lib/session-boosts'
import crypto from 'crypto'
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

export async function POST(request: NextRequest) {
  try {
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
      { maxRequests: 10, windowMs: 60_000, message: 'Too many activation attempts. Please wait a minute.' },
      payload.userId,
    )
    if (rl) return rl

    await ensureSchema()

    const body = await request.json().catch(() => ({} as any))
    const itemId = String(body?.itemId || '')
    const accountId = String(body?.accountId || '')

    if (!itemId) {
      return NextResponse.json({ error: 'Missing itemId' }, { status: 400 })
    }
    if (!accountId) {
      return NextResponse.json({ error: 'Missing accountId' }, { status: 400 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.caseFrozenAt) {
      console.warn('[Powerups] case-frozen user blocked from activate', user.id)
      return NextResponse.json(
        { error: 'Your account is under review. Please contact support.' },
        { status: 403 },
      )
    }

    const item = (user.powerupInventory ?? []).find((i) => i.id === itemId)
    if (!item) {
      return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })
    }

    const powerup = getPowerup(item.type)
    if (!powerup) {

      return NextResponse.json({ error: 'This power-up is no longer available.' }, { status: 400 })
    }

    const account = await getAccountById(accountId)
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
        console.log(`[Powerups] TradeSea activation blocked reason=${decision.reason} ceiling=${decision.ceiling}`)
        return NextResponse.json(TRADESEA_CUSTOMER_PURCHASE_DISABLED, { status: 503 })
      }
    }
    if (account.status !== 'active') {
      return NextResponse.json({ error: 'Power-ups can only be activated on an active account.' }, { status: 400 })
    }

    const openGate = await checkPowerupOpenPositions(account)
    if (openGate.blocked) {
      console.log(`[Powerups] activate BLOCKED open-positions gate account=${accountId} type=${item.type} reason=${openGate.reason} count=${openGate.count ?? 'n/a'}`)
      return NextResponse.json(
        { error: openGate.message, reason: openGate.reason, openPositions: openGate.count },
        { status: openGate.reason === 'open' ? 409 : 400 },
      )
    }

    const boostVariant = parseSessionBoostSlug(item.type)
    if (boostVariant) {

      if (process.env.POWERUPS_PROFIT_BONUS_ENABLED !== 'true') {
        return NextResponse.json({ error: 'Not yet available' }, { status: 503 })
      }

      const provider = account.provider ?? 'volumetrica'
      if (provider === 'volumetrica') {
        if (!account.volumetricaAccountId || account.volumetricaAccountId === 'pending') {
          return NextResponse.json({
            error: 'This account is not ready for a Session Profit Boost yet. Please try again once it is fully provisioned.',
          }, { status: 400 })
        }
      } else if (provider === 'wealthcharts') {
        if (!account.externalAccountId) {
          return NextResponse.json({
            error: 'This account is not ready for a Session Profit Boost yet. Please try again once it is fully provisioned.',
          }, { status: 400 })
        }
      } else {
        return NextResponse.json({
          error: 'Session Profit Boost is not available on this account type yet.',
        }, { status: 400 })
      }

      const activatedAtMs = Date.now()
      const activatedAt = new Date(activatedAtMs).toISOString()
      const win = nextSessionWindow(boostVariant, activatedAtMs)
      const windowStartIso = new Date(win.startMs).toISOString()
      const windowEndIso = new Date(win.endMs).toISOString()

      const removed = await removePowerupInventoryItem(user.id, itemId)
      if (!removed) {
        return NextResponse.json({
          error: 'That power-up was just activated elsewhere. Please refresh.',
          status: 'inventory_conflict',
        }, { status: 409 })
      }

      const boostId = `sb_${crypto.randomBytes(12).toString('hex')}`
      let inserted
      try {
        inserted = await insertSessionBoost({
          id: boostId,
          accountId,
          userId: user.id,
          volAccountId: provider === 'volumetrica' ? account.volumetricaAccountId : null,
          externalAccountId: provider === 'wealthcharts' ? account.externalAccountId ?? null : null,
          provider,
          sessionVariant: boostVariant,
          windowStartIso,
          windowEndIso,
          orderRef: item.orderRef ?? null,
          inventoryItemId: itemId,
          activatedAtIso: activatedAt,
        })
      } catch (insErr: any) {

        console.error('[Powerups] session-boost insert threw AFTER inventory remove — restoring item. user', user.id, 'account', accountId, 'variant', boostVariant, 'itemId', itemId, ':', insErr?.message)
        await addPowerupInventoryItem(user.id, {
          id: itemId, type: item.type, purchasedAt: item.purchasedAt, orderRef: item.orderRef,
        }).catch(() => {})
        return NextResponse.json({ error: 'Could not schedule your boost. Please try again.' }, { status: 500 })
      }

      if (!inserted) {

        await addPowerupInventoryItem(user.id, {
          id: itemId, type: item.type, purchasedAt: item.purchasedAt, orderRef: item.orderRef,
        }).catch(() => {})
        return NextResponse.json({
          error: `You already have a ${SESSION_WINDOWS[boostVariant].label} boost scheduled for that session on this account.`,
          status: 'already_scheduled',
        }, { status: 409 })
      }

      console.log('[Powerups] session-boost SCHEDULED. user', user.id, 'account', accountId, 'variant', boostVariant, 'provider', provider, 'window', windowStartIso, '→', windowEndIso, 'boostId', boostId)

      await logPowerupEvent({
        accountId,
        userId: user.id,
        powerupType: item.type,
        source: 'activate',
        occurredAt: activatedAt,
        orderRef: item.orderRef ?? null,
        ipAddress: getRequestIp(request),
      }).catch(err => console.error('[Powerups] logPowerupEvent (session-boost activate, non-fatal):', err?.message))

      return NextResponse.json({
        status: 'scheduled',
        accountId,
        powerupType: item.type,
        sessionVariant: boostVariant,
        windowStart: windowStartIso,
        windowEnd: windowEndIso,
        provider,
        itemId,
        boostId,
      })
    }

    if (item.type === 'balance_boost') {

      if (process.env.POWERUPS_BALANCE_BOOST_ENABLED !== 'true') {
        return NextResponse.json({ error: 'Not yet available' }, { status: 503 })
      }
      const bbAmountUsd = Number(item.amountUsd)
      if (!Number.isFinite(bbAmountUsd) || !Number.isInteger(bbAmountUsd) || bbAmountUsd < 100 || bbAmountUsd % 100 !== 0) {

        console.error('[Powerups] balance_boost activate: item has no valid amountUsd. user', user.id, 'item', itemId, 'amountUsd', item.amountUsd)
        return NextResponse.json({ error: 'This Balance Boost is missing its amount. Contact support.' }, { status: 400 })
      }

      const bbProvider = account.provider ?? 'volumetrica'
      const bbVolId = account.volumetricaAccountId
      if (bbProvider !== 'volumetrica' || !bbVolId || bbVolId === 'pending') {
        return NextResponse.json({
          error: 'Balance Boost can only be activated on a Volumetrica-hosted account.',
        }, { status: 400 })
      }

      const bbGate = await getAccount(bbVolId)
      const bbLive = bbGate.success ? bbGate.data?.balance : undefined
      const bbInitial = bbGate.success ? bbGate.data?.initialBalance : undefined
      if (typeof bbLive !== 'number' || typeof bbInitial !== 'number') {
        return NextResponse.json({
          error: "We couldn't read this account's live balance just now. Please try again in a moment.",
        }, { status: 400 })
      }
      const bbGap = bbInitial - bbLive
      if (bbGap <= 0) {
        return NextResponse.json({
          error: 'Balance Boost can only be activated on an account that is in drawdown. Pick a different account or activate later.',
        }, { status: 400 })
      }
      const bbAllowedMax = Math.floor(bbGap / 100) * 100
      if (bbAmountUsd > bbAllowedMax) {
        return NextResponse.json({
          error: `This account can only absorb $${bbAllowedMax.toLocaleString()} right now (the amount that brings it back to its starting balance). Pick a different account or activate later.`,
          allowedMaxUsd: bbAllowedMax,
        }, { status: 400 })
      }

      const BB_INFLIGHT = 'balance_boost_inflight'
      const bbLock = await claimAccountPowerup(accountId, BB_INFLIGHT, {
        purchasedAt: new Date().toISOString(),
        orderRef: item.orderRef ?? itemId,
      })
      if (!bbLock) {
        return NextResponse.json({
          error: 'A balance boost is already processing on this account. Please wait a moment.',
          status: 'in_progress',
        }, { status: 409 })
      }
      try {

        const bbRemoved = await removePowerupInventoryItem(user.id, itemId)
        if (!bbRemoved) {
          return NextResponse.json({
            error: 'That power-up was just activated elsewhere. Please refresh.',
            status: 'inventory_conflict',
          }, { status: 409 })
        }

        const EPSILON = 1
        const bbAction = POWERUP_CATALOG.balance_boost.balanceUpdateAction ?? 0
        const beforeRes = await getAccount(bbVolId)
        const before = beforeRes.success ? beforeRes.data?.balance : undefined
        const updateRes = await updateAccountBalanceOnce(bbVolId, bbAmountUsd, bbAction)
        const afterRes = await getAccount(bbVolId)
        const after = afterRes.success ? afterRes.data?.balance : undefined
        const haveBoth = typeof before === 'number' && typeof after === 'number'
        const delta = haveBoth ? (after as number) - (before as number) : undefined
        const appliedFull = delta !== undefined && Math.abs(delta - bbAmountUsd) <= EPSILON
        const appliedNone = delta !== undefined && Math.abs(delta) <= EPSILON

        if (updateRes.success && appliedFull) {
          console.log('[Powerups] balance_boost ACTIVATED (credit delivered). user', user.id, 'account', accountId, 'volId', bbVolId, 'amountUsd', bbAmountUsd, 'delta', delta, 'item', itemId)
          await logPowerupEvent({
            accountId,
            userId: user.id,
            powerupType: item.type,
            source: 'activate',
            occurredAt: new Date().toISOString(),
            amountUsd: bbAmountUsd,
            orderRef: item.orderRef ?? null,
            ipAddress: getRequestIp(request),
          }).catch(err => console.error('[Powerups] logPowerupEvent (balance_boost activate, non-fatal):', err?.message))
          return NextResponse.json({
            status: 'active',
            accountId,
            powerupType: item.type,
            amountUsd: bbAmountUsd,
            newBalance: after,
            itemId,
          })
        } else if (!updateRes.success && appliedNone) {

          await addPowerupInventoryItem(user.id, {
            id: itemId, type: item.type, purchasedAt: item.purchasedAt,
            orderRef: item.orderRef, amountUsd: bbAmountUsd,
          }).catch((restoreErr: any) => {
            console.error('[Powerups] CRITICAL: balance_boost restore-to-inventory failed after clear vendor failure — trader owns a paid boost with no item. user', user.id, 'item', itemId, ':', restoreErr?.message)
          })
          console.error('[Powerups] balance_boost activate vendor failure (not applied, item restored). user', user.id, 'account', accountId, 'volId', bbVolId, 'amountUsd', bbAmountUsd, 'volError', updateRes.message)
          return NextResponse.json({
            error: 'We could not apply the credit. Your Balance Boost is back in your inventory — please try again.',
          }, { status: 502 })
        } else {

          console.error('[Powerups] CRITICAL: balance_boost activate AMBIGUOUS — manual reconciliation required. user', user.id, 'account', accountId, 'volId', bbVolId, 'amountUsd', bbAmountUsd, 'volSuccess', updateRes.success, 'volError', updateRes.message, 'before', before, 'after', after, 'item', itemId)
          return NextResponse.json({
            status: 'processing',
            powerupType: item.type,
            amountUsd: bbAmountUsd,
            message: "We're confirming the balance credit. We'll have this finalized shortly — no action needed.",
          }, { status: 202 })
        }
      } finally {
        try {
          await releaseAccountPowerup(accountId, BB_INFLIGHT)
        } catch (relErr: any) {
          console.error('[Powerups] CRITICAL: balance_boost in-flight lock release failed — future boosts blocked on this account until manual clear. account', accountId, ':', relErr?.message)
        }
      }
    }

    if (powerup.ruleKey && process.env.POWERUPS_CONDUCT_WAIVERS_ENABLED !== 'true') {
      return NextResponse.json({ error: 'Not yet available' }, { status: 503 })
    }

    if (isPowerupHeld(item.type, account.powerups?.[item.type])) {
      return NextResponse.json({
        error: 'This account already has that power-up.',
        status: 'already_owned',
        powerupType: item.type,
      }, { status: 409 })
    }

    const activatedAt = new Date().toISOString()

    const claimed = await claimAccountPowerup(accountId, item.type, {
      purchasedAt: item.purchasedAt,
      activatedAt,
      orderRef: item.orderRef ?? '',

      activatedFromInventory: itemId,
    })
    if (!claimed) {

      await removePowerupInventoryItem(user.id, itemId).catch(() => {})
      return NextResponse.json({
        error: 'This account already has that power-up.',
        status: 'already_owned',
        powerupType: item.type,
      }, { status: 409 })
    }

    const removed = await removePowerupInventoryItem(user.id, itemId)
    if (!removed) {

      try {
        await releaseAccountPowerup(accountId, item.type)
      } catch (relErr: any) {
        console.error('[Powerups] CRITICAL: activate inventory-remove failed AND claim release failed — manual clear needed. user', user.id, 'account', accountId, 'type', item.type, 'itemId', itemId, ':', relErr?.message)
      }
      return NextResponse.json({
        error: 'That power-up was just activated elsewhere. Please refresh.',
        status: 'inventory_conflict',
      }, { status: 409 })
    }

    console.log('[Powerups] activated from inventory. user', user.id, 'account', accountId, 'type', item.type, 'itemId', itemId)

    await logPowerupEvent({
      accountId,
      userId: user.id,
      powerupType: item.type,
      source: 'activate',
      occurredAt: activatedAt,
      orderRef: item.orderRef ?? null,
      ipAddress: getRequestIp(request),
    }).catch(err => console.error('[Powerups] logPowerupEvent (activate, non-fatal):', err?.message))

    return NextResponse.json({
      status: 'active',
      accountId,
      powerupType: item.type,
      itemId,
    })
  } catch (error: any) {
    console.error('[Powerups] activate error:', error?.message || error)
    return NextResponse.json({ error: 'Unexpected error. Please try again.' }, { status: 500 })
  }
}
