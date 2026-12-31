import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import {
  SFTP_FOLDERS,
  withSftpSession,
  listDir,
  deleteFile,
  isRithmicConfigured,
} from '@/lib/rithmic/sftp'
import { isSafeFilename } from '@/lib/rithmic/composer'
import {
  ensureSchema,
  escalateStalePendingRithmicGrants,
} from '@/lib/db'
import { verifyCronAuth } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const IN_FLIGHT_MAX_AGE_HOURS = 24
const STUCK_BATCH_MAX_AGE_DAYS = 7
const PENDING_GRANT_MAX_AGE_HOURS = 24

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const t0 = Date.now()
  const result = {
    inFlightDeleted: 0,
    inFlightErrors: 0,
    stalePendingGrantsMarked: 0,
    stuckBatchesMarked: 0,
    stuckBatchError: null as string | null,
    durationMs: 0,
  }

  if (isRithmicConfigured()) {
    try {
      await withSftpSession('risk_containment_write', async (client) => {
        const entries = await listDir(client, SFTP_FOLDERS.IN_FLIGHT)
        const cutoffMs = Date.now() - IN_FLIGHT_MAX_AGE_HOURS * 60 * 60 * 1000
        for (const e of entries) {
          if (e.type !== '-') continue
          const mtimeMs = Number(e.modifyTime)
          if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) {
            console.warn(`[rithmic-cleanup] skipped ${e.name}: missing/invalid mtime`)
            continue
          }
          if (!isSafeFilename(e.name)) {
            console.warn("[rithmic-cleanup] skipped unsafe filename [rithmic-cleanup/route.ts:52]")
            continue
          }
          if (mtimeMs >= cutoffMs) continue
          try {
            await deleteFile(
              client,
              `${SFTP_FOLDERS.IN_FLIGHT}/${e.name}`,
              'risk_containment_write',
            )
            result.inFlightDeleted++
            console.log(`[rithmic-cleanup] deleted stale in_flight file: ${e.name}`)
          } catch (err: any) {
            result.inFlightErrors++
            console.warn(`[rithmic-cleanup] delete failed for ${e.name}: ${err?.message || err}`)
          }
        }
      })
    } catch (err: any) {
      console.error('[rithmic-cleanup] in_flight sweep FAILED:', err?.message || err)
    }
  } else {
    console.warn('[rithmic-cleanup] Rithmic SFTP not configured — skipping in_flight sweep')
  }

  try {
    await ensureSchema()
    result.stalePendingGrantsMarked =
      await escalateStalePendingRithmicGrants(
        PENDING_GRANT_MAX_AGE_HOURS,
      )
    const { rowCount } = await sql.query(
      `UPDATE rithmic_batch_queue
          SET status = 'needs_review',
              review_required_at = COALESCE(review_required_at, NOW()),
              updated_at = NOW(),
              last_error =
                COALESCE(last_error || '; ', '') ||
                'needs review: unresolved vendor outcome >' ||
                $1::text ||
                ' days (rithmic-cleanup cron)'
        WHERE (
          status = 'submitted'
          AND submitted_at < NOW() - ($1::text || ' days')::interval
        ) OR (
          status = 'unknown_outcome'
          AND unknown_at < NOW() - ($1::text || ' days')::interval
        ) OR (
          status = 'completing'
          AND updated_at < NOW() - ($1::text || ' days')::interval
        )`,
      [STUCK_BATCH_MAX_AGE_DAYS],
    )
    result.stuckBatchesMarked =
      result.stalePendingGrantsMarked + (rowCount ?? 0)
  } catch (err: any) {
    result.stuckBatchError = err?.message || String(err)
    console.error('[rithmic-cleanup] stuck-batch sweep FAILED:', result.stuckBatchError)
  }

  result.durationMs = Date.now() - t0
  console.log(`[rithmic-cleanup] DONE inFlight=${result.inFlightDeleted}/${result.inFlightErrors}err stalePendingGrants=${result.stalePendingGrantsMarked} stuck=${result.stuckBatchesMarked} totalMs=${result.durationMs}`)
  return NextResponse.json({ ok: true, ...result })
}
