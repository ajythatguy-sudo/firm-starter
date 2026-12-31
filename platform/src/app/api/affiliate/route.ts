import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById, updateUser, generateAffiliateCode, getCommissionsEnriched, getUsersReferredBy, isPromoCodeTaken, getAffiliatePayoutsByUserId, getAffiliateAvailableBalance, getPaymentsForReferredUsers, getAffiliateClickStats, getAffiliateCreditSpendableBalance, getSubAffiliates, resolveParentAffiliateLink } from '@/lib/db'
import { DEFAULT_COMMISSION_RATE, SIGNUP_DEFAULT_COMMISSION_RATE, OVERRIDE_COMMISSION_RATE } from '@/lib/accountRules'
import { ACTIVE_PROMO, isFreeAccountCoupon, isRestrictedDiscountCoupon, walletDiscountedPrice, walletPromoRateForTier } from '@/lib/promo'
import { createAffiliatePromoCode } from '@/lib/whop'
import { getOneTimePrice, ACTIVATION_FEE_USD } from '@/lib/crypto-payments'

const CREDIT_ELIGIBLE_SKUS: Array<{ accountSize: string; billingStyle: 'standard' | 'activation' }> = [
  { accountSize: '25k', billingStyle: 'standard' },
  { accountSize: '50k', billingStyle: 'standard' },
  { accountSize: '100k', billingStyle: 'standard' },
  { accountSize: '150k', billingStyle: 'standard' },

  { accountSize: '50k', billingStyle: 'activation' },
  { accountSize: '100k', billingStyle: 'activation' },
  { accountSize: '150k', billingStyle: 'activation' },
]

export const dynamic = 'force-dynamic'

function formatProductType(type: string): string {
  const map: Record<string, string> = {
    standard_50k: '50K Evaluation',
    standard_100k: '100K Evaluation',
    standard_150k: '150K Evaluation',
    activation_50k: '50K Activation',
    activation_100k: '100K Activation',
    activation_150k: '150K Activation',
    instant_funded_50k: '50K Instant Funded',
    instant_funded_100k: '100K Instant Funded',
    instant_funded_150k: '150K Instant Funded',
    activation_fee: 'Activation Fee',
    evaluation_renewal: 'Renewal',
    subscription_renewal: 'Subscription',
  }
  return map[type] || type.replace(/_/g, ' ')
}

