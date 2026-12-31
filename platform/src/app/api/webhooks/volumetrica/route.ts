import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import { getAccountByVolumetricaId, updateAccount, logWebhook, createTrade, enqueueProvisioningTask, getUserByVolumetricaUserId, updateUser, getAccountsByUserId, refreshUserBillingState, setAccountFailedWithResetWindow, requestProfessionalReview, clearProfessionalReview } from '@/lib/db'
import { sendProfessionalResetToNonProfessionalEmail } from '@/lib/email'
import { isInstasettleAccount } from '@/lib/accountRules'
import { handleEvaluationFailed, sendFundedBreachEmail } from '@/lib/auto-activate'
import { reactivateUserSubscription, resetUserToNonProfessional as volumetricaResetToNonProfessional, getSymbolMap, normalizeTradeRow, extractTradePnl } from '@/lib/volumetrica'
import { invalidateBalance } from '@/lib/balances'
import { syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'
import { stampAdminReactivated } from '@/lib/admin-reactivation'

async function isVolWebhookDuplicate(accountId: string, status?: number): Promise<boolean> {
  try {
    if (status !== undefined) {
      const result = await sql.query(
        `SELECT id FROM webhook_logs
         WHERE source = 'volumetrica' AND entity_id = $1 AND status_after = $2
           AND processed = true AND created_at > NOW() - INTERVAL '5 minutes'
         LIMIT 1`,
        [accountId, STATUS_MAP[status] || String(status)]
      )
      return result.rows.length > 0
    }
    const result = await sql.query(
      `SELECT id FROM webhook_logs
       WHERE source = 'volumetrica' AND entity_id = $1
         AND processed = true AND created_at > NOW() - INTERVAL '5 minutes'
       LIMIT 1`,
      [accountId]
    )
    return result.rows.length > 0
  } catch {
    return false
  }
}

export const dynamic = 'force-dynamic'

const VOL_STATUS = {
  INITIALIZED: 0,
  ENABLED: 1,
  CHALLENGE_SUCCESS: 2,
  CHALLENGE_FAILED: 4,
  DISABLED: 8,
} as const

const STATUS_MAP: Record<number, string> = {
  0: 'initialized',
  1: 'active',
  2: 'passed',
  4: 'failed',
  8: 'disabled',
}

export async function GET() {
  return NextResponse.json({
    status: 'ok',
    endpoint: '/api/webhooks/volumetrica',
    method: 'POST',
    message: 'Webhook endpoint is reachable. Configure this URL in Volumetrica webhook settings.',
    expectedHeaders: { 'x-api-key': 'Your VOLUMETRICA_API_KEY (if configured)' },
    supportedCategories: {
      0: 'Accounts (events: 0=Created, 1=Update, 2=Delete)',
      1: 'Positions (events: 3=Overnight)',
      2: 'Subscriptions (events: 0=Created, 1=Update, 2=Delete)',
      3: 'Trade Report (events: 0=Created)',
    },
  })
}

export async function POST(request: NextRequest) {
  let body: any

  try {
    body = await request.json()
  } catch {

    return NextResponse.json({ received: true })
  }

  try {
    const apiKey = process.env.VOLUMETRICA_API_KEY
    const incomingKey = request.headers.get('x-api-key') || ''

    if (!apiKey) {

      console.error('[Webhook] VOLUMETRICA_API_KEY not configured — rejecting')
      return NextResponse.json({ error: 'webhook not configured' }, { status: 401 })
    }

    const a = Buffer.from(incomingKey)
    const b = Buffer.from(apiKey)
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b)
    if (!valid) {
      console.error('[Webhook] Invalid x-api-key for Volumetrica webhook')
      await logWebhook({
        source: 'volumetrica',
        category: body?.category || null,
        event: body?.event || null,
        entityId: String(body?.data?.accountId || body?.data?.subscriptionId || body?.data?.userId || ''),
        entityType: 'webhook',
        payload: body,
        processed: false,
        errorMessage: 'Invalid x-api-key',
      }).catch(() => {})

      return NextResponse.json({ received: true })
    }
  } catch (err) {
    console.error("[Webhook] x-api-key verification error [volumetrica/route.ts:111]")
  }

  const { category, event, data } = body

  console.log(`[Webhook] Received: category=${category}, event=${event}, accountId=${data?.accountId}, status=${data?.status}`)

  if (category === 0 && (event === 0 || event === 2) && data?.accountId) {
    try {
      const account = await getAccountByVolumetricaId(String(data.accountId))
      const eventName = event === 0 ? 'Created' : 'Delete'
      await logWebhook({
        source: 'volumetrica',
        category,
        event,
        entityId: account?.id || String(data.accountId),
        entityType: 'account',
        statusBefore: account?.status,
        statusAfter: event === 2 ? 'disabled' : account?.status,
        payload: data,
        processed: true,
      }).catch(() => {})

      if (event === 2 && account && account.status !== 'failed' && account.status !== 'disabled') {
        await updateAccount(account.id, { status: 'disabled' })
      }
      console.log(`[Webhook] Account ${eventName} event for ${data.accountId} — logged${event === 2 && account ? ' + soft-disabled' : ''}`)
      return NextResponse.json({ received: true, eventName })
    } catch (err: any) {
      console.error(`[Webhook] Account event ${event} processing error:`, err?.message)
      return NextResponse.json({ received: true, error: err?.message })
    }
  }

  if (category === 0 && event === 1 && data?.accountId) {
    try {

      const isDupe = await isVolWebhookDuplicate(String(data.accountId), data.status)
      if (isDupe) {
        console.log(`[Webhook] Duplicate: account ${data.accountId} status ${data.status ?? '(missing)'} already processed recently`)
        return NextResponse.json({ received: true, status: 'duplicate' })
      }

      const account = await getAccountByVolumetricaId(String(data.accountId))

      if (!account) {
        console.log(`[Webhook] Account ${data.accountId} not found in local DB, ignoring`)
        await logWebhook({
          source: 'volumetrica',
          category,
          event,
          entityId: String(data.accountId),
          entityType: 'account',
          statusAfter: STATUS_MAP[data.status] || String(data.status),
          payload: data,
          processed: false,
          errorMessage: 'Account not found in local DB',
        })
        return NextResponse.json({ received: true })
      }

      const oldStatus = account.status
      const newVolStatus = data.status as number
      const newLocalStatus = STATUS_MAP[newVolStatus]
      const reason = data.reason || undefined

      const snapshot = data.snapshot || {}
      const hasBalanceData = snapshot.balance !== undefined || data.balance !== undefined
      const webhookBalance = snapshot.balance ?? data.balance
      const webhookEquity = snapshot.equity ?? data.equity
      const webhookStartBalance = snapshot.startBalance ?? data.startBalance ?? data.initialBalance

      if (hasBalanceData) {
        console.log(`[Webhook] Account ${data.accountId}: Balance update received - balance=${webhookBalance}, equity=${webhookEquity}, startBalance=${webhookStartBalance}`)
      }

      console.log(`[Webhook] Account ${account.id}: ${oldStatus} → Vol status ${newVolStatus} (${newLocalStatus})`)

      await logWebhook({
        source: 'volumetrica',
        category,
        event,
        entityId: account.id,
        entityType: 'account',
        statusBefore: oldStatus,
        statusAfter: newLocalStatus || String(newVolStatus),
        payload: data,
        processed: true,
      })

      if (newVolStatus === VOL_STATUS.CHALLENGE_SUCCESS) {
        if (account.accountType === 'evaluation' && !['passed', 'upgraded', 'awaiting_activation', 'pending_activation'].includes(oldStatus)) {
          console.log(`[Webhook] 🎯 Evaluation ${account.id} passed! Enqueueing auto-activation...`)

          await enqueueProvisioningTask({
            accountId: account.id,
            userId: account.userId,
            taskType: 'auto_activate',
            payload: { evalAccountId: account.id },
          }).catch(err => console.error(`[Webhook] Failed to enqueue auto_activate:`, err))
        } else {

          if (!['passed', 'upgraded', 'awaiting_activation', 'pending_activation'].includes(oldStatus)) {
            await updateAccount(account.id, { status: 'passed' })
          }
        }
      }

      else if (newVolStatus === VOL_STATUS.CHALLENGE_FAILED) {
        if (account.accountType === 'evaluation' && oldStatus !== 'failed') {
          console.log(`[Webhook] ❌ Evaluation ${account.id} failed: ${reason}`)

          await handleEvaluationFailed(account.id, reason)
            .catch(err => console.error(`[Webhook] handleEvaluationFailed error:`, err))
        } else if (account.accountType === 'funded' && oldStatus !== 'failed') {

          console.log(`[Webhook] ❌ Funded ${account.id} failed: ${reason}`)
          await setAccountFailedWithResetWindow(account.id)
            .catch(err => console.error(`[Webhook] setAccountFailedWithResetWindow (funded) error:`, err))

          await sendFundedBreachEmail(account.id, reason)
            .catch(err => console.error("[Webhook] sendFundedBreachEmail error [volumetrica/route.ts:232]"))
        } else if (oldStatus !== 'failed') {
          await updateAccount(account.id, { status: 'failed' })
        }
      }

      else if (newVolStatus === VOL_STATUS.DISABLED) {
        if (!['disabled', 'upgraded', 'failed', 'passed', 'awaiting_activation', 'pending_activation'].includes(oldStatus)) {
          await updateAccount(account.id, { status: 'disabled' })
        }
      }

      else if (newVolStatus === VOL_STATUS.ENABLED) {

        if (!['active', 'upgraded', 'awaiting_agreement'].includes(oldStatus)) {
          await updateAccount(account.id, { status: 'active' })

          await stampAdminReactivated(account.id)
        }
      }

      else if (newLocalStatus && newLocalStatus !== oldStatus) {
        await updateAccount(account.id, { status: newLocalStatus })
      }

      if (account.volumetricaAccountId) {
        invalidateBalance(account.volumetricaAccountId)
        console.log(`[Webhook] Balance cache invalidated for ${account.volumetricaAccountId}`)
      }

      refreshUserBillingState(account.userId).catch(err =>
        console.error('[Webhook] refreshUserBillingState failed:', err?.message)
      )

      if (isDiscordConfigured()) {
        try {
          const r = await syncDiscordRoleForUser(account.userId)
          if (r.role) console.log(`[Webhook] Discord role synced for user ${account.userId} -> ${r.role}`)
        } catch (discordErr: any) {

          console.error(`[Webhook] Discord sync failed (non-blocking):`, discordErr?.message)
        }
      }

    } catch (error: any) {
      console.error(`[Webhook] Processing error:`, error)

      await logWebhook({
        source: 'volumetrica',
        category,
        event,
        entityId: String(data?.accountId),
        entityType: 'account',
        payload: data,
        processed: false,
        errorMessage: error?.message || String(error),
      }).catch(() => {})
    }
  }

  else if (category === 1) {
    if (event === 3 && data?.accountId) {
      console.log(`[Webhook] Overnight position detected for account ${data.accountId}`)
      await logWebhook({
        source: 'volumetrica',
        category,
        event,
        entityId: String(data.accountId),
        entityType: 'position',
        payload: data,
      })
    }
  }

  else if (category === 2) {
    const subUserId = String(data?.userId || '')
    const subStatus = data?.status
    const confirmId = data?.confirmationId

    console.log(`[Webhook] Subscription event=${event}, status=${subStatus}, userId=${subUserId}, hasConfirmationId=${!!confirmId}`)

    if (subUserId && subStatus !== undefined) {
      try {
        const localUser = await getUserByVolumetricaUserId(subUserId)
        if (localUser) {
          if (subStatus === 4 && confirmId) {

            try {
              const reset = await volumetricaResetToNonProfessional(localUser.volumetricaUserId!)

              if (reset?.success === true) {
                await updateUser(localUser.id, { isProfessional: false })
                await clearProfessionalReview(localUser.id).catch(() => {})

                await sendProfessionalResetToNonProfessionalEmail({
                  email: localUser.email,
                  name: [localUser.name, localUser.surname].filter(Boolean).join(' '),
                }).catch(err => console.error("[Webhook] professional-reset email failed [volumetrica/route.ts:329]"))
                console.log(`[Webhook] User ${localUser.id} declared PROFESSIONAL — reset to NoPRO, awaiting their re-signature`)
              } else {

                const { firstFire } = await requestProfessionalReview(localUser.id)
                console.error(
                  `[ALERT][Webhook] Could not reset user ${localUser.id} to NON-professional — subscription stays on `
                  + `PropfirmOnHold and their market data is dead. Parked for review (firstFire=${firstFire}).`,
                )
              }
            } catch (err: any) {
              console.error('[Webhook] professional reset failed:', err?.message || err)
            }
          } else if (subStatus === 1 && localUser.isProfessional === null) {

            await updateUser(localUser.id, { isProfessional: false, subscriptionStatus: 'active' })
            console.log(`[Webhook] User ${localUser.id} classified as NON-PROFESSIONAL`)
          } else if (subStatus === 1) {
            await updateUser(localUser.id, { subscriptionStatus: 'active' })
          } else if (subStatus === 0) {

            const hasActiveStripeBilling = localUser.stripeSubscriptionId &&
              localUser.subscriptionStatus !== 'cancelled' &&
              localUser.subscriptionStatus !== 'disputed'

            let hasActiveInstasettleAccounts = false
            if (!hasActiveStripeBilling && localUser.id) {
              const userAccounts = await getAccountsByUserId(localUser.id)
              hasActiveInstasettleAccounts = userAccounts.some(
                a => (a.status === 'active' || a.status === 'provisioning') && isInstasettleAccount(a)
              )
            }

            const hasActiveBilling = hasActiveStripeBilling || hasActiveInstasettleAccounts
            if (hasActiveBilling && localUser.volumetricaUserId) {
              console.log(`[Webhook] Subscription auto-disabled but user ${localUser.id} has active Stripe billing — re-activating dxFeed`)
              await reactivateUserSubscription(localUser.volumetricaUserId)
                .catch(err => console.error('[Webhook] Failed to re-activate subscription:', err))

            } else {
              await updateUser(localUser.id, { subscriptionStatus: 'disabled' })
            }
          } else if (subStatus === 5) {
            await updateUser(localUser.id, { subscriptionStatus: 'error' })
            console.error(`[Webhook] User ${localUser.id} subscription dxFeed ERROR (status 5)`)
          }
        }
      } catch (err: any) {
        console.error(`[Webhook] Subscription event processing error:`, err.message)
      }
    }

    await logWebhook({
      source: 'volumetrica',
      category,
      event,
      entityId: String(data?.subscriptionId || data?.userId),
      entityType: 'subscription',
      payload: data,
    })
  }

  else if (category === 3) {
    const volAccountId = String(data?.accountId || '')
    const pnl = extractTradePnl(data)

    console.log("[Webhook] Trade report for account [volumetrica/route.ts:395]")

    await logWebhook({
      source: 'volumetrica',
      category,
      event,
      entityId: volAccountId,
      entityType: 'trade',
      payload: data,
      processed: true,
    })

    try {
      const account = await getAccountByVolumetricaId(volAccountId)

      if (!account) {
        console.log(`[Webhook] Trade received for unknown Volumetrica account ${volAccountId} — skipping storage`)
        await logWebhook({
          source: 'volumetrica',
          category,
          event,
          entityId: volAccountId,
          entityType: 'trade',
          payload: data,
          processed: false,
          errorMessage: 'Account not found in local DB',
        }).catch(() => {})
      } else {
        const symbolMap = await getSymbolMap()
        const t = normalizeTradeRow(data, symbolMap)
        const webhookId = t.tradeId != null
          ? `trade-${volAccountId}-${t.tradeId}`
          : null

        await createTrade({
          accountId: account.id,
          volumetricaAccountId: volAccountId,
          webhookId,
          symbol: t.symbol,
          side: t.side,
          quantity: t.quantity,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          pnl: t.pnl,
          commission: t.commission,
          netPnl: t.netPnl,
          openedAt: t.openedAt,
          closedAt: t.closedAt,
          durationSeconds: t.durationSeconds,
          maxAdverseExcursion: t.maxAdverseExcursion,
          maxFavorableExcursion: t.maxFavorableExcursion,
          webhookPayload: data,
        })
        console.log(`[Webhook] Trade stored for account ${volAccountId} (local: ${account.id})`)
      }
    } catch (err: any) {
      console.error(`[Webhook] Failed to store trade:`, err.message)
    }

    if (volAccountId) {
      invalidateBalance(volAccountId)
      console.log(`[Webhook] Trade closed → balance cache invalidated for ${volAccountId}`)
    }
  }

  return NextResponse.json({ received: true })
}
