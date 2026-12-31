import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { safeRithmicErrorSummary } from '@/lib/rithmic/evidence-safety'
import { escapeCsvCell as csvEscape } from '@/lib/csv-safety'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  try {
    await ensureSchema()
    const sp = request.nextUrl.searchParams
    const statuses = sp.get('status')?.split(',').map(s => s.trim()).filter(Boolean) || []
    const limit = Math.min(Math.max(parseInt(sp.get('limit') || '1000', 10), 1), 5000)

    let where = ''
    const params: any[] = []
    if (statuses.length > 0) {
      where = `WHERE status = ANY($1::text[])`
      params.push(statuses)
    }
    params.push(limit)
    const limitIdx = params.length

    const { rows } = await sql.query(
      `SELECT id, op_type, status, attempts, user_id, account_id,
              submitted_filename, last_error,
              created_at, submitted_at, completed_at, failed_at,
              payload_json
       FROM rithmic_batch_queue
       ${where}
       ORDER BY created_at DESC
       LIMIT $${limitIdx}`,
      params,
    )

    const header = [
      'batch_id', 'op_type', 'status', 'attempts',
      'user_id', 'account_id', 'external_account_id', 'external_user_id',
      'submitted_filename', 'last_error',
      'created_at', 'submitted_at', 'completed_at', 'failed_at',
    ]
    const lines: string[] = [header.join(',')]
    for (const r of rows) {
      let externalAccountId: string | null = null
      let externalUserId: string | null = null
      try {
        const payload = r.payload_json
        if (payload && typeof payload === 'object') {
          externalAccountId = payload.externalAccountId ?? null
          externalUserId = payload.externalUserId ?? null
        } else if (typeof payload === 'string') {
          const parsed = JSON.parse(payload)
          externalAccountId = parsed?.externalAccountId ?? null
          externalUserId = parsed?.externalUserId ?? null
        }
      } catch {}
      lines.push([
        csvEscape(r.id),
        csvEscape(r.op_type),
        csvEscape(r.status),
        csvEscape(r.attempts),
        csvEscape(r.user_id),
        csvEscape(r.account_id),
        csvEscape(externalAccountId),
        csvEscape(externalUserId),
        csvEscape(r.submitted_filename),
        csvEscape(safeRithmicErrorSummary(r.last_error)),
        csvEscape(r.created_at),
        csvEscape(r.submitted_at),
        csvEscape(r.completed_at),
        csvEscape(r.failed_at),
      ].join(','))
    }

    const ts = new Date().toISOString().slice(0, 10)
    return new NextResponse(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="tradesea-batches-${ts}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/batches/csv] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
