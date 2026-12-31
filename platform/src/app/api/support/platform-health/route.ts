import { NextRequest } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { ensureSchema } from '@/lib/db'
import { chicagoParts } from '@/lib/cme-sessions'

export const dynamic = 'force-dynamic'

const MIN = 60_000
const HOUR = 60 * MIN

const FEED_DEGRADED_MS = 90 * MIN
const FEED_DOWN_MS = 4 * HOUR

const HEARTBEAT_DEGRADED_MS = 15 * MIN
const HEARTBEAT_DOWN_MS = 60 * MIN

export type FeedStatus =
  | 'healthy'
  | 'degraded'
  | 'down'
  | 'idle_market_closed'
  | 'no_data'
  | 'unknown'

interface FeedReport {
  key: string
  label: string

  measures: string
  status: FeedStatus
  lastDataAt: string | null
  staleMs: number | null

  problemSince: string | null
  detail: string
}

function marketOpenNow(now: number): { open: boolean; note: string } {
  const p = chicagoParts(now)
  const wd = p.weekday
  const hour = p.hour

  if (wd === 'Sat') return { open: false, note: 'Weekend — CME is closed (reopens Sunday 17:00 CT).' }
  if (wd === 'Sun') {
    return hour >= 17
      ? { open: true, note: 'Sunday evening session is open.' }
      : { open: false, note: 'CME reopens Sunday 17:00 CT.' }
  }
  if (wd === 'Fri' && hour >= 16) {
    return { open: false, note: 'Weekend — CME closed Friday 16:00 CT.' }
  }
  if (hour === 16) {
    return { open: false, note: 'Daily maintenance break (16:00–17:00 CT).' }
  }
  return { open: true, note: 'Regular session hours.' }
}

function ms(value: unknown): number | null {
  if (!value) return null
  const t = new Date(value as any).getTime()
  return Number.isFinite(t) ? t : null
}

function humanAge(msAgo: number): string {
  if (msAgo < MIN) return 'under a minute ago'
  if (msAgo < HOUR) return `${Math.floor(msAgo / MIN)}m ago`
  if (msAgo < 48 * HOUR) return `${Math.floor(msAgo / HOUR)}h ${Math.floor((msAgo % HOUR) / MIN)}m ago`
  return `${Math.floor(msAgo / (24 * HOUR))}d ago`
}

