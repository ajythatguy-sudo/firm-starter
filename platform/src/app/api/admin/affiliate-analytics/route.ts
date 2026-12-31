import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAffiliateAnalytics, type AffiliateAnalyticsRow } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

  const admin = await getUserById(payload.userId)

  if (!admin?.isAdmin) {
    const scoped = admin?.isAffiliateAdmin && (admin?.affiliateAdminPerms as any)?.view_overview !== false
    if (!scoped) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  }

  const permsBlob: any = admin?.affiliateAdminPerms || {}
  const networkScoped = !admin?.isAdmin && (permsBlob.role === 'head' || permsBlob.scope === 'network')
  const sponsorCode = networkScoped ? (admin as any)?.affiliateCode || '__none__' : undefined

  try {

    const fromRaw = request.nextUrl.searchParams.get('from')
    const toRaw = request.nextUrl.searchParams.get('to')
    let range: { fromIso: string; toIso: string } | undefined
    if (fromRaw && toRaw) {
      const f = new Date(fromRaw), t = new Date(toRaw)
      if (!isNaN(f.getTime()) && !isNaN(t.getTime()) && f <= t) {

        t.setHours(23, 59, 59, 999)
        range = { fromIso: f.toISOString(), toIso: t.toISOString() }
      }
    }
    const data = await getAffiliateAnalytics(range, sponsorCode ? { sponsorCode } : undefined)
    const format = request.nextUrl.searchParams.get('format')
    if (format === 'csv') {
      const csv = toCsv(data.affiliates)
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="affiliate-analytics-${new Date().toISOString().slice(0, 10)}.csv"`,
        },
      })
    }
    return NextResponse.json(data)
  } catch (err: any) {
    console.error('[admin/affiliate-analytics]', err)
    return NextResponse.json({ error: err?.message || 'Failed to load analytics' }, { status: 500 })
  }
}

function csvField(v: unknown): string {
  if (v === null || v === undefined) return ''
  const s = String(v)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function toCsv(rows: AffiliateAnalyticsRow[]): string {
  const headers = [
    'email', 'name', 'code', 'joined_at', 'commission_rate', 'discount_rate',
    'clicks_24h', 'clicks_7d', 'clicks_30d', 'clicks_90d', 'clicks_total',
    'first_click_at', 'last_click_at', 'days_since_last_click', 'active_last_7d',
    'top_utm_source', 'top_landing_path',
    'signups', 'signups_via_utm', 'paid_customers', 'repeat_customers',
    'sales', 'refunded_sales', 'refund_rate_pct',
    'revenue_usd', 'refunded_revenue_usd', 'aov_usd',
    'rpc_usd', 'epc_usd',
    'click_to_signup_pct', 'signup_to_sale_pct', 'click_to_sale_pct', 'repeat_purchase_rate_pct',
    'commission_earned_usd', 'commission_pending_usd', 'commission_paid_usd',
  ]
  const lines = [headers.join(',')]
  for (const r of rows) {
    lines.push([
      r.email, r.name, r.affiliateCode, r.joinedAt instanceof Date ? r.joinedAt.toISOString() : r.joinedAt,
      r.commissionRate, r.discountRate,
      r.clicks24h, r.clicks7d, r.clicks30d, r.clicks90d, r.clicksTotal,
      r.firstClickAt, r.lastClickAt, r.daysSinceLastClick, r.activeLast7d,
      r.topUtmSource?.value ?? '', r.topLandingPath?.value ?? '',
      r.signups, r.signupsViaUtm, r.paidCustomers, r.repeatCustomers,
      r.sales, r.refundedSales, r.refundRate,
      (r.revenueCents / 100).toFixed(2),
      (r.refundedRevenueCents / 100).toFixed(2),
      (r.aovCents / 100).toFixed(2),
      (r.rpcCents / 100).toFixed(4),
      (r.epcCents / 100).toFixed(4),
      r.clickToSignupPct, r.signupToSalePct, r.clickToSalePct, r.repeatPurchaseRatePct,
      (r.commissionEarnedCents / 100).toFixed(2),
      (r.commissionPendingCents / 100).toFixed(2),
      (r.commissionPaidCents / 100).toFixed(2),
    ].map(csvField).join(','))
  }
  return lines.join('\n')
}
