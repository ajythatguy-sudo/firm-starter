import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { ensureSchema, logWebhook } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import * as volumetrica from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

interface DupeReport {
  evalAccountId: string
  userId: string
  kept: { id: string; volumetricaAccountId: string; createdAt: string }
  removed: Array<{
    id: string
    volumetricaAccountId: string
    createdAt: string
    statusBefore: string
    statusAfter: string
    volDisable: 'success' | 'already_gone' | 'failed' | 'skipped' | 'dry_run'
    volDisableMessage?: string
    volDelete: 'success' | 'already_gone' | 'failed' | 'skipped' | 'dry_run'
    volDeleteMessage?: string
    dbUpdate: 'success' | 'failed' | 'dry_run'
  }>
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('response' in auth) return auth.response
    const admin = auth.user

    await ensureSchema()

    const body = await request.json().catch(() => ({}))
    const dryRun = body.dryRun !== false
    const evalAccountId: string | undefined = typeof body.evalAccountId === 'string' && body.evalAccountId
      ? body.evalAccountId
      : undefined

    const dupeQuery = evalAccountId
      ? `SELECT funded_eval_account_id,
                COUNT(*) FILTER (WHERE status <> 'cancelled') as cnt
         FROM accounts
         WHERE account_type = 'funded'
           AND funded_eval_account_id IS NOT NULL
           AND funded_eval_account_id = $1
         GROUP BY funded_eval_account_id
         HAVING COUNT(*) FILTER (WHERE status <> 'cancelled') > 1
         ORDER BY funded_eval_account_id`
      : `SELECT funded_eval_account_id,
                COUNT(*) FILTER (WHERE status <> 'cancelled') as cnt
         FROM accounts
         WHERE account_type = 'funded'
           AND funded_eval_account_id IS NOT NULL
         GROUP BY funded_eval_account_id
         HAVING COUNT(*) FILTER (WHERE status <> 'cancelled') > 1
         ORDER BY funded_eval_account_id`

    const dupeGroups = evalAccountId
      ? (await sql.query(dupeQuery, [evalAccountId])).rows
      : (await sql.query(dupeQuery)).rows

    const reports: DupeReport[] = []
    let totalRemoved = 0
    let totalVolDisabled = 0
    let totalVolDisableFailed = 0
    let totalVolDisableAlreadyGone = 0
    let totalVolDeleted = 0
    let totalVolDeleteFailed = 0
    let totalVolDeleteAlreadyGone = 0

