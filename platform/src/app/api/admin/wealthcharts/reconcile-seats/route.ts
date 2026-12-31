import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import {
  ensureSchema,
  refreshUserBillingState,
  clearWealthchartsBlowupLatch,
  reactivateWealthchartsSeatIfActive,
} from '@/lib/db'
import { WEALTHCHARTS_SEAT_LIVE_STATUSES } from '@/lib/wealthcharts-seat-state'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

interface SeatRow {
  euid: string
  user_id: string
  email: string | null
  alive: number
  total_accts: number

  artifact_alive_ids: string[]
}

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  await ensureSchema()

  const p = request.nextUrl.searchParams
  const apply = p.get('apply') === '1'
  const onlyVictims = p.get('onlyVictims') === '1'
  const email = (p.get('email') || '').trim().toLowerCase() || null
  const userId = (p.get('userId') || '').trim() || null

  const { rows } = await sql.query<SeatRow>(
    `WITH wc AS (
       SELECT a.external_user_id AS euid, a.user_id, a.id, a.status, a.external_account_id
         FROM accounts a
        WHERE a.provider = 'wealthcharts' AND a.external_user_id IS NOT NULL
     ),
     blow AS (
       SELECT DISTINCT external_account_id
         FROM wc_account_snapshots
        WHERE wc_status = 'blownup' AND balance IS NULL
     )
     SELECT w.euid,
            MIN(w.user_id) AS user_id,
            MIN(u.email)   AS email,
            COUNT(*) FILTER (WHERE w.status = ANY($1::text[])) AS alive,
            COUNT(*) AS total_accts,
            COALESCE(ARRAY_AGG(w.external_account_id) FILTER (
              WHERE w.status = ANY($1::text[])
                AND b.external_account_id IS NOT NULL), '{}') AS artifact_alive_ids
       FROM wc w
       JOIN users u ON u.id = w.user_id
       LEFT JOIN blow b ON b.external_account_id = w.external_account_id
      GROUP BY w.euid`,
    [WEALTHCHARTS_SEAT_LIVE_STATUSES],
  )

  let targets = rows.filter((r) => Number(r.alive) > 0)
  if (onlyVictims) targets = targets.filter((r) => (r.artifact_alive_ids?.length ?? 0) > 0)
  if (email) targets = targets.filter((r) => (r.email || '').toLowerCase() === email)
  if (userId) targets = targets.filter((r) => r.user_id === userId)

  const results: Array<Record<string, unknown>> = []
  let seatsEnabled = 0
  let latchesCleared = 0
  let errorCount = 0

  for (const r of targets) {
    const entry: Record<string, unknown> = {
      euid: r.euid,
      email: r.email,
      alive: Number(r.alive),
      artifactAlive: r.artifact_alive_ids?.length ?? 0,
    }
    if (!apply) {
      entry.action = 'would enable seat' + ((r.artifact_alive_ids?.length ?? 0) ? ' + clear latch' : '')
      results.push(entry)
      continue
    }
    try {

      const confirmed = await reactivateWealthchartsSeatIfActive(r.user_id)
      if (confirmed) {
        seatsEnabled++
        entry.seat = 'enabled'
      } else {
        errorCount++
        entry.seat = 'FAILED: seat enable was not positively confirmed'
        results.push(entry)
        continue
      }

      for (const extAcct of r.artifact_alive_ids || []) {
        try {
          await clearWealthchartsBlowupLatch(extAcct)
          latchesCleared++
        } catch (err: any) {
          errorCount++
          entry[`latch:${extAcct}`] = `FAILED: ${err?.message ?? 'unknown'}`
        }
      }
      await refreshUserBillingState(r.user_id).catch(() => {})
    } catch (err: any) {
      errorCount++
      entry.seat = `ERROR: ${err?.message ?? 'unknown'}`
    }
    results.push(entry)
  }

  return NextResponse.json({
    ok: true,
    mode: apply ? 'apply' : 'dry-run',
    scope: onlyVictims ? 'victims-only' : email ? `email=${email}` : userId ? `userId=${userId}` : 'all-alive-seats',
    totalSeats: rows.length,
    aliveSeats: rows.filter((r) => Number(r.alive) > 0).length,
    targeted: targets.length,
    seatsEnabled,
    latchesCleared,
    errors: errorCount,
    results,
  })
}
