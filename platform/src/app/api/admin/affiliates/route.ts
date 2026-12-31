import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, getAffiliateUsers, updateUser, getCommissionsWithPaymentDetails, updateCommission, generateAffiliateCode, getAffiliatePayoutsWithUsers, getAffiliatePayoutById, updateAffiliatePayout, markCommissionsAsPaidForPayout, getUserByAffiliateCode, createCommission, createPayment, getPaymentsByUserId, getUserByStripeCustomerId, updatePaymentAffiliateCode, getUsersWithReferredBy, getAllReferredPayments, createCouponCode, getAllCoupons, deleteCouponCode, toggleCouponActive, isPromoCodeTaken, getAffiliateClickStatsBatch, getSubAffiliates, resolveParentAffiliateLink, isCommissionableProductType } from '@/lib/db'
import { createAffiliatePromoCode } from '@/lib/whop'
import { stripe } from '@/lib/stripe'
import { DEFAULT_COMMISSION_RATE, SIGNUP_DEFAULT_COMMISSION_RATE, OVERRIDE_COMMISSION_RATE } from '@/lib/accountRules'
import { backfillCommissionCents } from '@/lib/commission-math'
import { ACTIVE_PROMO } from '@/lib/promo'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const admin = await getUserById(payload.userId)

    if (!admin?.isAdmin && !admin?.isAffiliateAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const [affiliates, referredUsers, commissions, affiliatePayouts, allPayments, coupons] = await Promise.all([
      getAffiliateUsers(),
      getUsersWithReferredBy(),
      getCommissionsWithPaymentDetails(),
      getAffiliatePayoutsWithUsers(),
      getAllReferredPayments(),
      getAllCoupons(),
    ])

    const totalRevenue = allPayments.reduce((sum, p) => sum + p.amount, 0)
    const pendingCommissions = commissions.filter(c => c.status === 'pending').reduce((sum, c) => sum + c.amount, 0)
    const paidCommissions = commissions.filter(c => c.status === 'paid').reduce((sum, c) => sum + c.amount, 0)

    const overrideByAffiliate = new Map<string, { pending: number; paid: number }>()
    for (const c of commissions) {
      if (c.commissionType !== 'override') continue
      const cur = overrideByAffiliate.get(c.affiliateUserId) || { pending: 0, paid: 0 }
      if (c.status === 'pending' || c.status === 'approved') cur.pending += c.amount
      else if (c.status === 'paid') cur.paid += c.amount
      overrideByAffiliate.set(c.affiliateUserId, cur)
    }
    const codeById = new Map(affiliates.map(a => [a.id, a.affiliateCode || null]))

    const clickStatsByCode = await getAffiliateClickStatsBatch(
      affiliates.map(a => a.affiliateCode).filter(Boolean) as string[],
      30,
    )

    const affiliateData = affiliates.map((a) => {
      const rate = a.affiliateCommissionRate || 0.20

      const affCodeUpper = (a.affiliateCode || '').toUpperCase()
      const referredUserIds = referredUsers.filter(u => (u.referredBy || '').toUpperCase() === affCodeUpper).map(u => u.id)
      const signups = referredUserIds.length
      const affPayments = allPayments.filter(p => referredUserIds.includes(p.userId))
      const revenueGenerated = affPayments.reduce((sum, p) => sum + p.amount, 0)
      const sales = affPayments.length

      const theirCut = Math.round(revenueGenerated * rate)
      const pendingAmount = commissions
        .filter(c => c.affiliateUserId === a.id && (c.status === 'pending' || c.status === 'approved'))
        .reduce((sum, c) => sum + c.amount, 0)

      const cs = (a.affiliateCode && clickStatsByCode.get(a.affiliateCode)) || { clicks: 0, clicksTotal: 0, signupsViaUtm: 0 }
      const conversionRate = cs.clicksTotal > 0
        ? Math.round((sales / cs.clicksTotal) * 10000) / 100
        : 0

      return {
        id: a.id,
        email: a.email,
        name: `${a.name} ${a.surname}`,
        affiliateCode: a.affiliateCode,
        commissionRate: rate,
        affiliateDiscountRate: a.affiliateDiscountRate || null,
        createdAt: a.createdAt,
        totalSignups: signups,
        sales,
        revenueGenerated,
        theirCut,
        pendingAmount,

        clicksRecent: cs.clicks,
        clicksTotal: cs.clicksTotal,
        signupsViaUtm: cs.signupsViaUtm,
        conversionRate,

        partnerProgramEnabled: !!a.partnerProgramEnabled,
        parentAffiliateUserId: a.parentAffiliateUserId || null,
        parentAffiliateCode: a.parentAffiliateUserId ? (codeById.get(a.parentAffiliateUserId) || null) : null,
        overrideRate: a.partnerOverrideRate ?? null,
        overrideEarningsPending: overrideByAffiliate.get(a.id)?.pending || 0,
        overrideEarningsPaid: overrideByAffiliate.get(a.id)?.paid || 0,
      }
    })

    const totalOwed = affiliateData.reduce((sum, a) => sum + a.theirCut, 0)

    return NextResponse.json({
      affiliates: affiliateData,
      commissions,
      affiliatePayouts,
      coupons,
      stats: {
        totalAffiliates: affiliates.length,
        totalRevenue,
        totalOwed,
        pendingCommissions,
        paidCommissions,
        totalSales: allPayments.length,
      },
    })
  } catch (error: any) {
    console.error('Admin affiliates GET error:', error)
    return NextResponse.json({ error: 'Failed to get affiliates' }, { status: 500 })
  }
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

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const body = await request.json()
    const { action, userId, commissionId, commissionRate, customCode, payoutId, adminNotes, discountRate, newCode, couponCode, couponDiscount, couponId, parentCode, overrideRate } = body

    switch (action) {
      case 'makeAffiliate': {
        const user = await getUserById(userId)
        if (!user) {
          return NextResponse.json({ error: 'User not found' }, { status: 404 })
        }

        const affiliateCode = customCode || generateAffiliateCode(user.name)
        const initialRate = Number(commissionRate) || SIGNUP_DEFAULT_COMMISSION_RATE
        if (initialRate < 0 || initialRate > 0.5) {
          return NextResponse.json({ error: 'Commission rate must be between 0% and 50%' }, { status: 400 })
        }
        const code = affiliateCode.toUpperCase()

        const existing = await isPromoCodeTaken(code)
        if (existing.taken && !(existing.as === 'affiliate' && user.affiliateCode === code)) {
          const msg = existing.as === 'coupon'
            ? 'This code is already used as a sitewide coupon.'
            : 'This affiliate code is already taken.'
          return NextResponse.json({ error: msg }, { status: 400 })
        }
        await updateUser(userId, {
          isAffiliate: true,
          affiliateCode: code,
          affiliateCommissionRate: initialRate,
        })

        try {
          await createAffiliatePromoCode(code)
          console.log(`[Admin] Whop promo code created for ${code}`)
        } catch (promoErr) {
          console.error(`[Admin] Failed to create Whop promo code for ${code}:`, promoErr)
        }

        return NextResponse.json({ success: true, affiliateCode: code })
      }

      case 'removeAffiliate': {
        await updateUser(userId, {
          isAffiliate: false,
          affiliateCode: undefined,
          affiliateCommissionRate: undefined,
        })
        return NextResponse.json({ success: true })
      }

      case 'changeAffiliateCode': {
        if (!newCode || typeof newCode !== 'string' || newCode.trim().length < 3) {
          return NextResponse.json({ error: 'Code must be at least 3 characters' }, { status: 400 })
        }
        const cleanCode = newCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
        if (cleanCode.length < 3) {
          return NextResponse.json({ error: 'Code must contain at least 3 alphanumeric characters' }, { status: 400 })
        }

        const currentUser = await getUserById(userId)
        const existing = await isPromoCodeTaken(cleanCode)
        if (existing.taken && !(existing.as === 'affiliate' && currentUser?.affiliateCode === cleanCode)) {
          const msg = existing.as === 'coupon'
            ? 'This code is already used as a sitewide coupon.'
            : 'That code is already in use by another affiliate.'
          return NextResponse.json({ error: msg }, { status: 400 })
        }
        try {
          await updateUser(userId, { affiliateCode: cleanCode })
        } catch (err: any) {
          if (err.message?.includes('already taken')) {
            return NextResponse.json({ error: 'That code is already in use' }, { status: 400 })
          }
          throw err
        }
        return NextResponse.json({ success: true, affiliateCode: cleanCode })
      }

      case 'updateCommissionRate': {
        const rate = Number(commissionRate)
        if (isNaN(rate) || rate < 0 || rate > 0.5) {
          return NextResponse.json({ error: 'Commission rate must be between 0% and 50%' }, { status: 400 })
        }
        await updateUser(userId, {
          affiliateCommissionRate: rate,
        })
        return NextResponse.json({ success: true })
      }

      case 'setDiscountRate': {
        if (discountRate === null || discountRate === undefined) {

          await updateUser(userId, { affiliateDiscountRate: null })
          return NextResponse.json({ success: true, message: 'Discount rate reset to defaults' })
        }
        const rate = Number(discountRate)
        if (isNaN(rate) || rate < 0.01 || rate > 0.99) {
          return NextResponse.json({ error: 'Discount rate must be between 1% and 99%' }, { status: 400 })
        }
        await updateUser(userId, { affiliateDiscountRate: rate })
        return NextResponse.json({ success: true, message: `Discount rate set to ${Math.round(rate * 100)}%` })
      }

      case 'togglePartnerProgram': {
        await ensureSchema()
        const user = await getUserById(userId)
        if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
        if (!user.isAffiliate || !user.affiliateCode) {
          return NextResponse.json({ error: 'User must be an affiliate first' }, { status: 400 })
        }
        const enabled = !!body?.enabled
        await updateUser(userId, { partnerProgramEnabled: enabled })
        return NextResponse.json({ success: true, partnerProgramEnabled: enabled })
      }

      case 'assignParent': {
        await ensureSchema()
        const user = await getUserById(userId)
        if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })
        if (!user.isAffiliate || !user.affiliateCode) {
          return NextResponse.json({ error: 'User must be an affiliate first' }, { status: 400 })
        }

        const resolved = await resolveParentAffiliateLink(userId, parentCode, { requireEnrolled: false })
        if (!resolved.ok) {
          return NextResponse.json({ error: resolved.error }, { status: 400 })
        }
        await updateUser(userId, {
          parentAffiliateUserId: resolved.parent.id,
          parentAffiliateLockedAt: new Date().toISOString(),
        })
        return NextResponse.json({
          success: true,
          parentAffiliateUserId: resolved.parent.id,
          parentAffiliateCode: resolved.parent.affiliateCode,
        })
      }

      case 'clearParent': {
        await ensureSchema()
        await updateUser(userId, {
          parentAffiliateUserId: null,
          parentAffiliateLockedAt: null,
        })
        return NextResponse.json({ success: true })
      }

      case 'setOverrideRate': {
        await ensureSchema()
        if (overrideRate === null || overrideRate === undefined) {

          await updateUser(userId, { partnerOverrideRate: null })
          return NextResponse.json({
            success: true,
            message: `Override rate reset to default (${Math.round(OVERRIDE_COMMISSION_RATE * 100)}%)`,
          })
        }
        const rate = Number(overrideRate)

        if (isNaN(rate) || rate < 0 || rate > 0.10) {
          return NextResponse.json({ error: 'Override rate must be between 0% and 10%' }, { status: 400 })
        }
        await updateUser(userId, { partnerOverrideRate: rate })
        return NextResponse.json({ success: true, message: `Override rate set to ${(rate * 100).toFixed(2)}%` })
      }

      case 'createCoupon': {
        if (!couponCode || typeof couponCode !== 'string' || couponCode.trim().length < 3) {
          return NextResponse.json({ error: 'Coupon code must be at least 3 characters' }, { status: 400 })
        }
        const discount = Number(couponDiscount)
        if (isNaN(discount) || discount < 0.01 || discount > 0.99) {
          return NextResponse.json({ error: 'Discount must be between 1% and 99%' }, { status: 400 })
        }

        const existing = await isPromoCodeTaken(couponCode.trim().toUpperCase())
        if (existing.taken) {
          const msg = existing.as === 'affiliate'
            ? 'This code is already used by an affiliate.'
            : 'That coupon code already exists.'
          return NextResponse.json({ error: msg }, { status: 400 })
        }
        try {
          const coupon = await createCouponCode({ code: couponCode, discountRate: discount, description: adminNotes || undefined })
          return NextResponse.json({ success: true, coupon })
        } catch (err: any) {
          if (err.message?.includes('unique') || err.message?.includes('duplicate')) {
            return NextResponse.json({ error: 'That coupon code already exists' }, { status: 400 })
          }
          throw err
        }
      }

      case 'deleteCoupon': {
        if (!couponId) return NextResponse.json({ error: 'Coupon ID required' }, { status: 400 })
        await deleteCouponCode(couponId)
        return NextResponse.json({ success: true })
      }

      case 'toggleCoupon': {
        if (!couponId) return NextResponse.json({ error: 'Coupon ID required' }, { status: 400 })
        const couponActive = !!body?.couponActive
        await toggleCouponActive(couponId, couponActive)
        return NextResponse.json({ success: true })
      }

      case 'massUpdateRates': {
        const newCommissionRate = body.massCommissionRate != null ? Number(body.massCommissionRate) : null
        const newDiscountRate = body.massDiscountRate != null ? Number(body.massDiscountRate) : null
        if (newCommissionRate != null && (isNaN(newCommissionRate) || newCommissionRate < 0 || newCommissionRate > 0.5)) {
          return NextResponse.json({ error: 'Commission rate must be between 0% and 50%' }, { status: 400 })
        }
        if (newDiscountRate != null && newDiscountRate !== 0 && (isNaN(newDiscountRate) || newDiscountRate < 0.01 || newDiscountRate > 0.99)) {
          return NextResponse.json({ error: 'Discount rate must be between 1% and 99%, or 0 to reset' }, { status: 400 })
        }
        const allAffiliates = await getAffiliateUsers()
        let updated = 0
        for (const aff of allAffiliates) {
          const updates: Record<string, any> = {}
          if (newCommissionRate != null) updates.affiliateCommissionRate = newCommissionRate
          if (newDiscountRate != null) updates.affiliateDiscountRate = newDiscountRate === 0 ? null : newDiscountRate
          if (Object.keys(updates).length > 0) {
            await updateUser(aff.id, updates)
            updated++
          }
        }
        return NextResponse.json({ success: true, message: `Updated ${updated} affiliates` })
      }

      case 'matchAffiliateDiscountToPromo': {
        if (!ACTIVE_PROMO.live) {
          return NextResponse.json({ error: 'No site promo is currently active to match.' }, { status: 400 })
        }
        const rate = ACTIVE_PROMO.rate
        const res = await sql.query(
          `UPDATE users SET affiliate_discount_rate = $1
             WHERE is_affiliate = true AND affiliate_discount_rate IS NOT NULL`,
          [rate],
        )
        return NextResponse.json({
          success: true,
          rate,
          code: ACTIVE_PROMO.code,
          updated: res.rowCount ?? 0,
          message: `Matched ${res.rowCount ?? 0} affiliates to ${ACTIVE_PROMO.code} (${Math.round(rate * 100)}% off)`,
        })
      }

      case 'approveCommission': {
        await updateCommission(commissionId, { status: 'approved' })
        return NextResponse.json({ success: true })
      }

      case 'payCommission': {
        return NextResponse.json(
          { error: 'Direct commission paid transitions are retired. Settle commissions only through a typed affiliate payout receipt.' },
          { status: 410 },
        )
      }

      case 'processAffiliatePayout': {
        return NextResponse.json(
          { error: 'Legacy affiliate paid transitions are retired. Use the typed Aff Payouts payment-attestation flow.' },
          { status: 410 },
        )
      }

      case 'rejectAffiliatePayout': {
        return NextResponse.json(
          { error: 'Legacy affiliate rejection is retired. Use the state-specific Aff Payouts workflow.' },
          { status: 410 },
        )
      }

      case 'backfillFromStripe': {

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
                console.log("[Backfill/Sub] Set [affiliates/route.ts:487]")
              }
            }

            hasMore = subscriptions.has_more
            if (subscriptions.data.length > 0) {
              startingAfter = subscriptions.data[subscriptions.data.length - 1].id
            }
          }

          console.log(`[Backfill] Pass 1 done: ${results.subscriptionsScanned} subscriptions scanned`)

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
                console.log("[Backfill/Session] Set [affiliates/route.ts:538]")
              }
            }

            hasMore = sessions.has_more
            if (sessions.data.length > 0) {
              startingAfter = sessions.data[sessions.data.length - 1].id
            }
          }

          console.log(`[Backfill] Pass 2 done: ${results.sessionsScanned} checkout sessions scanned`)

          const referredUsers = await getUsersWithReferredBy()
          console.log(`[Backfill] Pass 3: ${referredUsers.length} referred users to process`)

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
                console.log("[Backfill/DB] Commission $ [affiliates/route.ts:581]")
              } catch (err: any) {
                if (err?.code !== '23505') {
                  results.errors.push(`Payment ${payment.id}: ${err.message}`)
                }

              }
            }
          }

          console.log(`[Backfill] Pass 3 done: ${results.paymentsScanned} payments scanned`)
          console.log(`[Backfill] Complete: ${results.commissionsCreated} commissions created, ${results.referredByFixed} referredBy fixed`)
        } catch (err: any) {
          results.errors.push(`Fatal: ${err.message}`)
          console.error('[Backfill] Error:', err)
        }

        return NextResponse.json({ success: true, results })
      }

      default:
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
    }
  } catch (error: any) {
    console.error('Admin affiliates POST error:', error)
    return NextResponse.json({ error: 'Failed to process request' }, { status: 500 })
  }
}
