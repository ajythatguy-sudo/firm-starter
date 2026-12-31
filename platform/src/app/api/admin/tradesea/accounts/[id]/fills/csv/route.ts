import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema } from '@/lib/db'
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

    const { rows } = await sql.query(
      `SELECT fill_id, fill_time, symbol, exchange, side, quantity, price,
              gross_pnl, net_pnl, commission, is_closing, source_filename
       FROM tradesea_fills
       WHERE external_account_id = $1
       ORDER BY fill_time ASC`,
      [externalId],
    )

    const header = [
      'fill_id', 'fill_time', 'symbol', 'exchange', 'side',
      'quantity', 'price', 'gross_pnl', 'net_pnl', 'commission',
      'is_closing', 'source_filename',
    ]
    const lines: string[] = [header.join(',')]
    for (const r of rows) {
      lines.push([
        csvEscape(r.fill_id),
        csvEscape(r.fill_time),
        csvEscape(r.symbol),
        csvEscape(r.exchange),
        csvEscape(r.side),
        csvEscape(r.quantity),
        csvEscape(r.price),
        csvEscape(r.gross_pnl),
        csvEscape(r.net_pnl),
        csvEscape(r.commission),
        csvEscape(r.is_closing),
        csvEscape(r.source_filename),
      ].join(','))
    }

    const ts = new Date().toISOString().slice(0, 10)
    return new NextResponse(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="tradesea-fills-${externalId}-${ts}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/accounts/[id]/fills/csv] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
