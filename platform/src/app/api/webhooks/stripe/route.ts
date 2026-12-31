import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { constructWebhookEvent, stripe } from '@/lib/stripe'
import {
  getUserById, updateUser, createAccount, createPayment, getAccountsByUserId,
  updateAccount, getAccountById, getUserByAffiliateCode, createCommission,
  tryClaimStripeEvent, releaseStripeEvent, updateActivationInvoice,
  getUserBySubscriptionId, getUserByStripeCustomerId, getUserByL2SubscriptionId,
  enqueueProvisioningTask, getPaymentsByUserId, updatePaymentStatus,
  clawbackCommission, voidGiveawayEntriesForPayment,
  logWebhook,
} from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import {
  sendPaymentFailedEmail, sendSubscriptionCancelledEmail,
  sendRefundNotificationEmail, sendCancellationScheduledEmail,
} from '@/lib/email'
import { DEFAULT_COMMISSION_RATE, isInstasettleAccount } from '@/lib/accountRules'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const body = await request.text()
    const signature = request.headers.get('stripe-signature')

    if (!signature) {
      return NextResponse.json({ error: 'No signature' }, { status: 400 })
    }

    let event
    try {
      event = constructWebhookEvent(body, signature)
    } catch (err) {
      console.error('Webhook signature verification failed:', err)
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
    }

    console.log('Webhook received:', event.type, 'Event ID:', event.id)

    const claimed = await tryClaimStripeEvent(event.id, event.type)
    if (!claimed) {
      console.log(`[Stripe Webhook] Event ${event.id} already claimed, ignoring`)
      return NextResponse.json({ received: true, status: 'duplicate' })
    }

    console.log(`[Stripe Webhook] Processing event ${event.id} (${event.type})`)

    try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as any
        const userId = session.metadata?.userId
        const checkoutType = session.metadata?.type
        const accountSize = session.metadata?.accountSize || '50k'
        const billingStyle = session.metadata?.billingStyle || 'standard'

        if (!userId) {
          console.error('No userId in checkout session')
          break
        }

        const user = await getUserById(userId)
        if (!user) {
          console.error('User not found:', userId)
          break
        }

        const accountConfig = volumetrica.getAccountConfig(accountSize)

        if (checkoutType === 'activation_fee') {
          const evalAccountId = session.metadata?.evalAccountId
          const activationInvoiceId = session.metadata?.activationInvoiceId

          console.log('[Webhook] Processing activation fee payment for eval account:', evalAccountId)

          if (!evalAccountId) {
            console.error('[Webhook] No evalAccountId in activation fee session')
            break
          }

          const evalAccount = await getAccountById(evalAccountId)
          if (!evalAccount) {
            console.error('[Webhook] Evaluation account not found:', evalAccountId)
            break
          }

          const providerResolution = resolveStoredAccountProvider(evalAccount)
          if (providerResolution.kind === 'invalid') {
            console.error(
              `[Stripe Webhook] Quarantining activation ${evalAccountId}: invalid provider attribution (${providerResolution.reason})`,
            )
            await logWebhook({
              source: 'stripe-activation-quarantine',
              entityId: evalAccountId,
              entityType: 'account',
              payload: {
                eventId: event.id,
                code: 'account_provider_attribution_invalid',
                reason: providerResolution.reason,
              },
              processed: false,
              errorMessage:
                'Legacy Stripe activation requires provider reconciliation',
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
              `[Stripe Webhook] Quarantining legacy TradeSea activation ${evalAccountId}; Authnet evidence is required`,
            )
            await logWebhook({
              source: 'stripe-activation-quarantine',
              entityId: evalAccountId,
              entityType: 'account',
              payload: {
                eventId: event.id,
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

          if (activationInvoiceId) {
            await updateActivationInvoice(activationInvoiceId, {
              status: 'paid',
              stripePaymentIntentId: session.payment_intent,
            })
          }

          await createPayment({
            userId: user.id,
            stripePaymentIntentId: session.payment_intent || session.id,
            amount: session.amount_total,
            currency: session.currency,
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

          console.log(`[Webhook] Activation fee recorded, provisioning enqueued for eval ${evalAccountId}`)
          break
        }

        if (checkoutType === 'l2_data') {
          await createPayment({
            userId,
            stripePaymentIntentId: session.payment_intent || session.id,
            stripeSubscriptionId: session.subscription,
            amount: session.amount_total,
            currency: session.currency,
            status: 'succeeded',
            productType: 'l2_data',
          })

          await updateUser(userId, {
            l2DataActive: true,
            l2StripeSubscriptionId: session.subscription as string,
          })

          if (user.volumetricaUserId) {
            try {
              const L2_IDS = (process.env.L2_DATA_FEED_IDS || '4,5,6,7')
                .split(',').map(id => parseInt(id.trim(), 10)).filter(id => !isNaN(id))

              const subResult = await volumetrica.getSubscription(user.volumetricaUserId)
              if (subResult.success && subResult.data) {
                const sub = subResult.data
                const subscriptionId = sub.subscriptionId || sub.SubscriptionId
                const currentFeeds: number[] = sub.dataFeedProducts || sub.DataFeedProducts || []
                const newFeeds = Array.from(new Set([...currentFeeds, ...L2_IDS]))

                if (subscriptionId) {
                  await volumetrica.updateSubscription({ subscriptionId, dataFeedProducts: newFeeds })
                  console.log(`[Webhook] Added L2 feeds to Volumetrica subscription ${subscriptionId}: [${newFeeds}]`)
                }
              }
            } catch (err: any) {
              console.error('[Webhook] Failed to add L2 feeds to Volumetrica:', err.message)
            }
          }

          console.log("[Webhook] L2 data subscription activated for [stripe/route.ts:211]")
          break
        }

        if (session.subscription) {
          await updateUser(userId, {
            stripeSubscriptionId: session.subscription as string,
            subscriptionStatus: 'active',
            stripeCustomerId: session.customer as string,
          })
        } else {
          await updateUser(userId, {
            stripeCustomerId: session.customer as string,
          })
        }

        let affiliateCodeFromSession = session.metadata?.affiliateCode

        if (!affiliateCodeFromSession) {
          try {
            let promoCodeId: string | null = null

            const discounts = session.total_details?.breakdown?.discounts
            if (Array.isArray(discounts) && discounts.length > 0) {
              const disc = discounts[0]?.discount
              if (disc?.promotion_code) {
                promoCodeId = typeof disc.promotion_code === 'string'
                  ? disc.promotion_code
                  : disc.promotion_code?.id
              }
            }

            if (!promoCodeId && session.subscription) {
              const sub = await stripe.subscriptions.retrieve(session.subscription as string)
              if (sub.discount?.promotion_code) {
                promoCodeId = typeof sub.discount.promotion_code === 'string'
                  ? sub.discount.promotion_code
                  : sub.discount.promotion_code?.id
              }
            }

            if (promoCodeId) {
              const promoCode = await stripe.promotionCodes.retrieve(promoCodeId)
              if (promoCode.metadata?.type === 'affiliate_referral' && promoCode.code) {
                affiliateCodeFromSession = promoCode.code
                console.log(`[Webhook] Detected affiliate promo code at checkout: ${affiliateCodeFromSession}`)

                if (!user.referredBy) {
                  await updateUser(userId, { referredBy: affiliateCodeFromSession })
                }
              }
            }
          } catch (err) {
            console.error('[Webhook] Failed to retrieve promo code:', err)
          }
        }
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
          stripePaymentIntentId: session.payment_intent || session.id,
          stripeSubscriptionId: session.subscription,
          amount: session.amount_total,
          currency: session.currency,
          status: 'succeeded',
          productType: paymentProductType,
          affiliateCode: affiliateCodeFromSession || undefined,
        })

        if (affiliateCodeFromSession) {
          try {
            const affiliate = await getUserByAffiliateCode(affiliateCodeFromSession)
            if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {
              const commissionRate = affiliate.affiliateCommissionRate || DEFAULT_COMMISSION_RATE
              const commissionAmount = Math.floor(session.amount_total * commissionRate)

              await createCommission({
                affiliateUserId: affiliate.id,
                referredUserId: user.id,
                paymentId: payment.id,
                amount: commissionAmount,
              })

              console.log("Created affiliate commission: $ [stripe/route.ts:301]")
            } else if (affiliate && affiliate.id === user.id) {
              console.warn(`[Webhook] Blocked self-referral commission for user ${user.id}`)
            }
          } catch (err) {
            console.error('Failed to create affiliate commission:', err)
          }
        }

        const isInstantFunded = billingStyle === 'instant'
        const accountTypeLabel = isInstantFunded ? 'funded' : 'evaluation'

        const stripePaymentIdForGuard = String(session.payment_intent || session.id)
        const { rows: existingForPayment } = await sql.query(
          `SELECT id FROM accounts WHERE stripe_payment_id = $1 LIMIT 1`,
          [stripePaymentIdForGuard],
        )
        if (existingForPayment.length > 0) {
          console.log('[Stripe Webhook] Account already provisioned for payment_intent', stripePaymentIdForGuard, '→ skipping')
          break
        }

        await sql.query('BEGIN')
        let pendingAccount
        try {
          pendingAccount = await createAccount({
            userId,
            volumetricaAccountId: 'pending',
            accountType: accountTypeLabel,
            accountSize: accountConfig.size,
            status: 'provisioning',
            stripePaymentId: session.payment_intent,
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
              stripePaymentId: session.payment_intent,
            },
          })

          await sql.query('COMMIT')
        } catch (txErr) {
          await sql.query('ROLLBACK')
          throw txErr
        }

        console.log("[Webhook] Created pending account [stripe/route.ts:363]")

        const platformPref = parseInt(session.metadata?.platform || '0')
        if (!isNaN(platformPref)) {
          await updateUser(userId, { platform: platformPref })
        }

        break
      }

      case 'customer.subscription.updated': {
        const subscription = event.data.object as any
        console.log('Subscription updated:', subscription.id, 'Status:', subscription.status)

        const user = await getUserBySubscriptionId(subscription.id)
        if (user) {
          await updateUser(user.id, {
            subscriptionStatus: subscription.status,
          })
          console.log("Updated user subscription status [stripe/route.ts:382]")

          if (subscription.cancel_at_period_end && subscription.status === 'active') {
            const endDate = new Date(subscription.current_period_end * 1000).toLocaleDateString('en-US', {
              month: 'long',
              day: 'numeric',
              year: 'numeric'
            })
            await sendCancellationScheduledEmail(user.email, user.name, endDate)
            console.log("Sent scheduled cancellation email to [stripe/route.ts:391]")
          }
        }
        break
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object as any
        const cancellationReason = subscription.cancellation_details?.reason || 'unknown'
        console.log('Subscription deleted:', subscription.id, 'Reason:', cancellationReason)

        const l2User = await getUserByL2SubscriptionId(subscription.id)
        if (l2User) {
          await updateUser(l2User.id, {
            l2DataActive: false,
            l2StripeSubscriptionId: null,
          })

          if (l2User.volumetricaUserId) {
            try {
              const L2_IDS = (process.env.L2_DATA_FEED_IDS || '4,5,6,7')
                .split(',').map(id => parseInt(id.trim(), 10)).filter(id => !isNaN(id))

              const subResult = await volumetrica.getSubscription(l2User.volumetricaUserId)
              if (subResult.success && subResult.data) {
                const sub = subResult.data
                const subscriptionId = sub.subscriptionId || sub.SubscriptionId
                const currentFeeds: number[] = sub.dataFeedProducts || sub.DataFeedProducts || []
                const updatedFeeds = currentFeeds.filter((f: number) => !L2_IDS.includes(f))

                if (subscriptionId && updatedFeeds.length !== currentFeeds.length) {
                  await volumetrica.updateSubscription({ subscriptionId, dataFeedProducts: updatedFeeds })
                  console.log(`[Webhook] Removed L2 feeds from Volumetrica subscription ${subscriptionId}`)
                }
              }
            } catch (err: any) {
              console.error('[Webhook] Failed to remove L2 feeds from Volumetrica:', err.message)
            }
          }

          console.log("[Webhook] L2 data subscription cancelled for [stripe/route.ts:431]")
          break
        }

        const user = await getUserBySubscriptionId(subscription.id)
        if (user) {
          await updateUser(user.id, {
            subscriptionStatus: 'cancelled',
          })

          const accounts = await getAccountsByUserId(user.id)
          let disabledCount = 0

          for (const account of accounts) {
            if (account.status === 'active' && account.accountType === 'evaluation' && !isInstasettleAccount(account)) {
              try {
                const reason = cancellationReason === 'payment_failed'
                  ? 'Subscription cancelled due to payment failure'
                  : 'Subscription cancelled'

                await updateAccount(account.id, { status: 'disabled' })
                await volumetrica.disableAccount(account.volumetricaAccountId, reason)
                  .catch(err => console.error('Volumetrica disable failed (DB already updated):', account.volumetricaAccountId, err))
                disabledCount++
                console.log(`Disabled evaluation account:`, account.volumetricaAccountId)
              } catch (err) {
                console.error('Failed to disable account:', account.volumetricaAccountId, err)
              }
            }
          }

          await sendSubscriptionCancelledEmail(user.email, user.name)
          console.log("Subscription cancelled for [stripe/route.ts:463]")
        }
        break
      }

      case 'invoice.payment_succeeded': {
        const invoice = event.data.object as any
        console.log('Payment succeeded for subscription:', invoice.subscription)

        if (invoice.billing_reason === 'subscription_cycle') {
          const user = await getUserByStripeCustomerId(invoice.customer)
          if (user) {

            const renewalAffiliateCode = user.referredBy || undefined

            const renewalPayment = await createPayment({
              userId: user.id,
              stripePaymentIntentId: invoice.payment_intent || invoice.id,
              stripeSubscriptionId: invoice.subscription,
              amount: invoice.amount_paid,
              currency: invoice.currency,
              status: 'succeeded',
              productType: 'evaluation_renewal',
              affiliateCode: renewalAffiliateCode,
            })
            console.log("Recorded recurring payment for [stripe/route.ts:488]")

            if (renewalAffiliateCode) {
              try {
                const affiliate = await getUserByAffiliateCode(renewalAffiliateCode)
                if (affiliate && affiliate.isAffiliate && affiliate.id !== user.id) {
                  const commissionRate = affiliate.affiliateCommissionRate || DEFAULT_COMMISSION_RATE
                  const commissionAmount = Math.floor(invoice.amount_paid * commissionRate)

                  await createCommission({
                    affiliateUserId: affiliate.id,
                    referredUserId: user.id,
                    paymentId: renewalPayment.id,
                    amount: commissionAmount,
                  })

                  console.log("[Webhook] Recurring commission: $ [stripe/route.ts:504]")
                }
              } catch (err) {
                console.error('[Webhook] Failed to create recurring affiliate commission:', err)
              }
            }

          }
        }
        break
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object as any
        const attemptCount = invoice.attempt_count || 0
        const nextPaymentAttempt = invoice.next_payment_attempt
        console.log(`Payment failed for subscription: ${invoice.subscription} (attempt ${attemptCount})`)

        const user = await getUserBySubscriptionId(invoice.subscription)
        if (user) {
          await updateUser(user.id, {
            subscriptionStatus: 'past_due',
          })

          await createPayment({
            userId: user.id,
            stripePaymentIntentId: invoice.payment_intent || invoice.id,
            stripeSubscriptionId: invoice.subscription,
            amount: invoice.amount_due,
            currency: invoice.currency,
            status: 'failed',
            productType: 'subscription_renewal',
          })

          if (!nextPaymentAttempt) {
            console.log("Final payment failure for [stripe/route.ts:539]")

            const accounts = await getAccountsByUserId(user.id)
            for (const account of accounts) {
              if (account.status === 'active' && account.accountType === 'evaluation' && !isInstasettleAccount(account)) {
                try {

                  await updateAccount(account.id, { status: 'disabled' })
                  await volumetrica.disableAccount(
                    account.volumetricaAccountId,
                    'Payment failed - subscription ending'
                  ).catch(err => console.error('Volumetrica disable failed (DB already updated):', account.volumetricaAccountId, err))
                  console.log(`Disabled ${account.accountType} account due to payment failure:`, account.volumetricaAccountId)
                } catch (err) {
                  console.error('Failed to disable account:', account.volumetricaAccountId, err)
                }
              }
            }
          }

          if (attemptCount === 1 || !nextPaymentAttempt) {
            await sendPaymentFailedEmail(user.email, user.name)
            console.log("Payment failed email sent to [stripe/route.ts:561]")
          }
        }
        break
      }

      case 'charge.refunded': {
        const charge = event.data.object as any
        const refundAmount = charge.amount_refunded
        const chargeAmount = charge.amount || 0
        const isFullRefund = refundAmount >= chargeAmount
        const paymentIntentId = charge.payment_intent
        const refundReason = charge.refunds?.data?.[0]?.reason || 'requested_by_customer'

        console.log(`Refund processed: $${(refundAmount / 100).toFixed(2)} of $${(chargeAmount / 100).toFixed(2)} for charge ${charge.id} (${isFullRefund ? 'full' : 'partial'})`)

        const user = await getUserByStripeCustomerId(charge.customer)
        if (!user) {
          console.error('User not found for refund, customer:', charge.customer)
          break
        }

        const userPayments = await getPaymentsByUserId(user.id)
        const matchingPayment = userPayments.find(
          p => p.stripePaymentIntentId === paymentIntentId || p.stripePaymentIntentId === charge.id
        )

        if (matchingPayment) {

          await updatePaymentStatus(matchingPayment.id, isFullRefund ? 'refunded' : 'partially_refunded')

          try {
            await clawbackCommission(matchingPayment.id, isFullRefund ? 'refunded' : 'partially_refunded')
          } catch (err) {
            console.error('[Webhook] Failed to clawback commission for payment:', matchingPayment.id, err)
          }

          try {
            await voidGiveawayEntriesForPayment(matchingPayment.id, isFullRefund ? 'refunded' : 'partially_refunded')
          } catch (err) {
            console.error('[Webhook] Failed to void giveaway entries for payment:', matchingPayment.id, err)
          }

          console.log(`Updated payment ${matchingPayment.id} status to ${isFullRefund ? 'refunded' : 'partially_refunded'}`)

          let disabledCount = 0
          if (isFullRefund) {

            const accounts = await getAccountsByUserId(user.id)

            const linkedAccount = matchingPayment.accountId
              ? accounts.find(a => a.id === matchingPayment.accountId)
              : null

            const accountsToDisable = linkedAccount
              ? [linkedAccount]
              : accounts.filter(a => a.status === 'active' && a.accountType === 'evaluation' && !isInstasettleAccount(a))

            for (const account of accountsToDisable) {
              if (account.status === 'active' || account.status === 'provisioning') {
                try {

                  await updateAccount(account.id, { status: 'disabled' })
                  await volumetrica.disableAccount(
                    account.volumetricaAccountId,
                    'Payment refunded'
                  ).catch(err => console.error('Volumetrica disable failed (DB already updated):', account.volumetricaAccountId, err))
                  disabledCount++
                  console.log('Disabled account due to refund:', account.volumetricaAccountId)
                } catch (err) {
                  console.error('Failed to disable account:', account.volumetricaAccountId, err)
                }
              }
            }

            if (user.stripeSubscriptionId) {
              try {
                await stripe.subscriptions.cancel(user.stripeSubscriptionId)
                await updateUser(user.id, { subscriptionStatus: 'cancelled' })
                console.log(`Cancelled subscription ${user.stripeSubscriptionId} due to full refund`)
              } catch (err) {
                console.error('Failed to cancel subscription:', err)
              }
            }
          } else {
            console.log("[Webhook] Partial refund — accounts and subscription left intact for [stripe/route.ts:646]")
          }

          await sendRefundNotificationEmail(
            user.email,
            user.name,
            refundAmount,
            refundReason === 'fraudulent' ? 'Fraudulent transaction' : undefined
          )

          console.log("Refund processed for [stripe/route.ts:656]")
        } else {
          console.warn('No payment found for refunded charge:', charge.id)
        }
        break
      }

      case 'charge.dispute.created': {
        const dispute = event.data.object as any
        const chargeId = dispute.charge
        const disputeAmount = dispute.amount
        const reason = dispute.reason || 'unknown'

        console.log(`[Webhook] Dispute opened: $${(disputeAmount / 100).toFixed(2)}, reason: ${reason}, charge: ${chargeId}`)

        const user = dispute.customer ? await getUserByStripeCustomerId(dispute.customer) : null
        if (user) {

          const accounts = await getAccountsByUserId(user.id)
          for (const account of accounts) {
            if (account.status === 'active' && !isInstasettleAccount(account)) {
              try {

                await updateAccount(account.id, { status: 'disabled' })
                await volumetrica.disableAccount(account.volumetricaAccountId, `Chargeback dispute: ${reason}`)
                  .catch(err => console.error('[Webhook] Volumetrica disable failed (DB already updated):', account.volumetricaAccountId, err))
                console.log(`[Webhook] Disabled account ${account.volumetricaAccountId} due to dispute`)
              } catch (err) {
                console.error('[Webhook] Failed to disable account on dispute:', err)
              }
            }
          }

          const disputePayments = await getPaymentsByUserId(user.id)
          const disputePayment = disputePayments.find(
            p => p.stripePaymentIntentId === dispute.payment_intent
          )
          if (disputePayment) {
            await clawbackCommission(disputePayment.id, 'disputed').catch(err =>
              console.error('[Webhook] Failed to clawback commission on dispute:', err)
            )
            await voidGiveawayEntriesForPayment(disputePayment.id, 'disputed').catch(err =>
              console.error('[Webhook] Failed to void giveaway entries on dispute:', err)
            )
          }

          await updateUser(user.id, { subscriptionStatus: 'disputed' })
          console.log("[Webhook] User [stripe/route.ts:703]")
        } else {
          console.warn('[Webhook] No user found for dispute, customer:', dispute.customer)
        }
        break
      }

      case 'charge.dispute.closed': {
        const dispute = event.data.object as any
        const status = dispute.status
        const reason = dispute.reason || 'unknown'

        console.log(`[Webhook] Dispute closed: status=${status}, reason=${reason}, charge=${dispute.charge}`)

        const user = dispute.customer ? await getUserByStripeCustomerId(dispute.customer) : null
        if (user) {
          if (status === 'won') {

            const hasActiveBilling = user.stripeSubscriptionId &&
              user.subscriptionStatus !== 'cancelled'

            if (hasActiveBilling) {
              await updateUser(user.id, { subscriptionStatus: 'active' })

              const accounts = await getAccountsByUserId(user.id)
              for (const account of accounts) {
                if (account.status === 'disabled' && account.accountType === 'evaluation') {
                  try {
                    await updateAccount(account.id, { status: 'active' })
                    await volumetrica.enableAccount(account.volumetricaAccountId)
                      .catch(err => console.error('[Webhook] Volumetrica enable failed:', account.volumetricaAccountId, err))
                    console.log(`[Webhook] Re-enabled account ${account.volumetricaAccountId} after dispute won`)
                  } catch (err) {
                    console.error('[Webhook] Failed to re-enable account after dispute won:', err)
                  }
                }
              }
              console.log("[Webhook] Dispute won for [stripe/route.ts:740]")
            } else {
              console.log("[Webhook] Dispute won for [stripe/route.ts:742]")
            }
          } else {

            console.log("[Webhook] Dispute [stripe/route.ts:746]")
          }
        }
        break
      }

      default: {

        console.log(`[Stripe Webhook] Unhandled event type: ${event.type}`)
      }
    }

    } catch (processingError: any) {

      await releaseStripeEvent(event.id)
      throw processingError
    }

    return NextResponse.json({ received: true })
  } catch (error: any) {
    console.error('Webhook error:', error)

    return NextResponse.json({ error: 'Processing failed' }, { status: 500 })
  }
}
