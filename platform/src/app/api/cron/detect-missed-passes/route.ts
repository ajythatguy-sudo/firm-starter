import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import * as volumetrica from '@/lib/volumetrica'
import { handleEvaluationPassed } from '@/lib/auto-activate'
import { sendAdminProvisioningFailureAlert } from '@/lib/email'
import { ACCOUNT_RULES } from '@/lib/accountRules'
import { ensureSchema } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const CANDIDATES_PER_TICK = Number(process.env.DETECT_MISSED_PASSES_PER_TICK || 200)

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {

    await ensureSchema()

    const { rows } = await sql`
      SELECT a.id, a.volumetrica_account_id, a.status, a.account_size
      FROM accounts a
      WHERE a.account_type = 'evaluation'
        AND LOWER(BTRIM(COALESCE(a.provider, 'volumetrica'))) = 'volumetrica'
        AND a.external_account_id IS NULL
        AND a.volumetrica_account_id IS NOT NULL
        AND a.volumetrica_account_id != 'pending'
        AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'tradesea:%'
        AND LOWER(BTRIM(a.volumetrica_account_id)) NOT LIKE 'wealthcharts:%'
        AND a.status NOT IN ('upgraded', 'awaiting_activation', 'pending_activation', 'failed', 'disabled')
        AND a.created_at > NOW() - INTERVAL '60 days'
        AND NOT EXISTS (
          SELECT 1 FROM activation_invoices i
          WHERE i.eval_account_id = a.id AND i.status = 'paid'
        )
      ORDER BY a.vol_status_checked_at ASC NULLS FIRST, a.created_at ASC
      LIMIT ${CANDIDATES_PER_TICK}
    `

    if (rows.length === 0) {
      return NextResponse.json({ message: 'No candidate evals', scanned: 0, retriggered: 0 })
    }

    let scanned = 0
    let retriggered = 0
    let alreadyOk = 0
    const alerts: { localId: string; error: string }[] = []

    const BATCH_SIZE = 5
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const batch = rows.slice(i, i + BATCH_SIZE)
      await Promise.all(batch.map(async (row) => {
        scanned++
        try {
          const volResult = await volumetrica.getAccount(row.volumetrica_account_id)
          if (!volResult.success || !volResult.data) return

          const volStatus = (volResult.data as any).status

          let triggerReason: 'vol_flag' | 'exact_target' | null = null
          if (volStatus === volumetrica.AccountStatus.CHALLENGE_SUCCESS) {
            triggerReason = 'vol_flag'
          } else if (volStatus === volumetrica.AccountStatus.ENABLED) {
            const accountSize = Number(row.account_size) || 0
            const balance = Number((volResult.data as any).balance) || 0
            const pnl = balance - accountSize
            const rule = ACCOUNT_RULES[accountSize as keyof typeof ACCOUNT_RULES]
            if (rule && pnl >= rule.profitTarget) {
              triggerReason = 'exact_target'
              console.log(
                `[detect-missed-passes] eval ${row.id} hit profit target (pnl=$${pnl.toFixed(2)} ≥ target=$${rule.profitTarget}) but Vol status=${volStatus} (not CHALLENGE_SUCCESS) — likely an exact-target case Vol's '>' comparison missed. Forcing pass.`,
              )
            }
          }
          if (!triggerReason) return

          if (triggerReason === 'vol_flag') {
            console.log(`[detect-missed-passes] eval ${row.id} reports status=2 in Volumetrica, local=${row.status} — re-firing handleEvaluationPassed`)
          }
          const result = await handleEvaluationPassed(row.id)
          if (result.success) {

            if (result.fundedAccountId) retriggered++
            else alreadyOk++
          } else if (result.silentGuard) {

            alreadyOk++
          } else {
            const errMsg = result.error || 'unknown'
            console.error(`[detect-missed-passes] grant retrigger failed for ${row.id}: ${errMsg}`)
            alerts.push({ localId: row.id, error: errMsg })
          }
        } catch (err: any) {
          console.error(`[detect-missed-passes] error scanning ${row.id}:`, err?.message)
          alerts.push({ localId: row.id, error: err?.message || 'exception' })
        }
      }))
    }

    const visitedIds = rows.map(r => r.id)
    if (visitedIds.length > 0) {
      await sql.query(
        `UPDATE accounts SET vol_status_checked_at = NOW() WHERE id = ANY($1::text[])`,
        [visitedIds],
      )
    }

    for (const a of alerts) {
      sendAdminProvisioningFailureAlert(
        `cron-detect-missed-passes-${Date.now()}`,
        a.localId,
        'auto_activate (cron retrigger)',
        a.error,
      ).catch(err => console.error('[detect-missed-passes] admin alert send failed:', err?.message))
    }

    return NextResponse.json({
      scanned,
      retriggered,
      alreadyOk,
      failed: alerts.length,
      pageSize: rows.length,
      limit: CANDIDATES_PER_TICK,
    })
  } catch (error: any) {
    console.error('[detect-missed-passes] cron error:', error)
    return NextResponse.json({ error: error?.message || 'cron failed' }, { status: 500 })
  }
}
