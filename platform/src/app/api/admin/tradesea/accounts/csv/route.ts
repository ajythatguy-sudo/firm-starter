import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema, getLatestTradeseaSnapshot } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { escapeCsvCell as csvEscape } from '@/lib/csv-safety'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  try {
    await ensureSchema()
    const sp = request.nextUrl.searchParams
    const status = sp.get('status')?.split(',').filter(Boolean) || []
    const accountType = sp.get('accountType')
    const billingStyle = sp.get('billingStyle')
    const emailQ = (sp.get('email') || '').trim().toLowerCase()
    const limit = Math.min(Math.max(parseInt(sp.get('limit') || '500', 10), 1), 500)

    const conds: string[] = [`a.provider = 'tradesea'`, `a.external_account_id IS NOT NULL`]
    const params: any[] = []
    let p = 1
    if (status.length > 0) { conds.push(`a.status = ANY($${p}::text[])`); params.push(status); p++ }
    if (accountType) { conds.push(`a.account_type = $${p}`); params.push(accountType); p++ }
    if (billingStyle) { conds.push(`a.billing_style = $${p}`); params.push(billingStyle); p++ }
    if (emailQ) { conds.push(`LOWER(u.email) LIKE $${p}`); params.push(`%${emailQ}%`); p++ }
    params.push(limit)

    const { rows } = await sql.query(
      `SELECT a.id, a.user_id, a.external_account_id, a.external_user_id,
              a.account_type, a.account_size, a.status, a.billing_style,
              a.created_at, a.failed_at, a.reset_eligible_until,
              u.email, u.name, u.surname
       FROM accounts a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE ${conds.join(' AND ')}
       ORDER BY a.created_at DESC
       LIMIT $${p}`,
      params,
    )

    const enriched = await Promise.all(rows.map(async (r: any) => {
      const snap = r.external_account_id
        ? await getLatestTradeseaSnapshot(r.external_account_id).catch(() => null)
        : null
      return { row: r, snap }
    }))

    const header = [
      'external_account_id', 'external_user_id', 'local_account_id',
      'owner_email', 'owner_name',
      'account_type', 'account_size', 'billing_style', 'status',
      'balance', 'equity', 'peak_balance', 'daily_pnl',
      'open_position_count', 'rithmic_status', 'data_as_of',
      'created_at', 'failed_at', 'reset_eligible_until',
    ]
    const lines: string[] = [header.join(',')]
    for (const { row: r, snap } of enriched) {
      const fullName = [r.name, r.surname].filter(Boolean).join(' ').trim()
      lines.push([
        csvEscape(r.external_account_id),
        csvEscape(r.external_user_id),
        csvEscape(r.id),
        csvEscape(r.email),
        csvEscape(fullName),
        csvEscape(r.account_type),
        csvEscape(r.account_size),
        csvEscape(r.billing_style),
        csvEscape(r.status),
        csvEscape(snap?.balance),
        csvEscape(snap?.equity),
        csvEscape(snap?.peakBalance),
        csvEscape(snap?.dailyPnl),
        csvEscape(snap?.openPositionCount),
        csvEscape(snap?.rithmicStatus),
        csvEscape(snap?.dumpObservedAt),
        csvEscape(r.created_at),
        csvEscape(r.failed_at),
        csvEscape(r.reset_eligible_until),
      ].join(','))
    }

    const ts = new Date().toISOString().slice(0, 10)
    return new NextResponse(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="tradesea-fleet-${ts}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/accounts/csv] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
