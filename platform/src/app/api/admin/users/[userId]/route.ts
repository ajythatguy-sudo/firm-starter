import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { redactAdminUserSecrets } from '@/lib/admin-secret-egress'
import {
  getUserById,
  getAccountsByUserId,
  getAccountStatistics,
  getTradesByVolAccountId,
  getWealthchartsFillsByExternalAccountId,
  getLatestWealthchartsSnapshot,
  getPayoutRequestsByUserId,
  getPaymentsByUserId,
  getCommissionsByAffiliateId,
  getReferralsByAffiliateId,
} from '@/lib/db'
import { wealthchartsFillsToDisplayRows } from '@/lib/wealthcharts-trade-normalize'
import * as volumetrica from '@/lib/volumetrica'
import { cache, CACHE_TTL } from '@/lib/cache'

export const dynamic = 'force-dynamic'

async function enrichAccountWithWcData(acc: any): Promise<any> {
  try {
    const snap = await getLatestWealthchartsSnapshot(acc.externalAccountId)
    if (snap) {
      return {
        ...acc,
        balance: snap.balance ?? acc.accountSize,
        equity: snap.equity ?? snap.balance ?? acc.accountSize,
        initialBalance: acc.accountSize,
        volStatus: snap.wcStatus || undefined,
      }
    }
  } catch {

  }
  return {
    ...acc,
    balance: acc.accountSize,
    equity: acc.accountSize,
    initialBalance: acc.accountSize,
  }
}

