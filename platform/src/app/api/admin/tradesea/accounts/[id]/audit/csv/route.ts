import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema, listRithmicBatchesForAccount } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { safeRithmicErrorSummary } from '@/lib/rithmic/evidence-safety'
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

    const batches = await listRithmicBatchesForAccount(params.id, 500)
    const header = [
      'batch_id', 'op_type', 'status', 'attempts',
      'submitted_filename', 'created_at', 'submitted_at',
      'completed_at', 'failed_at', 'last_error',
    ]
    const lines: string[] = [header.join(',')]
    for (const b of batches) {
      lines.push([
        csvEscape(b.id),
        csvEscape(b.opType),
        csvEscape(b.status),
        csvEscape(b.attempts),
        csvEscape(b.submittedFilename),
        csvEscape(b.createdAt),
        csvEscape(b.submittedAt),
        csvEscape(b.completedAt),
        csvEscape(b.failedAt),
        csvEscape(safeRithmicErrorSummary(b.lastError)),
      ].join(','))
    }

    const ts = new Date().toISOString().slice(0, 10)
    const externalId = acc.external_account_id || params.id
    return new NextResponse(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="tradesea-audit-${externalId}-${ts}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/accounts/[id]/audit/csv] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
