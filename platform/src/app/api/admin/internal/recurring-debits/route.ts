import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  try {

    const { rows } = await sql.query(`
      SELECT
        LOWER(TRIM(REGEXP_REPLACE(COALESCE(counterparty_name, external_memo, note, 'unknown'), '\\s+', ' ', 'g'))) AS bucket,
        MAX(COALESCE(counterparty_name, external_memo, note, 'unknown')) AS display_name,
        MIN(pilot_category)                                            AS category,
        COUNT(*)::int                                                    AS occurrences,
        ROUND((SUM(-amount) / NULLIF(COUNT(*), 0))::numeric, 2)          AS avg_per_charge,
        ROUND(SUM(-amount)::numeric, 2)                                  AS total_90d,
        MIN(posted_at)                                                   AS first_seen,
        MAX(posted_at)                                                   AS last_seen
      FROM mercury_transactions
      WHERE amount < 0
        AND posted_at >= NOW() - INTERVAL '90 days'
      GROUP BY bucket
      HAVING COUNT(*) >= 2
      ORDER BY total_90d DESC
      LIMIT 100
    `)

    const { rows: oneOffs } = await sql.query(`
      WITH all_dbts AS (
        SELECT LOWER(TRIM(REGEXP_REPLACE(COALESCE(counterparty_name, external_memo, note, 'unknown'), '\\s+', ' ', 'g'))) AS bucket,
               -amount AS amt
          FROM mercury_transactions
         WHERE amount < 0
           AND posted_at >= NOW() - INTERVAL '90 days'
      ),
      recurring AS (
        SELECT bucket FROM all_dbts GROUP BY bucket HAVING COUNT(*) >= 2
      )
      SELECT COUNT(*)::int                AS one_off_count,
             ROUND(SUM(amt)::numeric, 2)  AS one_off_total
        FROM all_dbts
       WHERE bucket NOT IN (SELECT bucket FROM recurring)
    `)

    return NextResponse.json({
      window: 'last 90 days',
      recurringCount: rows.length,
      recurringDebits: rows,
      oneOffs: oneOffs[0] ?? { one_off_count: 0, one_off_total: 0 },
    })
  } catch (err: any) {
    console.error('[admin/internal/recurring-debits]', err)
    return NextResponse.json({ error: err?.message || 'query failed' }, { status: 500 })
  }
}