function gradeFeed(
  lastMs: number | null,
  now: number,
  marketOpen: boolean,
  emptyReason: string | null,
): Pick<FeedReport, 'status' | 'lastDataAt' | 'staleMs' | 'problemSince' | 'detail'> {
  if (lastMs == null) {
    return {
      status: 'no_data',
      lastDataAt: null,
      staleMs: null,
      problemSince: null,
      detail: emptyReason ?? 'No rows have ever landed for this feed.',
    }
  }
  const stale = now - lastMs
  const lastIso = new Date(lastMs).toISOString()

  if (!marketOpen) {
    return {
      status: 'idle_market_closed',
      lastDataAt: lastIso,
      staleMs: stale,
      problemSince: null,
      detail: `Last data ${humanAge(stale)}. Market is closed, so silence here is expected — not an outage.`,
    }
  }
  if (stale >= FEED_DOWN_MS) {
    return {
      status: 'down',
      lastDataAt: lastIso,
      staleMs: stale,
      problemSince: lastIso,
      detail: `No data for ${humanAge(stale).replace(' ago', '')} during open market hours.`,
    }
  }
  if (stale >= FEED_DEGRADED_MS) {
    return {
      status: 'degraded',
      lastDataAt: lastIso,
      staleMs: stale,
      problemSince: lastIso,
      detail: `Slower than expected — last data ${humanAge(stale)} with the market open.`,
    }
  }
  return {
    status: 'healthy',
    lastDataAt: lastIso,
    staleMs: stale,
    problemSince: null,
    detail: `Flowing — last data ${humanAge(stale)}.`,
  }
}

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  try {
    await ensureSchema()
    const now = Date.now()
    const market = marketOpenNow(now)

    const [volRow, wcStateRow, wcFillRow, tsFillRow, tsWatermarkRow, provisioningRow] = await Promise.all([

      sql.query(`SELECT MAX(closed_at) AS t FROM trades`).catch(() => null),
      sql.query(
        `SELECT healthy, pending_count, checked_at, last_error
           FROM wc_stream_ingest_state
          WHERE state_key = 'primary'`,
      ).catch(() => null),

      sql.query(`SELECT MAX(fill_time) AS t FROM wc_fills`).catch(() => null),
      sql.query(`SELECT MAX(fill_time) AS t, COUNT(*)::int AS n FROM tradesea_fills`).catch(() => null),
      sql.query(
        `SELECT dump_mtime, ingested_at, fill_row_count
           FROM tradesea_fills_ingest_watermark
          ORDER BY ingested_at DESC LIMIT 1`,
      ).catch(() => null),

      sql.query(
        `SELECT
           COUNT(*) FILTER (
             WHERE provisioning_status = 'pending' AND created_at < NOW() - INTERVAL '30 minutes'
           )::int AS stuck_pending,
           COUNT(*) FILTER (
             WHERE provisioning_status = 'failed' AND created_at > NOW() - INTERVAL '24 hours'
           )::int AS failed_24h
         FROM accounts`,
      ).catch(() => null),
    ])

    const feeds: FeedReport[] = []

    feeds.push({
      key: 'volumetrica',
      label: 'DeepCharts / Volumetrica',
      measures: 'Newest closed trade in our local `trades` table.',
      ...gradeFeed(
        volRow ? ms((volRow.rows[0] as any)?.t) : null,
        now,
        market.open,
        volRow ? 'No trades have ever landed.' : null,
      ),
      ...(volRow ? {} : { status: 'unknown' as FeedStatus, detail: 'Could not read the trades table.' }),
    })

    const wcState = wcStateRow?.rows?.[0] as any | undefined
    if (!wcStateRow) {
      feeds.push({
        key: 'wc_consumer',
        label: 'WealthCharts stream consumer',
        measures: 'Fly consumer heartbeat (`wc_stream_ingest_state`).',
        status: 'unknown',
        lastDataAt: null,
        staleMs: null,
        problemSince: null,
        detail: 'Could not read the consumer ingest state.',
      })
    } else if (!wcState) {
      feeds.push({
        key: 'wc_consumer',
        label: 'WealthCharts stream consumer',
        measures: 'Fly consumer heartbeat (`wc_stream_ingest_state`).',
        status: 'no_data',
        lastDataAt: null,
        staleMs: null,
        problemSince: null,
        detail: 'The consumer has never written a health row.',
      })
    } else {
      const beat = ms(wcState.checked_at)
      const stale = beat == null ? null : now - beat

      let status: FeedStatus = 'healthy'
      let detail = `Consumer reporting healthy — heartbeat ${stale == null ? 'unknown' : humanAge(stale)}.`
      if (stale == null) {
        status = 'unknown'
        detail = 'Heartbeat timestamp is unreadable.'
      } else if (stale >= HEARTBEAT_DOWN_MS) {
        status = 'down'
        detail = `No consumer heartbeat for ${humanAge(stale).replace(' ago', '')} — the consumer is not running. `
          + 'Fills stop landing silently in this state.'
      } else if (stale >= HEARTBEAT_DEGRADED_MS) {
        status = 'degraded'
        detail = `Heartbeat is late (${humanAge(stale)}).`
      } else if (wcState.healthy !== true) {
        status = 'degraded'
        detail = `Consumer is alive but reporting UNHEALTHY${wcState.last_error ? `: ${String(wcState.last_error).slice(0, 200)}` : '.'}`
      } else if (Number(wcState.pending_count) > 0) {
        status = 'degraded'
        detail = `Consumer healthy but ${Number(wcState.pending_count)} message(s) pending — it is behind.`
      }
      feeds.push({
        key: 'wc_consumer',
        label: 'WealthCharts stream consumer',
        measures: 'Fly consumer heartbeat (`wc_stream_ingest_state`) — checked around the clock, not just market hours.',
        status,
        lastDataAt: beat == null ? null : new Date(beat).toISOString(),
        staleMs: stale,
        problemSince: status === 'down' || status === 'degraded'
          ? (beat == null ? null : new Date(beat).toISOString())
          : null,
        detail,
      })
    }

    feeds.push({
      key: 'wealthcharts',
      label: 'WealthCharts fills',
      measures: 'Newest row in `wc_fills`.',
      ...gradeFeed(
        wcFillRow ? ms((wcFillRow.rows[0] as any)?.t) : null,
        now,
        market.open,
        wcFillRow ? 'No WealthCharts fills have ever landed.' : null,
      ),
      ...(wcFillRow ? {} : { status: 'unknown' as FeedStatus, detail: 'Could not read wc_fills.' }),
    })

    const tsRow = tsFillRow?.rows?.[0] as any | undefined
    const tsWatermark = tsWatermarkRow?.rows?.[0] as any | undefined
    const tsCount = Number(tsRow?.n ?? 0)
    feeds.push({
      key: 'tradesea',
      label: 'Tradesea / Rithmic fills',
      measures: 'Newest row in `tradesea_fills`, fed by the Rithmic SFTP dump ingest.',
      ...gradeFeed(
        tsFillRow ? ms(tsRow?.t) : null,
        now,
        market.open,
        tsCount === 0
          ? 'The Rithmic SFTP fills ingest has never landed a row. This is a known gap, not a new outage — '
            + 'Tradesea accounts are excluded from inactivity closure for the same reason.'
          : null,
      ),
      ...(tsFillRow ? {} : { status: 'unknown' as FeedStatus, detail: 'Could not read tradesea_fills.' }),
    })

    feeds.push({
      key: 'tradesea_ingest',
      label: 'Tradesea SFTP dump ingest',
      measures: 'Newest clean dump watermark (`tradesea_fills_ingest_watermark`).',
      status: !tsWatermarkRow ? 'unknown' : tsWatermark ? 'healthy' : 'no_data',
      lastDataAt: tsWatermark ? (ms(tsWatermark.ingested_at) ? new Date(ms(tsWatermark.ingested_at)!).toISOString() : null) : null,
      staleMs: tsWatermark && ms(tsWatermark.ingested_at) ? now - ms(tsWatermark.ingested_at)! : null,
      problemSince: null,
      detail: !tsWatermarkRow
        ? 'Could not read the ingest watermark.'
        : tsWatermark
          ? `Last clean dump ingested ${humanAge(now - (ms(tsWatermark.ingested_at) ?? now))} (${Number(tsWatermark.fill_row_count) || 0} rows).`
          : 'No dump has ever been ingested cleanly, so no Tradesea fill window can be proven complete.',
    })

    const prov = provisioningRow?.rows?.[0] as any | undefined
    const provisioning = provisioningRow
      ? {
          available: true,
          stuckPending: Number(prov?.stuck_pending ?? 0),
          failed24h: Number(prov?.failed_24h ?? 0),
        }
      : { available: false, stuckPending: 0, failed24h: 0 }

    const RANK: Record<FeedStatus, number> = {
      down: 5, degraded: 4, unknown: 3, no_data: 2, idle_market_closed: 1, healthy: 0,
    }
    const overall = feeds.reduce<FeedStatus>(
      (worst, f) => (RANK[f.status] > RANK[worst] ? f.status : worst),
      'healthy',
    )

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.platform_health_view',
      result: 'success',
      detail: `overall=${overall} marketOpen=${market.open}`,
    })

    return supportJson({
      ok: true,
      checkedAt: new Date(now).toISOString(),
      marketOpen: market.open,
      marketNote: market.note,
      overall,
      feeds,
      provisioning,
    })
  } catch (error: any) {
    console.error('[SupportPlatformHealth] failed:', error?.message || error)
    return supportJson({ error: 'Platform health check failed' }, { status: 500 })
  }
}
