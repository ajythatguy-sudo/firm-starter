import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getPayoutProximity, getRecentlyPaidPayouts } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const goal = searchParams.get('goal') || undefined
    const limit = parseInt(searchParams.get('limit') || '1000')

    if (goal === 'recently_paid') {
      const days = Math.min(60, Math.max(1, parseInt(searchParams.get('days') || '7')))
      const paid = await getRecentlyPaidPayouts(days)
      const items = paid.map((r: any) => ({
        payoutId: r.id,
        accountId: r.account_id,
        email: r.email || '',
        name: r.name || '',
        accountType: r.account_type || '',
        accountSize: Number(r.account_size || 0),
        amount: Number(r.amount || 0),
        status: r.status,
        provider: r.provider || null,
        tradingDays: Number(r.trading_days || 0),
        winningDays: Number(r.winning_days || 0),
        kycStatus: r.kyc_status || null,
        rejectionReason: r.rejection_reason || null,
        paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : null,
        reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
      }))
      const totalAmount = items.reduce((s, i) => s + (i.status === 'paid' ? i.amount : 0), 0)
      return NextResponse.json({
        items,
        total: items.length,
        windowDays: days,
        counts: {
          paid: items.filter(i => i.status === 'paid').length,
          approved: items.filter(i => i.status === 'approved').length,
          totalPaidAmount: totalAmount,
        },
      })
    }

    const rows = await getPayoutProximity({ goal, limit })

    const items = rows.map((r: any) => ({
      accountId: r.account_id,
      email: r.email,
      name: r.name || '',
      accountType: r.account_type,
      accountSize: Number(r.account_size),
      volAccountId: r.vol_account_id,
      goal: r.goal,
      tradingDays: Number(r.trading_days),
      winningDays: Number(r.winning_days),
      cycleProfit: Number(r.cycle_profit_cents) / 100,
      profitTarget: Number(r.profit_target_cents) / 100,
      daysToGo: r.days_to_go == null ? null : Number(r.days_to_go),
      amountToGo: r.amount_to_go_cents == null ? null : Number(r.amount_to_go_cents) / 100,
      pace: r.pace == null ? null : Number(r.pace),
      estEligibleDate: r.est_eligible_date
        ? (typeof r.est_eligible_date === 'string'
            ? r.est_eligible_date.slice(0, 10)
            : new Date(r.est_eligible_date).toISOString().slice(0, 10))
        : null,
      eligibleNow: !!r.eligible_now,
      kycStatus: r.kyc_status || null,
      flags: Array.isArray(r.flags) ? r.flags : (() => { try { return JSON.parse(r.flags || '[]') } catch { return [] } })(),
      countSource: r.count_source,
      computedAt: r.computed_at
        ? (typeof r.computed_at === 'string' ? r.computed_at : new Date(r.computed_at).toISOString())
        : null,
    }))

    const lastComputed = items.reduce<string | null>((acc, it) => {
      if (!it.computedAt) return acc
      return !acc || it.computedAt > acc ? it.computedAt : acc
    }, null)

    return NextResponse.json({
      items,
      total: items.length,
      lastComputed,
      counts: {
        funded: items.filter(i => i.goal === 'funded_payout').length,
        eval: items.filter(i => i.goal === 'eval_pass').length,
        eligibleNow: items.filter(i => i.eligibleNow).length,
        eligibleAndKyc: items.filter(i => i.eligibleNow && i.kycStatus === 'approved').length,
        readyKycPending: items.filter(i => i.eligibleNow && i.kycStatus !== 'approved').length,
      },
    })
  } catch (error: any) {
    console.error('[admin/payout-proximity] error:', error?.message)
    return NextResponse.json({ error: 'Failed to load payout proximity' }, { status: 500 })
  }
}
