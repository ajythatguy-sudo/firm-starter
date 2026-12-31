import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { sql } from '@vercel/postgres'
import { ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  try {
    await ensureSchema()

    const [byStatus, byType, balanceRow, resetWindow, stuckBatches, lifecycleRows] = await Promise.all([
      sql.query(
        `SELECT status, COUNT(*)::int AS n
         FROM accounts
         WHERE provider = 'tradesea'
         GROUP BY status`,
      ),
      sql.query(
        `SELECT account_type, COUNT(*)::int AS n
         FROM accounts
         WHERE provider = 'tradesea'
         GROUP BY account_type`,
      ),
      sql.query(
        `SELECT COALESCE(SUM(account_size), 0)::numeric AS total
         FROM accounts
         WHERE provider = 'tradesea'
           AND status IN ('active', 'passed', 'awaiting_activation')`,
      ),
      sql.query(
        `SELECT COUNT(*)::int AS n
         FROM accounts
         WHERE provider = 'tradesea'
           AND reset_eligible_until IS NOT NULL
           AND reset_eligible_until > NOW()`,
      ),
      sql.query(
        `SELECT COUNT(*)::int AS n
         FROM rithmic_batch_queue
         WHERE status = 'submitted'
           AND submitted_at < NOW() - INTERVAL '10 minutes'`,
      ),
      sql.query(
        `SELECT event_type, COUNT(*)::int AS n
         FROM lifecycle_event_log
         WHERE provider = 'tradesea'
           AND fired_at > NOW() - INTERVAL '24 hours'
         GROUP BY event_type`,
      ),
    ])

    const statusCounts: Record<string, number> = {}
    for (const r of byStatus.rows) statusCounts[r.status] = Number(r.n)
    const typeCounts: Record<string, number> = {}
    for (const r of byType.rows) typeCounts[r.account_type] = Number(r.n)
    const lifecycle24h: Record<string, number> = {}
    for (const r of lifecycleRows.rows) lifecycle24h[r.event_type] = Number(r.n)

    return NextResponse.json({
      ok: true,
      totalAccounts: Object.values(statusCounts).reduce((s, n) => s + n, 0),
      byStatus: statusCounts,
      byType: typeCounts,
      totalFundingUsd: Number(balanceRow.rows[0]?.total || 0),
      inResetWindow: Number(resetWindow.rows[0]?.n || 0),
      stuckBatches: Number(stuckBatches.rows[0]?.n || 0),
      lifecycle24h,
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/totals] FAILED', err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
