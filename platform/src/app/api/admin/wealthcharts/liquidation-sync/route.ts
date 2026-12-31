import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema, logWebhook, setAccountFailedWithResetWindow } from '@/lib/db'
import { getWcAccount } from '@/lib/wealthcharts'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const STAMP = 'wc liquidation-sync 2026-08-18 (local status never synced after vendor kill)'

const EPS = 0.005

type Entry = Record<string, unknown>

export async function POST(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const commit = request.nextUrl.searchParams.get('commit') === '1'
  const onlyAccount = request.nextUrl.searchParams.get('account')

  await ensureSchema()

  const { rows } = await sql.query<{
    account_id: string
    external_account_id: string
    account_size: string
    email: string
    frame_balance: string
    threshold: string
    frame_at: string
  }>(
    `SELECT a.id AS account_id,
            a.external_account_id,
            a.account_size,
            u.email,
            bal.balance      AS frame_balance,
            th.threshold,
            bal.observed_at  AS frame_at
       FROM accounts a
       JOIN users u ON u.id = a.user_id
       JOIN LATERAL (
            SELECT s.balance, s.observed_at
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.balance IS NOT NULL
               AND s.redis_message_id NOT LIKE 'local-%'
               AND s.redis_message_id NOT LIKE 'seed:%'
             ORDER BY s.observed_at DESC
             LIMIT 1
       ) bal ON TRUE
       JOIN LATERAL (
            SELECT (s.raw_payload->'prop'->>'daily_calculated_threshold')::numeric AS threshold
              FROM wc_account_snapshots s
             WHERE s.external_account_id = a.external_account_id
               AND s.raw_payload->'prop'->>'daily_calculated_threshold' IS NOT NULL
               AND s.raw_payload->'prop'->>'daily_calculated_threshold' ~ '^[0-9]+(\\.[0-9]+)?$'
             ORDER BY s.observed_at DESC
             LIMIT 1
       ) th ON TRUE
      WHERE LOWER(COALESCE(a.provider, '')) = 'wealthcharts'
        AND a.status = 'active'
        AND a.external_account_id IS NOT NULL
        AND ($1::text IS NULL OR a.id = $1)
        AND bal.balance <= th.threshold
      ORDER BY u.email`,
    [onlyAccount],
  )

  const failedNow: Entry[] = []
  const staleFloor: Entry[] = []
  const healthy: Entry[] = []
  const review: Entry[] = []
  const errors: Entry[] = []

  for (const r of rows) {
    const size = Number(r.account_size)
    const threshold = Number(r.threshold)
    const base: Entry = {
      accountId: r.account_id,
      email: r.email,
      accountSize: size,
      lastFrameBalance: Number(r.frame_balance),
      lastKnownThreshold: threshold,
      lastFrameAt: r.frame_at,
    }

    let live: Awaited<ReturnType<typeof getWcAccount>>
    try {
      live = await getWcAccount(r.external_account_id)
    } catch (e: any) {
      errors.push({ ...base, reason: `live read threw: ${e?.message ?? 'unknown'}` })
      continue
    }
    if (!live.success || !live.data) {
      errors.push({ ...base, reason: `live read failed (${live.status}): ${live.message ?? ''}` })
      continue
    }
    const vendorStatus = String(live.data.status ?? '').toLowerCase()
    const liveBalance = live.data.current_balance != null ? Number(live.data.current_balance) : null
    const enriched: Entry = { ...base, vendorStatus, liveBalance }

    if (liveBalance == null || !Number.isFinite(liveBalance)) {
      review.push({ ...enriched, reason: 'vendor returned no numeric balance' })
      continue
    }

    if (vendorStatus === 'disabled' || vendorStatus === 'failed') {
      if (liveBalance <= threshold + EPS) {

        if (commit) {
          const updated = await setAccountFailedWithResetWindow(r.account_id)
          failedNow.push({ ...enriched, action: updated ? 'marked_failed' : 'cas_lost_no_change' })
        } else {
          failedNow.push({ ...enriched, action: 'dry_would_mark_failed' })
        }
      } else {
        review.push({ ...enriched, reason: 'vendor disabled but live balance is above the line — disabled for another reason, not a liquidation' })
      }
      continue
    }

    if (vendorStatus === 'active' || vendorStatus === 'enabled') {
      if (Math.abs(liveBalance - size) <= EPS) {
        staleFloor.push({ ...enriched, reason: 'live balance exactly at account size with the floor above it — payout-reset stale-floor class; route to payout-floor-reanchor, do NOT fail' })
      } else if (liveBalance > threshold + EPS) {
        healthy.push({ ...enriched, reason: 'alive at the vendor and above the line — local frames were stale' })
      } else {
        review.push({ ...enriched, reason: 'below the line yet still active at WC (EOD accounts breach at session close) — do not pre-empt the vendor' })
      }
      continue
    }

    review.push({ ...enriched, reason: `vendor status '${vendorStatus}' is not a liquidation signal` })
  }

  const summary = {
    ok: true,
    mode: commit ? 'commit' : 'dry_run',
    stamp: STAMP,
    scanned: rows.length,
    confirmedDead: failedNow.length,
    staleFloorSuspects: staleFloor.length,
    healthyStaleFrames: healthy.length,
    needsHumanReview: review.length,
    errorCount: errors.length,
    failedNow,
    staleFloor,
    healthy,
    review,
    errors,
    note: 'Zero vendor writes. Mutation authority is the live vendor read only: disabled + at/below the line. Stale-floor suspects belong to payout-floor-reanchor, never to this route.',
  }

  await logWebhook({
    source: 'wc-liquidation-sync',
    entityType: 'account',
    payload: summary,
    processed: errors.length === 0,
    errorMessage: errors.length ? `${errors.length} account(s) errored` : undefined,
  }).catch(() => {})

  return NextResponse.json(summary)
}
