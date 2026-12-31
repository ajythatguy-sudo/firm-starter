import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

function normSize(raw: string | null): number {
  const s = String(raw || '').toLowerCase().replace(/[^0-9k]/g, '')
  if (s.endsWith('k')) return parseInt(s) * 1000
  const n = parseInt(s)
  return Number.isFinite(n) ? n : 0
}

function brandOf(style: string | null, billing: string | null): 'Gas' | 'Electric' | 'Diesel' | 'Other' {
  const st = (style || 'track').toLowerCase()
  if (st === 'track') return 'Gas'
  if (st === 'street') return (billing || '').toLowerCase() === 'instant' ? 'Diesel' : 'Electric'
  return 'Other'
}

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const daysRaw = Number(request.nextUrl.searchParams.get('days'))
  const days = Number.isFinite(daysRaw) && daysRaw > 0 && daysRaw <= 365 ? Math.floor(daysRaw) : 30

  const { rows } = await sql.query(
    `WITH paid_orders AS (
       SELECT account_style, account_size, billing_style, cart_items_json
         FROM instasettle_orders
        WHERE COALESCE(status, '') NOT IN ('refunded', 'chargeback', 'failed', 'cancelled')
          AND (authnet_trans_id IS NOT NULL OR status = 'completed')
          AND COALESCE(product_id, '') NOT LIKE 'activation_fee:%'
          AND COALESCE(billing_style, '') <> 'activation_fee'
          AND created_at > NOW() - ($1 || ' days')::interval
     ), units AS (
       SELECT
         COALESCE(
           NULLIF(item ->> 'accountStyle', ''),
           CASE
             WHEN COALESCE(NULLIF(item ->> 'billingStyle', ''), o.billing_style) = 'instant' THEN 'street'
             ELSE o.account_style
           END,
           'track'
         ) AS account_style,
         COALESCE(NULLIF(item ->> 'accountSize', ''), o.account_size) AS account_size,
         COALESCE(NULLIF(item ->> 'billingStyle', ''), o.billing_style) AS billing_style
       FROM paid_orders o
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE
           WHEN jsonb_typeof(o.cart_items_json) = 'array'
             AND jsonb_array_length(o.cart_items_json) > 0
             THEN o.cart_items_json
           ELSE jsonb_build_array(jsonb_build_object(
             'accountSize', o.account_size,
             'billingStyle', o.billing_style,
             'accountStyle', o.account_style
           ))
         END
       ) AS item
     )
     SELECT account_style, account_size, billing_style, COUNT(*)::int AS units
       FROM units
      WHERE account_size IS NOT NULL
      GROUP BY account_style, account_size, billing_style`,
    [String(days)],
  )

  const SIZES = [25000, 50000, 100000, 150000]
  const BRANDS = ['Gas', 'Electric', 'Diesel'] as const
  const grid: Record<string, Record<number, { units: number }>> = {}
  for (const b of BRANDS) { grid[b] = {}; for (const s of SIZES) grid[b][s] = { units: 0 } }
  const brandTotals: Record<string, { units: number }> = {}
  for (const b of BRANDS) brandTotals[b] = { units: 0 }
  let totalUnits = 0

  for (const r of rows) {
    const brand = brandOf(r.account_style, r.billing_style)
    if (brand === 'Other') continue
    const size = normSize(r.account_size)
    if (!SIZES.includes(size)) continue
    const units = Number(r.units)
    grid[brand][size].units += units
    brandTotals[brand].units += units
    totalUnits += units
  }

  return NextResponse.json({
    days,
    sizes: SIZES,
    brands: BRANDS,
    grid,
    brandTotals,
    totals: { units: totalUnits },
  })
}