export async function GET(request: NextRequest) {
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

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.isAffiliate && user.affiliateCode) {
      const commissionRate = user.affiliateCommissionRate || DEFAULT_COMMISSION_RATE

      const [commissions, referred, payoutHistory, availableBalance, referredPayments, clickStats, creditSpendableBalance] = await Promise.all([
        getCommissionsEnriched(user.id),
        getUsersReferredBy(user.affiliateCode),
        getAffiliatePayoutsByUserId(user.id),
        getAffiliateAvailableBalance(user.id),
        getPaymentsForReferredUsers(user.affiliateCode),
        getAffiliateClickStats(user.affiliateCode, 30),

        getAffiliateCreditSpendableBalance(user.id),
      ])

      const creditEligibleSkus = CREDIT_ELIGIBLE_SKUS.map(sku => {

        const fullPriceUsd = getOneTimePrice(sku.accountSize, sku.billingStyle,   false)
        const priceUsd = walletDiscountedPrice(fullPriceUsd, { accountStyle: 'track', billingStyle: sku.billingStyle })
        const priceCents = Math.round(priceUsd * 100)
        const promoRate = walletPromoRateForTier({ accountStyle: 'track', billingStyle: sku.billingStyle })
        return {
          accountSize: sku.accountSize,
          billingStyle: sku.billingStyle,
          priceUsd,
          priceCents,
          fullPriceUsd,
          promoRate,
          affordable: priceCents <= creditSpendableBalance,

          ...(sku.billingStyle === 'activation'
            ? { deferredActivationFeeUsd: ACTIVATION_FEE_USD }
            : {}),
        }
      })

      const directCommissions = commissions.filter(c => c.commissionType !== 'override')
      const referredUsers = referred
        .map(u => {
          const userPayments = referredPayments.filter(p => p.userId === u.id)
          const totalSpent = userPayments.reduce((sum, p) => sum + p.amount, 0)
          const creditedCut = directCommissions
            .filter(c => c.referredUserId === u.id)
            .reduce((sum, c) => sum + c.amount, 0)
          const products = userPayments
            .filter(p => p.paymentType)
            .map(p => formatProductType(p.paymentType))
          return {
            id: u.id,
            name: `${u.name} ${u.surname}`,
            email: u.email.replace(/(.{2})(.*)(@.*)/, '$1***$3'),
            signedUp: u.createdAt,
            hasPurchased: userPayments.length > 0,
            purchases: userPayments.length,
            allProducts: products,
            revenueGenerated: totalSpent || undefined,
            commissionAmount: creditedCut || undefined,
          }
        })
        .sort((a, b) => new Date(b.signedUp).getTime() - new Date(a.signedUp).getTime())

      const activeReferrals = referredUsers.filter(u => u.hasPurchased).length
      const totalRevenue = referredPayments.reduce((sum, p) => sum + p.amount, 0)

      const totalCut = directCommissions.reduce((sum, c) => sum + c.amount, 0)

      const pendingEarnings = commissions.filter(c => c.status === 'pending' && c.commissionType !== 'override').reduce((sum, c) => sum + c.amount, 0)
      const paidEarnings = commissions.filter(c => c.status === 'paid' && c.commissionType !== 'override').reduce((sum, c) => sum + c.amount, 0)

      const salesByType: Record<string, { count: number; revenue: number; label: string }> = {}
      for (const p of referredPayments) {
        if (!p.paymentType) continue
        const key = p.paymentType
        if (!salesByType[key]) {
          salesByType[key] = { count: 0, revenue: 0, label: formatProductType(key) }
        }
        salesByType[key].count += 1
        salesByType[key].revenue += p.amount
      }
      const salesTypeBreakdown = Object.entries(salesByType)
        .map(([type, v]) => ({ type, label: v.label, count: v.count, revenue: v.revenue }))
        .sort((a, b) => b.revenue - a.revenue)

      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'
      const referralLink = `${baseUrl}/register?ref=${user.affiliateCode}`
      const trackingLink = `${baseUrl}/?ref=${user.affiliateCode}&utm_source=affiliate&utm_medium=referral&utm_campaign=${user.affiliateCode}`

      let partner: {
        enabled: true
        overrideRate: number
        recruitmentLink: string
        overrideEarningsPending: number
        overrideEarningsPaid: number

        subAffiliates: Array<{ key: string; name: string; joinedAt: string }>
      } | undefined = undefined
      if (user.partnerProgramEnabled) {
        const subs = await getSubAffiliates(user.id)
        const overrideCommissions = commissions.filter(c => c.commissionType === 'override')
        const overrideEarningsPending = overrideCommissions
          .filter(c => c.status === 'pending' || c.status === 'approved')
          .reduce((sum, c) => sum + c.amount, 0)
        const overrideEarningsPaid = overrideCommissions
          .filter(c => c.status === 'paid')
          .reduce((sum, c) => sum + c.amount, 0)
        partner = {
          enabled: true,
          overrideRate: user.partnerOverrideRate ?? OVERRIDE_COMMISSION_RATE,
          recruitmentLink: `${baseUrl}/dashboard/affiliate?sponsor=${user.affiliateCode}`,
          overrideEarningsPending,
          overrideEarningsPaid,
          subAffiliates: subs.map((s, i) => ({
            key: String(i),
            name: s.name,
            joinedAt: s.parentAffiliateLockedAt || s.createdAt,
          })),
        }
      }

      const totalSales = referredPayments.length
      const conversionRate = clickStats.clicksTotal > 0
        ? Math.round((totalSales / clickStats.clicksTotal) * 10000) / 100
        : 0

      return NextResponse.json({
        isAffiliate: true,
        affiliateCode: user.affiliateCode,
        commissionRate,
        referralLink,
        trackingLink,
        payoutEmail: user.affiliatePayoutEmail || user.email,
        availableBalance,

        creditSpendableBalanceCents: creditSpendableBalance,
        creditEligibleSkus,
        stats: {
          totalReferrals: referredUsers.length,
          activeReferrals,
          totalRevenue,
          totalCut,
          pendingEarnings,
          paidEarnings,

          clicksRecent: clickStats.clicks,
          clicksTotal: clickStats.clicksTotal,
          totalSales,
          conversionRate,
        },
        salesTypeBreakdown,

        commissions: commissions.filter(c => c.commissionType !== 'override').slice(0, 100),
        referredUsers: referredUsers.slice(0, 100),
        payoutHistory,

        partnerProgramEnabled: !!user.partnerProgramEnabled,
        partner,
      })
    }

    return NextResponse.json({
      isAffiliate: false,
      affiliateCode: null,
    })
  } catch (error: any) {
    console.error('Affiliate GET error:', error)
    return NextResponse.json({ error: 'Failed to get affiliate data' }, { status: 500 })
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

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (user.isAffiliate) {
      return NextResponse.json({ error: 'Already an affiliate' }, { status: 400 })
    }

    let affiliateCode: string

    let sponsorCode: string | undefined
    try {
      const body = await request.json().catch(() => ({}))
      sponsorCode = typeof body.sponsorCode === 'string' ? body.sponsorCode.trim() : undefined
      const customCode = body.customCode?.trim().toUpperCase()

      if (customCode) {

        const codeRegex = /^[A-Z0-9_]{3,20}$/
        if (!codeRegex.test(customCode)) {
          return NextResponse.json({
            error: 'Invalid code format. Use 3-20 characters (letters, numbers, underscores only)'
          }, { status: 400 })
        }

        const existing = await isPromoCodeTaken(customCode)
        if (existing.taken) {
          const msg = existing.as === 'coupon'
            ? 'This code is already used as a sitewide coupon. Please choose another.'
            : 'This affiliate code is already taken. Please choose another.'
          return NextResponse.json({ error: msg }, { status: 400 })
        }

        if (
          isFreeAccountCoupon(customCode) ||
          isRestrictedDiscountCoupon(customCode) ||
          customCode === ACTIVE_PROMO.code.toUpperCase()
        ) {
          return NextResponse.json({
            error: 'This code is reserved. Please choose another.'
          }, { status: 400 })
        }

        affiliateCode = customCode
      } else {

        affiliateCode = generateAffiliateCode(user.name)
      }
    } catch {

      affiliateCode = generateAffiliateCode(user.name)
    }

    const updated = await updateUser(user.id, {
      isAffiliate: true,
      affiliateCode,
      affiliateCommissionRate: SIGNUP_DEFAULT_COMMISSION_RATE,
    })
    if (!updated || updated.affiliateCode?.toUpperCase() !== affiliateCode.toUpperCase()) {
      return NextResponse.json(
        { error: 'This affiliate code is already taken. Please choose another.' },
        { status: 409 },
      )
    }

    if (sponsorCode) {
      try {
        await ensureSchema()
        const resolved = await resolveParentAffiliateLink(user.id, sponsorCode, { requireEnrolled: true })
        if (resolved.ok) {
          await updateUser(user.id, {
            parentAffiliateUserId: resolved.parent.id,
            parentAffiliateLockedAt: new Date().toISOString(),
          })
        } else {
          console.log(`[Affiliate] sponsor link skipped for ${affiliateCode}: ${resolved.error}`)
        }
      } catch (linkErr) {
        console.error('[Affiliate] sponsor link failed (non-fatal):', linkErr)
      }
    }

    try {
      await createAffiliatePromoCode(affiliateCode)
      console.log(`[Affiliate] Whop promo codes created for ${affiliateCode}`)
    } catch (promoErr) {
      console.error(`[Affiliate] Failed to create Whop promo codes for ${affiliateCode}:`, promoErr)
    }

    return NextResponse.json({
      success: true,
      affiliateCode,
      commissionRate: SIGNUP_DEFAULT_COMMISSION_RATE,
      referralLink: `${process.env.NEXT_PUBLIC_APP_URL}/register?ref=${affiliateCode}`,
    })
  } catch (error: any) {
    console.error('Affiliate POST error:', error)
    return NextResponse.json({ error: 'Failed to create affiliate' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (!user.isAffiliate) {
      return NextResponse.json({ error: 'Not an affiliate' }, { status: 400 })
    }

    const { payoutEmail } = await request.json()

    if (!payoutEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payoutEmail)) {
      return NextResponse.json({ error: 'Valid email required' }, { status: 400 })
    }

    await updateUser(user.id, { affiliatePayoutEmail: payoutEmail })

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('Affiliate PUT error:', error)
    return NextResponse.json({ error: 'Failed to update payout settings' }, { status: 500 })
  }
}
