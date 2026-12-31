import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'

export const dynamic = 'force-dynamic'

const VALID_STATUSES = new Set(['pending', 'completed', 'failed'])

function csvEscape(value: unknown): string {
  if (value == null) return ''

  const str = value instanceof Date
    ? value.toISOString()
    : String(value)

  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`
  }

  return str
}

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
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized - Admin only' }, { status: 403 })
    }

    const status = (request.nextUrl.searchParams.get('status') || 'all').toLowerCase()
    if (status !== 'all' && !VALID_STATUSES.has(status)) {
      return NextResponse.json({ error: 'Invalid status filter' }, { status: 400 })
    }

    const params: string[] = []
    let whereClause = ''
    if (status !== 'all') {
      whereClause = 'WHERE i.status = $1'
      params.push(status)
    }

    const result = await sql.query(
      `
        SELECT
          i.id AS order_id,
          i.created_at AS order_created_at,
          i.updated_at AS order_updated_at,
          i.status AS order_status,
          i.user_id,
          COALESCE(NULLIF(TRIM(CONCAT(u.name, ' ', u.surname)), ''), '') AS user_name,
          u.email AS user_email,
          i.email AS checkout_email,
          i.amount_usd,
          i.product_id,
          i.account_size,
          i.billing_style,
          i.affiliate_code,
          i.platform,
          i.address_in,
          i.polygon_address_in,
          i.txid_out,
          i.value_coin,
          p.id AS payment_id,
          p.status AS payment_status,
          p.payment_type,
          p.amount AS payment_amount_cents,
          p.created_at AS payment_created_at,
          a.id AS account_id,
          a.account_type,
          a.status AS account_status,
          a.provisioning_status,
          a.created_at AS account_created_at
        FROM instasettle_orders i
        LEFT JOIN users u ON u.id = i.user_id
        LEFT JOIN payments p ON p.whop_payment_id = i.id
        LEFT JOIN accounts a ON a.stripe_payment_id = i.id
        ${whereClause}
        ORDER BY i.created_at DESC
      `,
      params
    )

    const header = [
      'Order ID',
      'Order Created At',
      'Order Updated At',
      'Order Status',
      'User ID',
      'User Name',
      'User Email',
      'Checkout Email',
      'Amount USD',
      'Product ID',
      'Account Size',
      'Billing Style',
      'Affiliate Code',
      'Platform',
      'Wallet Address In',
      'Polygon Address In',
      'TXID Out',
      'Value Coin',
      'Payment ID',
      'Payment Status',
      'Payment Type',
      'Payment Amount USD',
      'Payment Created At',
      'Account ID',
      'Account Type',
      'Account Status',
      'Provisioning Status',
      'Account Created At',
    ]

    const rows = result.rows.map((row) => ([
      row.order_id,
      row.order_created_at,
      row.order_updated_at,
      row.order_status,
      row.user_id,
      row.user_name,
      row.user_email,
      row.checkout_email,
      row.amount_usd,
      row.product_id,
      row.account_size,
      row.billing_style,
      row.affiliate_code,
      row.platform,
      row.address_in,
      row.polygon_address_in,
      row.txid_out,
      row.value_coin,
      row.payment_id,
      row.payment_status,
      row.payment_type,
      row.payment_amount_cents != null ? (Number(row.payment_amount_cents) / 100).toFixed(2) : '',
      row.payment_created_at,
      row.account_id,
      row.account_type,
      row.account_status,
      row.provisioning_status,
      row.account_created_at,
    ]))

    const csv = [
      header.join(','),
      ...rows.map((row) => row.map(csvEscape).join(',')),
    ].join('\n')

    const date = new Date().toISOString().split('T')[0]
    const filename = status === 'all'
      ? `instasettle-orders-${date}.csv`
      : `instasettle-orders-${status}-${date}.csv`

    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error: any) {
    console.error('[Admin InstaSettle CSV] Error:', error)
    return NextResponse.json({ error: 'Failed to export InstaSettle orders' }, { status: 500 })
  }
}
