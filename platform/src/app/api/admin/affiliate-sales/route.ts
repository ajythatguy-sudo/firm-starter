import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { sql } from '@vercel/postgres'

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

    const user = await getUserById(payload.userId)

    if (!user || (!user.isAdmin && !user.isAffiliateAdmin)) {
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const result = await sql`
      SELECT
        ac.id as commission_id,
        ac.created_at as commission_date,
        ac.amount as commission_amount,
        ac.status as commission_status,
        ac.paid_at,
        affiliate.id as affiliate_id,
        affiliate.email as affiliate_email,
        affiliate.name as affiliate_name,
        affiliate.surname as affiliate_surname,
        affiliate.affiliate_code,
        referred.id as referred_user_id,
        referred.email as referred_user_email,
        referred.name as referred_user_name,
        referred.surname as referred_user_surname,
        p.id as payment_id,
        p.amount as payment_amount,
        p.payment_type as product_type,
        p.created_at as payment_date,
        p.stripe_payment_intent_id,
        p.stripe_subscription_id,
        p.whop_payment_id,
        p.whop_membership_id
      FROM commissions ac
      LEFT JOIN users affiliate ON ac.affiliate_user_id = affiliate.id
      LEFT JOIN users referred ON ac.referred_user_id = referred.id
      LEFT JOIN payments p ON ac.payment_id = p.id
      ORDER BY ac.created_at DESC
    `

    const rows = result.rows
    if (rows.length === 0) {
      return new NextResponse('No affiliate sales data available', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename="affiliate-sales.csv"',
        },
      })
    }

    const headers = [
      'Commission ID',
      'Commission Date',
      'Commission Amount',
      'Commission Status',
      'Paid Date',
      'Affiliate ID',
      'Affiliate Email',
      'Affiliate Name',
      'Affiliate Code',
      'Referred User ID',
      'Referred User Email',
      'Referred User Name',
      'Payment ID',
      'Payment Amount',
      'Product Type',
      'Payment Date',
      'Stripe Payment Intent',
      'Stripe Subscription',
      'Whop Payment ID',
      'Whop Membership ID',
    ]

    const csvRows = rows.map(row => [
      row.commission_id || '',
      row.commission_date ? new Date(row.commission_date).toISOString() : '',
      row.commission_amount ? (row.commission_amount / 100).toFixed(2) : '0.00',
      row.commission_status || '',
      row.paid_at ? new Date(row.paid_at).toISOString() : '',
      row.affiliate_id || '',
      row.affiliate_email || '',
      `${row.affiliate_name || ''} ${row.affiliate_surname || ''}`.trim(),
      row.affiliate_code || '',
      row.referred_user_id || '',
      row.referred_user_email || '',
      `${row.referred_user_name || ''} ${row.referred_user_surname || ''}`.trim(),
      row.payment_id || '',
      row.payment_amount ? (row.payment_amount / 100).toFixed(2) : '0.00',
      row.product_type || '',
      row.payment_date ? new Date(row.payment_date).toISOString() : '',
      row.stripe_payment_intent_id || '',
      row.stripe_subscription_id || '',
      row.whop_payment_id || '',
      row.whop_membership_id || '',
    ])

    const csvContent = [
      headers.join(','),
      ...csvRows.map(row =>
        row.map(cell => {

          const cellStr = String(cell)
          if (cellStr.includes(',') || cellStr.includes('"') || cellStr.includes('\n')) {
            return `"${cellStr.replace(/"/g, '""')}"`
          }
          return cellStr
        }).join(',')
      )
    ].join('\n')

    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="affiliate-sales-${new Date().toISOString().split('T')[0]}.csv"`,
      },
    })

  } catch (error: any) {
    console.error('[Admin] Affiliate sales export error:', error)
    return NextResponse.json({
      error: error.message || 'Failed to export affiliate sales'
    }, { status: 500 })
  }
}
