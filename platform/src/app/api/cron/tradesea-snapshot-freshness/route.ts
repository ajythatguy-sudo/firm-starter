import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const STALE_HOURS = 24

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const t0 = Date.now()
  try {

    const { rows } = await sql.query(
      `WITH latest AS (
         SELECT external_account_id,
                MAX(dump_observed_at) AS observed_at,
                MAX(CASE WHEN dump_filename NOT LIKE 'seed:%' THEN dump_observed_at END) AS real_observed_at
           FROM tradesea_account_snapshots
          GROUP BY external_account_id
       )
       SELECT a.id, a.external_account_id, a.account_type, a.account_size, a.created_at,
              u.email,
              l.observed_at, l.real_observed_at
         FROM accounts a
         LEFT JOIN users u ON u.id = a.user_id
         LEFT JOIN latest l ON l.external_account_id = a.external_account_id
        WHERE a.provider = 'tradesea'
          AND a.status IN ('active', 'passed', 'awaiting_activation')
          AND a.external_account_id IS NOT NULL
          AND (
            l.real_observed_at IS NULL
            OR l.real_observed_at < NOW() - ($1::text || ' hours')::interval
          )
        ORDER BY a.created_at DESC
        LIMIT 200`,
      [STALE_HOURS],
    )

    if (rows.length > 0) {
      console.warn(`[tradesea-snapshot-freshness] ${rows.length} accounts with stale-or-missing snapshots:`)
      for (const r of rows) {
        const realAge = r.real_observed_at
          ? Math.round((Date.now() - new Date(r.real_observed_at).getTime()) / (60 * 60 * 1000))
          : null
        console.warn("Application diagnostic [tradesea-snapshot-freshness/route.ts:49]")
      }

      const { sendOpsAlert } = await import('@/lib/ops-alert')
      await sendOpsAlert({
        key: `tradesea-snapshots-stale:${new Date().toISOString().slice(0, 10)}`,
        title: `Tradesea snapshots stale on ${rows.length} account(s)`,
        body: `Rithmic performance dumps are ${STALE_HOURS}h+ old (or missing) for ${rows.length} active account(s). Balance-driven gates and dashboards are degraded until dumps resume.`,
        context: { staleCount: rows.length, oldest: rows[rows.length - 1]?.external_account_id },
      })
    } else {
      console.log(`[tradesea-snapshot-freshness] all active Tradesea accounts have fresh snapshots (within ${STALE_HOURS}h)`)
    }

    return NextResponse.json({
      ok: true,
      staleCount: rows.length,
      durationMs: Date.now() - t0,

      stale: rows.map((r: any) => ({
        externalAccountId: r.external_account_id,
        accountType: r.account_type,
        accountSize: Number(r.account_size),
        userEmail: r.email ?? null,
        accountCreatedAt: r.created_at,
        latestRealObservedAt: r.real_observed_at,
        latestAnyObservedAt: r.observed_at,
      })),
    })
  } catch (err: any) {
    console.error('[tradesea-snapshot-freshness] FAILED:', err?.message || err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 200 })
  }
}