async function enrichAccountWithVolData(acc: any): Promise<any> {
  if (!acc.volumetricaAccountId) return acc

  const cacheKey = `admin_vol:${acc.volumetricaAccountId}`
  const cached = await cache.get<any>(cacheKey)
  if (cached) {
    return { ...acc, ...cached }
  }

  try {
    const volResult = await volumetrica.getAccount(acc.volumetricaAccountId)
    if (volResult.success && volResult.data) {
      const vol = volResult.data
      const enriched = {
        balance: vol.balance ?? acc.accountSize,
        equity: vol.equity ?? vol.balance ?? acc.accountSize,
        initialBalance: vol.initialBalance ?? acc.accountSize,
        volStatus: volumetrica.getStatusLabel(vol.status),
      }
      await cache.set(cacheKey, enriched, CACHE_TTL.ACCOUNT_DATA || 30000)
      return { ...acc, ...enriched }
    }
  } catch {

  }

  return {
    ...acc,
    balance: acc.accountSize,
    equity: acc.accountSize,
    initialBalance: acc.accountSize,
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const { userId } = await params
    const user = await getUserById(userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const [rawAccounts, payouts, payments] = await Promise.all([
      getAccountsByUserId(userId),
      getPayoutRequestsByUserId(userId),
      getPaymentsByUserId(userId),
    ])

    const accounts = await Promise.all(
      rawAccounts.map(async (acc) => {
        const wcExternalId =
          acc.provider === 'wealthcharts' && acc.externalAccountId ? acc.externalAccountId : null
        const enriched = wcExternalId
          ? await enrichAccountWithWcData(acc)
          : await enrichAccountWithVolData(acc)
        const [statistics, trades] = await Promise.all([
          getAccountStatistics(acc.id),
          wcExternalId
            ? getWealthchartsFillsByExternalAccountId(wcExternalId, 50)
                .then(fills => wealthchartsFillsToDisplayRows(fills))
                .catch(() => [])
            : getTradesByVolAccountId(acc.volumetricaAccountId, 50),
        ])

        return {
          account: {
            id: enriched.id,
            volumetricaAccountId: enriched.volumetricaAccountId,
            accountType: enriched.accountType,
            accountSize: enriched.accountSize,
            status: enriched.volStatus || enriched.status,
            balance: enriched.balance,
            equity: enriched.equity,
            initialBalance: enriched.initialBalance,
            billingStyle: enriched.billingStyle,

            splitBasisAt: enriched.splitBasisAt ?? null,
            createdAt: enriched.createdAt,
          },
          statistics,
          trades,
        }
      })
    )

    let affiliate = null
    if (user.affiliateCode) {
      const {
        getPaymentsForReferredUsers,
        getAffiliateClickStats,
        getAffiliateAvailableBalance,
        getAffiliatePayoutsByUserId,
      } = await import('@/lib/db')

      const [referrals, commissions, referredPayments, clickStats, availableBalance, payoutHistory] = await Promise.all([
        getReferralsByAffiliateId(userId),
        getCommissionsByAffiliateId(userId),
        getPaymentsForReferredUsers(user.affiliateCode),
        getAffiliateClickStats(user.affiliateCode, 30),
        getAffiliateAvailableBalance(userId),
        getAffiliatePayoutsByUserId(userId),
      ])

      const commissionRate = user.affiliateCommissionRate || 0.15

      const totalEarningsCents = commissions.reduce((sum, c) => sum + (c.amount || 0), 0)
      const pendingEarningsCents = commissions
        .filter(c => c.status === 'pending' || c.status === 'approved')
        .reduce((sum, c) => sum + (c.amount || 0), 0)
      const paidEarningsCents = commissions
        .filter(c => c.status === 'paid')
        .reduce((sum, c) => sum + (c.amount || 0), 0)
      const totalRevenueCents = referredPayments.reduce((sum, p) => sum + (p.amount || 0), 0)
      const totalSales = referredPayments.length
      const conversionRate = clickStats.clicksTotal > 0
        ? Math.round((totalSales / clickStats.clicksTotal) * 10000) / 100
        : 0

      const formatType = (t: string) => {
        const map: Record<string, string> = {
          standard_25k: '25K Evaluation', standard_50k: '50K Evaluation', standard_100k: '100K Evaluation', standard_150k: '150K Evaluation',
          activation_50k: '50K Activation', activation_100k: '100K Activation', activation_150k: '150K Activation',
          instant_funded_25k: '25K Instant Funded', instant_funded_50k: '50K Instant Funded', instant_funded_100k: '100K Instant Funded', instant_funded_150k: '150K Instant Funded',
          activation_fee: 'Activation Fee',
        }
        return map[t] || t.replace(/_/g, ' ')
      }
      const byType: Record<string, { type: string; label: string; count: number; revenueCents: number }> = {}
      for (const p of referredPayments) {
        if (!p.paymentType) continue
        if (!byType[p.paymentType]) {
          byType[p.paymentType] = { type: p.paymentType, label: formatType(p.paymentType), count: 0, revenueCents: 0 }
        }
        byType[p.paymentType].count += 1
        byType[p.paymentType].revenueCents += p.amount || 0
      }
      const salesTypeBreakdown = Object.values(byType).sort((a, b) => b.revenueCents - a.revenueCents)

      const referredSummary = referrals.slice(0, 50).map(u => {
        const userPays = referredPayments.filter(p => p.userId === u.id)
        const spentCents = userPays.reduce((sum, p) => sum + (p.amount || 0), 0)
        return {
          id: u.id,
          name: `${u.name} ${u.surname}`.trim(),
          email: u.email,
          signedUp: u.createdAt,
          purchases: userPays.length,
          spentCents,
          products: userPays.filter(p => p.paymentType).map(p => formatType(p.paymentType)),
        }
      }).sort((a, b) => b.spentCents - a.spentCents)

      affiliate = {
        code: user.affiliateCode,
        commissionRate,

        totalReferrals: referrals.length,
        activeReferrals: referredSummary.filter(r => r.purchases > 0).length,
        totalSales,
        clicksRecent: clickStats.clicks,
        clicksTotal: clickStats.clicksTotal,
        conversionRate,

        totalEarningsCents,
        pendingEarningsCents,
        paidEarningsCents,
        totalRevenueCents,
        availableBalanceCents: availableBalance,

        totalEarnings: totalEarningsCents / 100,

        salesTypeBreakdown,
        referredUsers: referredSummary,
        payoutHistory: payoutHistory.slice(0, 20),
      }
    }

    const safeUser = redactAdminUserSecrets(user as unknown as Record<string, unknown>)

    return NextResponse.json({
      user: safeUser,
      accounts,
      payouts,
      payments,
      affiliate,
    })
  } catch (error: any) {
    console.error('[Admin User Detail] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch user details' }, { status: 500 })
  }
}
