import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getCheckoutVisits } from '@/lib/db'
import { cachedAsync } from '@/lib/admin-cache'

export const dynamic = 'force-dynamic'

function csvEscape(val: any): string {
  if (val == null) return ''
  const s = String(val)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function toCsv(visits: Awaited<ReturnType<typeof getCheckoutVisits>>): string {
  const header = [
    'Email', 'Name', 'Account Size', 'Billing Style', 'Payment Method',
    'Visits', 'Last Visited',
    'Purchased', 'Orders', 'Total Spent (USD)', 'First Purchase',
  ]
  const rows = visits.map(v => [
    v.email,
    v.name || '',
    v.accountSize || '',
    v.billingStyle || '',
    v.paymentMethod || '',
    v.visitCount,
    v.lastVisitedAt,
    v.purchased ? 'Yes' : 'No',
    v.ordersCount,
    v.totalSpentUsd.toFixed(2),
    v.firstPurchaseAt || '',
  ])
  return [header, ...rows].map(r => r.map(csvEscape).join(',')).join('\n')
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const visits = await cachedAsync('admin-checkout-visits', 300_000, () => getCheckoutVisits())
    const format = request.nextUrl.searchParams.get('format')

    if (format === 'csv') {
      const csv = toCsv(visits)
      const filename = `checkout-visits-${new Date().toISOString().slice(0, 10)}.csv`
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
        },
      })
    }

    return NextResponse.json({ visits })
  } catch (error) {
    console.error('[Admin CheckoutVisits] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
