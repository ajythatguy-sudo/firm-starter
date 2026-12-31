import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  getUserByStripeCustomerId, getUserByAffiliateCode, updateUser,
  createCommission, getPaymentsByUserId, updatePaymentAffiliateCode,
  getUsersWithReferredBy, isCommissionableProductType,
} from '@/lib/db'
import { stripe } from '@/lib/stripe'
import { DEFAULT_COMMISSION_RATE } from '@/lib/accountRules'
import { backfillCommissionCents } from '@/lib/commission-math'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const results = { subscriptionsScanned: 0, sessionsScanned: 0, paymentsScanned: 0, commissionsCreated: 0, referredByFixed: 0, errors: [] as string[] }

  try {

    const affiliatePromos = new Map<string, string>()
    let hasMore = true
    let startingAfter: string | undefined

    while (hasMore) {
      const promoCodes = await stripe.promotionCodes.list({
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      })

      for (const pc of promoCodes.data) {
        if (pc.metadata?.type === 'affiliate_referral' || pc.metadata?.affiliateCode) {
          affiliatePromos.set(pc.id, pc.code)
        }
      }

      hasMore = promoCodes.has_more
      if (promoCodes.data.length > 0) {
        startingAfter = promoCodes.data[promoCodes.data.length - 1].id
      }
    }

    console.log(`[Backfill] Found ${affiliatePromos.size} affiliate promotion codes in Stripe`)

    hasMore = true
    startingAfter = undefined

    while (hasMore) {
      const subscriptions: any = await stripe.subscriptions.list({
        limit: 100,
        status: 'all',
        expand: ['data.discount.promotion_code'],
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      })

      for (const sub of subscriptions.data) {
        results.subscriptionsScanned++

        const discount = sub.discount
        if (!discount?.promotion_code) continue

        const promoCodeId = typeof discount.promotion_code === 'string'
          ? discount.promotion_code
          : discount.promotion_code?.id
        const promoCodeStr = typeof discount.promotion_code === 'string'
          ? affiliatePromos.get(discount.promotion_code)
          : discount.promotion_code?.code

        if (!promoCodeStr && !affiliatePromos.has(promoCodeId)) continue

        const affiliateCode = promoCodeStr || affiliatePromos.get(promoCodeId)
        if (!affiliateCode) continue

        const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id
        if (!customerId) continue

        const user = await getUserByStripeCustomerId(customerId)
        if (!user) continue

        if (!user.referredBy) {
          await updateUser(user.id, { referredBy: affiliateCode })
          results.referredByFixed++
          console.log("[Backfill/Sub] Set [backfill-affiliates/route.ts:86]")
        }
      }

      hasMore = subscriptions.has_more
      if (subscriptions.data.length > 0) {
        startingAfter = subscriptions.data[subscriptions.data.length - 1].id
      }
    }

    console.log(`[Backfill] Pass 1 done: ${results.subscriptionsScanned} subscriptions`)

    hasMore = true
    startingAfter = undefined

    while (hasMore) {
      const sessions: any = await stripe.checkout.sessions.list({
        limit: 100,
        status: 'complete',
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      })

      for (const session of sessions.data) {
        results.sessionsScanned++

        let affiliateCode = session.metadata?.affiliateCode || undefined

        if (!affiliateCode && affiliatePromos.size > 0) {
          try {
            const discounts = (session as any).total_details?.breakdown?.discounts
            if (Array.isArray(discounts) && discounts.length > 0) {
              const disc = discounts[0]?.discount
              if (disc?.promotion_code) {
                const pcId = typeof disc.promotion_code === 'string' ? disc.promotion_code : disc.promotion_code?.id
                affiliateCode = affiliatePromos.get(pcId)
              }
            }
          } catch {   }
        }

        if (!affiliateCode) continue

        const customerId = typeof session.customer === 'string' ? session.customer : (session.customer as any)?.id
        if (!customerId) continue

        const user = await getUserByStripeCustomerId(customerId)
        if (!user) continue

        if (!user.referredBy) {
          await updateUser(user.id, { referredBy: affiliateCode })
          results.referredByFixed++
          console.log("[Backfill/Session] Set [backfill-affiliates/route.ts:137]")
        }
      }

      hasMore = sessions.has_more
      if (sessions.data.length > 0) {
        startingAfter = sessions.data[sessions.data.length - 1].id
      }
    }

    console.log(`[Backfill] Pass 2 done: ${results.sessionsScanned} checkout sessions`)

    const referredUsers = await getUsersWithReferredBy()
    console.log(`[Backfill] Pass 3: ${referredUsers.length} referred users`)

    for (const user of referredUsers) {
      const affiliateCode = user.referredBy!
      const affiliate = await getUserByAffiliateCode(affiliateCode)
      if (!affiliate || !affiliate.isAffiliate || affiliate.id === user.id) continue

      const commissionRate = affiliate.affiliateCommissionRate || DEFAULT_COMMISSION_RATE
      const payments = await getPaymentsByUserId(user.id)

      for (const payment of payments) {
        results.paymentsScanned++
        if (payment.status !== 'succeeded' || payment.amount <= 0) continue

        if (!isCommissionableProductType(payment.productType)) continue

        if (!payment.affiliateCode) {
          await updatePaymentAffiliateCode(payment.id, affiliateCode)
        }

        try {

          const commissionAmount = backfillCommissionCents(payment.amount, payment.productType, commissionRate)
          await createCommission({
            affiliateUserId: affiliate.id,
            referredUserId: user.id,
            paymentId: payment.id,
            amount: commissionAmount,
          })
          results.commissionsCreated++
        } catch (err: any) {
          if (err?.code !== '23505') {
            results.errors.push(`Payment ${payment.id}: ${err.message}`)
          }
        }
      }
    }

    console.log(`[Backfill] Pass 3 done: ${results.paymentsScanned} payments`)
    console.log(`[Backfill] Complete: ${results.commissionsCreated} commissions, ${results.referredByFixed} referredBy fixed`)
  } catch (err: any) {
    results.errors.push(`Fatal: ${err.message}`)
    console.error('[Backfill] Error:', err)
  }

  return NextResponse.json({ success: true, results })
}
