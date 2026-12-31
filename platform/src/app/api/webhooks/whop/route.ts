import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyWebhook } from '@/lib/whop'
import {
  getUserById, updateUser, createAccount, createPayment, getAccountsByUserId,
  updateAccount, getAccountById, getUserByAffiliateCode, createCommission,
  tryClaimWhopEvent, releaseWhopEvent, updateActivationInvoice,
  getUserByWhopMembershipId,
  enqueueProvisioningTask, getPaymentsByUserId, updatePaymentStatus,
  clawbackCommission,
  logWebhook,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import {
  sendPaymentFailedEmail, sendSubscriptionCancelledEmail,
  sendCancellationScheduledEmail,
} from '@/lib/email'
import { DEFAULT_COMMISSION_RATE, isInstasettleAccount } from '@/lib/accountRules'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const body = await request.text()
    const headers = Object.fromEntries(request.headers.entries())

    console.log('[Whop Webhook] Incoming request, body length:', body.length)
    console.log("[Whop Webhook] Headers [whop/route.ts:29]")

    let event: any
    try {
      event = verifyWebhook(body, headers)
      console.log('[Whop Webhook] Signature verified successfully')
    } catch (err: any) {
      console.error('[Whop Webhook] Signature verification failed:', err?.message || err)
      console.error('[Whop Webhook] Body preview:', body.substring(0, 200))
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
    }

    const eventId = event.id || `${event.type}_${Date.now()}_${Math.random().toString(36).slice(2)}`
    const eventType = event.type || 'unknown'

    console.log('[Whop Webhook] Received:', eventType, 'Event ID:', eventId)
    console.log("[Whop Webhook] Event data keys [whop/route.ts:45]")
    console.log("[Whop Webhook] Metadata [whop/route.ts:46]")

    const claimed = await tryClaimWhopEvent(eventId, eventType)
    if (!claimed) {
      console.log(`[Whop Webhook] Event ${eventId} already claimed, ignoring`)
      return NextResponse.json({ received: true, status: 'duplicate' })
    }

    console.log(`[Whop Webhook] Processing event ${eventId} (${eventType})`)

    try {
      switch (eventType) {

        case 'membership.activated': {
          const membership = event.data
          const metadata = membership?.metadata || {}
          const userId = metadata.userId
          const checkoutType = metadata.type
          const accountSize = metadata.accountSize || '50k'
          const billingStyle = metadata.billingStyle || 'standard'

          if (!userId) {
            console.error('[Whop Webhook] No userId in membership metadata')
            break
          }

          const user = await getUserById(userId)
          if (!user) {
            console.error('[Whop Webhook] User not found:', userId)
            break
          }

          const membershipId = membership?.id
          const whopUserId = membership?.user?.id || membership?.user_id

          let activationEvalAccount: Awaited<
            ReturnType<typeof getAccountById>
          > = null
          if (checkoutType === 'activation_fee') {
            const evalAccountId = metadata.evalAccountId
            if (!evalAccountId) {
              console.error(
                '[Whop Webhook] No evalAccountId in activation fee metadata',
              )
              break
            }
            activationEvalAccount = await getAccountById(evalAccountId)
            if (!activationEvalAccount) {
              console.error(
                '[Whop Webhook] Evaluation account not found:',
                evalAccountId,
              )
              break
            }
            const providerResolution =
              resolveStoredAccountProvider(activationEvalAccount)
            if (providerResolution.kind === 'invalid') {
              console.error(
                `[Whop Webhook] Quarantining activation ${evalAccountId}: invalid provider attribution (${providerResolution.reason})`,
              )
              await logWebhook({
                source: 'whop-activation-quarantine',
                entityId: evalAccountId,
                entityType: 'account',
                payload: {
                  eventId,
                  code: 'account_provider_attribution_invalid',
                  reason: providerResolution.reason,
                },
                processed: false,
                errorMessage:
                  'Legacy Whop activation requires provider reconciliation',
              }).catch(() => {})
              return NextResponse.json({
                received: true,
                status: 'quarantined',
                code: 'account_provider_attribution_invalid',
                manualReconciliationRequired: true,
              })
            }
            if (providerResolution.provider === 'tradesea') {

              console.error(
                `[Whop Webhook] Quarantining legacy TradeSea activation ${evalAccountId}; Authnet evidence is required`,
              )
              await logWebhook({
                source: 'whop-activation-quarantine',
                entityId: evalAccountId,
                entityType: 'account',
                payload: {
                  eventId,
                  code: 'tradesea_activation_legacy_rail_unsupported',
                },
                processed: false,
                errorMessage:
                  'TradeSea activation requires exact Authnet evidence',
              }).catch(() => {})
              return NextResponse.json({
                received: true,
                status: 'quarantined',
                code: 'tradesea_activation_legacy_rail_unsupported',
                manualReconciliationRequired: true,
              })
            }
          }

          await updateUser(userId, {
            whopMembershipId: membershipId,
            whopUserId: whopUserId,
            subscriptionStatus: 'active',
          })

          const accountConfig = volumetrica.getAccountConfig(accountSize)

          if (checkoutType === 'activation_fee') {
            const evalAccountId = metadata.evalAccountId
            const activationInvoiceId = metadata.activationInvoiceId

            console.log('[Whop Webhook] Processing activation fee for eval account:', evalAccountId)

            const evalAccount = activationEvalAccount!

            if (activationInvoiceId) {
              await updateActivationInvoice(activationInvoiceId, {
                status: 'paid',
                whopPaymentId: membershipId,
              })
            }

            await createPayment({
              userId: user.id,
              whopPaymentId: membershipId,
              whopMembershipId: membershipId,
              amount: 12900,
              currency: 'usd',
              status: 'succeeded',
              productType: 'activation_fee',
            })

            const sizeKey = volumetrica.numericToSizeKey(evalAccount.accountSize)
            await enqueueProvisioningTask({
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

            console.log(`[Whop Webhook] Activation fee recorded, provisioning enqueued for eval ${evalAccountId}`)
            break
          }

          const affiliateCodeFromSession = metadata.affiliateCode || ''

          let paymentProductType = 'standard_50k'
          if (billingStyle === 'instant') {
            paymentProductType = accountSize === '150k' ? 'instant_funded_150k' : accountSize === '100k' ? 'instant_funded_100k' : 'instant_funded_50k'
          } else if (billingStyle === 'activation') {
            paymentProductType = accountSize === '150k' ? 'activation_150k' : accountSize === '100k' ? 'activation_100k' : 'activation_50k'
          } else {
            paymentProductType = accountSize === '150k' ? 'standard_150k' : accountSize === '100k' ? 'standard_100k' : 'standard_50k'
          }

          const payment = await createPayment({
            userId,
            whopPaymentId: membershipId,
            whopMembershipId: membershipId,
            amount: membership?.amount_total || 0,
            currency: 'usd',
            status: 'succeeded',
            productType: paymentProductType,
            affiliateCode: affiliateCodeFromSession || undefined,
          })

          if (affiliateCodeFromSession) {
            try {
              const affiliate = await getUserByAffiliateCode(affiliateCodeFromSession)
              if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {
                const commissionRate = affiliate.affiliateCommissionRate || DEFAULT_COMMISSION_RATE
                const commissionAmount = Math.floor((membership?.amount_total || 0) * commissionRate)

                await createCommission({
                  affiliateUserId: affiliate.id,
                  referredUserId: user.id,
                  paymentId: payment.id,
                  amount: commissionAmount,
                })

                console.log("[Whop Webhook] Created affiliate commission: $ [whop/route.ts:239]")
              } else if (affiliate && affiliate.id === user.id) {
                console.warn(`[Whop Webhook] Blocked self-referral commission for user ${user.id}`)
              }
            } catch (err) {
              console.error('[Whop Webhook] Failed to create affiliate commission:', err)
            }
          }

          const isInstantFunded = billingStyle === 'instant'
          const accountTypeLabel = isInstantFunded ? 'funded' : 'evaluation'

          await sql.query('BEGIN')
          let pendingAccount
          try {
            pendingAccount = await createAccount({
              userId,
              volumetricaAccountId: 'pending',
              accountType: accountTypeLabel,
              accountSize: accountConfig.size,
              status: 'provisioning',
              stripePaymentId: membershipId,
              billingStyle,
              provisioningStatus: 'pending',
            })

            await enqueueProvisioningTask({
              accountId: pendingAccount.id,
              userId,
              taskType: 'new_account',
              payload: {
                accountSize,
                billingStyle,
                isInstantFunded,
                accountTypeLabel,
                volumetricaUserId: user.volumetricaUserId,
                volumetricaPassword: user.volumetricaPassword,
                userEmail: user.email,
                userName: user.name,
                userSurname: user.surname,
                userPhone: user.phone,
                userCountry: user.country,
                stripePaymentId: membershipId,
              },
            })

            await sql.query('COMMIT')
          } catch (txErr) {
            await sql.query('ROLLBACK')
            throw txErr
          }

          console.log("[Whop Webhook] Created pending account [whop/route.ts:291]")

          const platformPref = parseInt(metadata.platform || '0')
          if (!isNaN(platformPref)) {
            await updateUser(userId, { platform: platformPref })
          }

          break
        }

        case 'membership.deactivated': {
          const membership = event.data
          const membershipId = membership?.id

          if (!membershipId) {
            console.error('[Whop Webhook] No membership ID in deactivated event')
            break
          }

          const user = await getUserByWhopMembershipId(membershipId)
          if (!user) {
            console.error('[Whop Webhook] No user found for membership:', membershipId)
            break
          }

          await updateUser(user.id, {
            subscriptionStatus: 'cancelled',
          })

          const accounts = await getAccountsByUserId(user.id)
          let disabledCount = 0

          for (const account of accounts) {
            if (account.status === 'active' && account.accountType === 'evaluation' && !isInstasettleAccount(account)) {
              try {
                await updateAccount(account.id, { status: 'disabled' })
                await volumetrica.disableAccount(account.volumetricaAccountId, 'Subscription cancelled')
                  .catch(err => console.error('[Whop Webhook] Volumetrica disable failed:', account.volumetricaAccountId, err))
                disabledCount++
                console.log(`[Whop Webhook] Disabled evaluation account:`, account.volumetricaAccountId)
              } catch (err) {
                console.error('[Whop Webhook] Failed to disable account:', account.volumetricaAccountId, err)
              }
            }
          }

          await sendSubscriptionCancelledEmail(user.email, user.name)
          console.log("[Whop Webhook] Subscription cancelled for [whop/route.ts:338]")
          break
        }

        case 'payment.succeeded': {
          const paymentData = event.data
          const membershipId = paymentData?.membership_id || paymentData?.membership?.id
          const whopPaymentId = paymentData?.id

          if (!membershipId) {
            console.log('[Whop Webhook] payment.succeeded without membership_id, skipping')
            break
          }

          const user = await getUserByWhopMembershipId(membershipId)
          if (!user) {

            console.log('[Whop Webhook] No user found for payment membership:', membershipId)
            break
          }

          const renewalAffiliateCode = user.referredBy || undefined

          const renewalPayment = await createPayment({
            userId: user.id,
            whopPaymentId: whopPaymentId,
            whopMembershipId: membershipId,
            amount: paymentData?.amount || paymentData?.final_amount || 0,
            currency: paymentData?.currency || 'usd',
            status: 'succeeded',
            productType: 'evaluation_renewal',
            affiliateCode: renewalAffiliateCode,
          })
          console.log("[Whop Webhook] Recorded recurring payment for [whop/route.ts:371]")

          if (renewalAffiliateCode) {
            try {
              const affiliate = await getUserByAffiliateCode(renewalAffiliateCode)
              if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {
                const commissionRate = affiliate.affiliateCommissionRate || DEFAULT_COMMISSION_RATE
                const paymentAmount = paymentData?.amount || paymentData?.final_amount || 0
                const commissionAmount = Math.floor(paymentAmount * commissionRate)

                await createCommission({
                  affiliateUserId: affiliate.id,
                  referredUserId: user.id,
                  paymentId: renewalPayment.id,
                  amount: commissionAmount,
                })

                console.log("[Whop Webhook] Recurring commission: $ [whop/route.ts:388]")
              }
            } catch (err) {
              console.error('[Whop Webhook] Failed to create recurring affiliate commission:', err)
            }
          }

          break
        }

        case 'payment.failed': {
          const paymentData = event.data
          const membershipId = paymentData?.membership_id || paymentData?.membership?.id

          if (!membershipId) {
            console.log('[Whop Webhook] payment.failed without membership_id, skipping')
            break
          }

          const user = await getUserByWhopMembershipId(membershipId)
          if (!user) {
            console.error('[Whop Webhook] No user found for failed payment membership:', membershipId)
            break
          }

          await updateUser(user.id, {
            subscriptionStatus: 'past_due',
          })

          await createPayment({
            userId: user.id,
            whopPaymentId: paymentData?.id,
            whopMembershipId: membershipId,
            amount: paymentData?.amount || 0,
            currency: paymentData?.currency || 'usd',
            status: 'failed',
            productType: 'subscription_renewal',
          })

          await sendPaymentFailedEmail(user.email, user.name)
          console.log("[Whop Webhook] Payment failed for [whop/route.ts:428]")

          break
        }

        default: {
          console.log(`[Whop Webhook] Unhandled event type: ${eventType}`)
        }
      }

    } catch (processingError: any) {
      await releaseWhopEvent(eventId)
      throw processingError
    }

    return NextResponse.json({ received: true })
  } catch (error: any) {
    console.error('[Whop Webhook] Error:', error)
    return NextResponse.json({ error: 'Processing failed' }, { status: 500 })
  }
}
