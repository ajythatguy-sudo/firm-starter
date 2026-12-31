import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

type Row = {
  amount: number
  created_at: string
  account_type: string | null
  account_size: number | null
  account_style: string | null
  billing_style: string | null
  provider: string | null
}

function lineName(style: string | null, billing: string | null): string {
  if (style === 'track') return 'Gas'
  if (style === 'street') return billing === 'instant' ? 'Diesel' : 'Electric'
  return style ? style : 'Unknown'
}

function platformName(provider: string | null): string {
  const p = (provider || 'volumetrica').toLowerCase()
  if (p === 'volumetrica') return 'DeepCharts'
  if (p === 'wealthcharts') return 'WealthCharts'
  if (p === 'tradesea') return 'TradeSea'
  return provider || 'Unknown'
}

function typeName(t: string | null): 'Evaluation' | 'Funded' | 'Unknown' {
  if (t === 'funded') return 'Funded'
  if (t === 'evaluation') return 'Evaluation'
  return 'Unknown'
}

function sizeLabel(size: number | null): string {
  if (!size || !Number.isFinite(size)) return 'Unknown'
  return `${Math.round(size / 1000)}K`
}

function group(rows: Row[], keyFn: (r: Row) => Record<string, string>) {
  const map = new Map<string, { key: Record<string, string>; resets: number; revenueCents: number }>()
  for (const r of rows) {
    const key = keyFn(r)
    const id = JSON.stringify(key)
    const cur = map.get(id) || { key, resets: 0, revenueCents: 0 }
    cur.resets += 1
    cur.revenueCents += Number(r.amount) || 0
    map.set(id, cur)
  }
  return Array.from(map.values())
    .map((g) => ({
      ...g.key,
      resets: g.resets,
      revenue: Math.round(g.revenueCents) / 100,
      avgFee: Math.round((g.revenueCents / g.resets)) / 100,
    }))
    .sort((a, b) => b.revenue - a.revenue)
}

function buildWindow(rows: Row[]) {
  const totalCents = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const dates = rows.map((r) => new Date(r.created_at).getTime()).filter((n) => Number.isFinite(n))
  return {
    totalResets: rows.length,
    totalRevenue: Math.round(totalCents) / 100,
    first: dates.length ? new Date(Math.min(...dates)).toISOString() : null,
    last: dates.length ? new Date(Math.max(...dates)).toISOString() : null,
    byType: group(rows, (r) => ({ type: typeName(r.account_type) })).map(({ avgFee, ...rest }) => rest),
    byPlatform: group(rows, (r) => ({ platform: platformName(r.provider) })).map(({ avgFee, ...rest }) => rest),
    detail: group(rows, (r) => ({
      line: lineName(r.account_style, r.billing_style),
      type: typeName(r.account_type),
      size: sizeLabel(r.account_size),
      platform: platformName(r.provider),
    })),
    funded: group(
      rows.filter((r) => r.account_type === 'funded'),
      (r) => ({
        size: sizeLabel(r.account_size),
        line: lineName(r.account_style, r.billing_style),
        platform: platformName(r.provider),
      }),
    ),
  }
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { rows } = await sql.query<Row>(`
      SELECT p.amount, p.created_at,
             a.account_type, a.account_size, a.account_style, a.billing_style, a.provider
      FROM payments p
      LEFT JOIN accounts a ON a.id = p.account_id
      WHERE (p.payment_type = 'eval_reset' OR p.order_id LIKE 'rs%')
        AND p.status = 'succeeded'
      ORDER BY p.created_at DESC
    `)

    const cutoff14 = Date.now() - 14 * 24 * 60 * 60 * 1000
    const rows14 = rows.filter((r) => new Date(r.created_at).getTime() >= cutoff14)

    return NextResponse.json({
      windows: {
        all: buildWindow(rows),
        d14: buildWindow(rows14),
      },
    })
  } catch (err: any) {
    console.error('[Admin Reset Revenue] failed:', err?.message || err)
    return NextResponse.json({ error: 'Failed to load reset revenue' }, { status: 500 })
  }
}