    for (const group of dupeGroups) {
      const evalId = group.funded_eval_account_id as string

      const { rows } = await sql.query(
        `SELECT a.id, a.user_id, a.volumetrica_account_id, a.status, a.created_at,
                (SELECT COUNT(*) FROM trades t
                  WHERE t.account_id = a.id OR t.volumetrica_account_id = a.volumetrica_account_id
                ) AS trade_count
         FROM accounts a
         WHERE a.account_type = 'funded'
           AND a.funded_eval_account_id = $1
         ORDER BY
           CASE a.status
             WHEN 'active' THEN 0
             WHEN 'passed' THEN 1
             WHEN 'awaiting_activation' THEN 2
             WHEN 'pending_activation' THEN 3
             WHEN 'provisioning' THEN 4
             WHEN 'upgraded' THEN 5
             WHEN 'failed' THEN 8
             WHEN 'disabled' THEN 8
             WHEN 'cancelled' THEN 9
             ELSE 6
           END ASC,
           trade_count DESC,
           a.created_at ASC`,
        [evalId]
      )

      if (rows.length < 2) continue

      const [kept, ...surplus] = rows

      const report: DupeReport = {
        evalAccountId: evalId,
        userId: kept.user_id,
        kept: {
          id: kept.id,
          volumetricaAccountId: kept.volumetrica_account_id,
          createdAt: new Date(kept.created_at).toISOString(),
        },
        removed: [],
      }

      for (const row of surplus) {
        const removedEntry: DupeReport['removed'][number] = {
          id: row.id,
          volumetricaAccountId: row.volumetrica_account_id,
          createdAt: new Date(row.created_at).toISOString(),
          statusBefore: row.status,
          statusAfter: row.status,
          volDisable: 'skipped',
          volDelete: 'skipped',
          dbUpdate: 'dry_run',
        }

        const alreadyCancelled = row.status === 'cancelled'

        if (dryRun) {
          removedEntry.volDisable = 'dry_run'
          removedEntry.volDelete = 'dry_run'
          removedEntry.dbUpdate = 'dry_run'
          removedEntry.statusAfter = alreadyCancelled ? row.status : 'cancelled'
          report.removed.push(removedEntry)
          continue
        }

        if (row.volumetrica_account_id && !/^pending/i.test(row.volumetrica_account_id)) {
          const disableResult = await volumetrica.disableAccount(
            row.volumetrica_account_id,
            `Dedupe: duplicate of funded ${kept.id} from eval ${evalId}`
          ).catch((err: any) => ({ success: false, message: err?.message || String(err) }))

          if (disableResult.success) {
            removedEntry.volDisable = 'success'
            totalVolDisabled++
          } else if ((disableResult as any).statusCode === 404) {
            removedEntry.volDisable = 'already_gone'
            removedEntry.volDisableMessage = '404 — account not on Vol (already cleaned up)'
            totalVolDisableAlreadyGone++
          } else {
            removedEntry.volDisable = 'failed'
            removedEntry.volDisableMessage = (disableResult as any).message || 'unknown'
            totalVolDisableFailed++
          }

          if (removedEntry.volDisable === 'already_gone') {
            removedEntry.volDelete = 'already_gone'
            removedEntry.volDeleteMessage = 'skipped — disable returned 404'
            totalVolDeleteAlreadyGone++
          } else {
            const deleteResult = await volumetrica.deleteTradingAccount(
              row.volumetrica_account_id,
            ).catch((err: any) => ({ success: false, message: err?.message || String(err) }))

            if (deleteResult.success) {
              removedEntry.volDelete = 'success'
              totalVolDeleted++
            } else if ((deleteResult as any).statusCode === 404) {
              removedEntry.volDelete = 'already_gone'
              removedEntry.volDeleteMessage = '404 — account not on Vol (already cleaned up)'
              totalVolDeleteAlreadyGone++
            } else {
              removedEntry.volDelete = 'failed'
              removedEntry.volDeleteMessage = (deleteResult as any).message || 'unknown'
              totalVolDeleteFailed++
            }
          }
        }

        if (!alreadyCancelled) {
          try {
            await sql.query(
              `UPDATE accounts
               SET status = 'cancelled',
                   provisioning_error = $1,
                   updated_at = NOW()
               WHERE id = $2`,
              [`dedupe: duplicate of funded ${kept.id} from eval ${evalId} (race cleanup)`, row.id]
            )
            removedEntry.dbUpdate = 'success'
            removedEntry.statusAfter = 'cancelled'
            totalRemoved++
          } catch (err: any) {
            removedEntry.dbUpdate = 'failed'
            removedEntry.volDisableMessage = (removedEntry.volDisableMessage || '') + ` | dbUpdate: ${err?.message || String(err)}`
          }
        } else {
          removedEntry.dbUpdate = 'success'
          removedEntry.statusAfter = 'cancelled'
        }

        report.removed.push(removedEntry)
      }

      reports.push(report)
    }

    if (!dryRun && reports.length > 0) {
      await logWebhook({
        source: 'admin-dedupe-funded',
        entityId: admin.id,
        entityType: 'admin_action',
        payload: {
          evalsAffected: reports.length,
          surplusRowsRemoved: totalRemoved,
          volDisabled: totalVolDisabled,
          volDisableAlreadyGone: totalVolDisableAlreadyGone,
          volDisableFailed: totalVolDisableFailed,
          volDeleted: totalVolDeleted,
          volDeleteAlreadyGone: totalVolDeleteAlreadyGone,
          volDeleteFailed: totalVolDeleteFailed,
          targetedEvalId: evalAccountId || null,
        },
      }).catch(() => {})
    }

    return NextResponse.json({
      success: true,
      dryRun,
      evalsAffected: reports.length,
      surplusRowsRemoved: totalRemoved,
      volDisabled: totalVolDisabled,
      volDisableAlreadyGone: totalVolDisableAlreadyGone,
      volDisableFailed: totalVolDisableFailed,
      volDeleted: totalVolDeleted,
      volDeleteAlreadyGone: totalVolDeleteAlreadyGone,
      volDeleteFailed: totalVolDeleteFailed,
      reports,
    })
  } catch (error: any) {
    console.error('[DedupeFunded] Error:', error)
    return NextResponse.json({ error: error?.message || 'Internal error' }, { status: 500 })
  }
}
