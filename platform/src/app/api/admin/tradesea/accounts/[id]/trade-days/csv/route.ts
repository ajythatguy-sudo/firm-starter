import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema, getTradeseaTradeDays } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { escapeCsvCell as csvEscape } from '@/lib/csv-safety'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  try {
    await ensureSchema()
    const { rows: accRows } = await sql.query(
      `SELECT external_account_id, provider FROM accounts WHERE id = $1`,
      [params.id],
    )
    const acc = accRows[0]
    if (!acc) return NextResponse.json({ ok: false, error: 'Account not found' }, { status: 404 })
    if (acc.provider !== 'tradesea') {
      return NextResponse.json({ ok: false, error: 'Not a Tradesea account' }, { status: 400 })
    }
    const externalId = acc.external_account_id
    if (!externalId) {
      return NextResponse.json({ ok: false, error: 'Account has no external_account_id' }, { status: 400 })
    }

    const days = await getTradeseaTradeDays(externalId)
    const header = ['trade_date', 'fill_count', 'net_pnl', 'is_winning_day']
    const lines: string[] = [header.join(',')]
    for (const d of days) {
      lines.push([
        csvEscape(d.tradeDate),
        csvEscape(d.fillCount),
        csvEscape(Number(d.netPnl.toFixed(2))),
        csvEscape(d.isWinningDay),
      ].join(','))
    }

    const ts = new Date().toISOString().slice(0, 10)
    return new NextResponse(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="tradesea-trade-days-${externalId}-${ts}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/accounts/[id]/trade-days/csv] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
