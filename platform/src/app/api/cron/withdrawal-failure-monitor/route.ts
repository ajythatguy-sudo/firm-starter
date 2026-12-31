import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyCronAuth } from '@/lib/cron-auth'
import { getStalePayoutRequests, recordPayoutEvent } from '@/lib/db'

export const dynamic = 'force-dynamic'

const DISCORD_BOT_INTERNAL_URL = process.env.DISCORD_BOT_INTERNAL_URL || ''
const DISCORD_BOT_INTERNAL_SECRET = process.env.DISCORD_BOT_INTERNAL_SECRET || ''

const STALE_HOURS = 72

const PAGE_SUPPRESSION_HOURS = 24

const STALE_PAGE_EVENT = 'ops_alert'
const STALE_PAGE_STAGE = 'stale_page'

const MAX_ROWS_PER_STATUS = 4

const STATUS_GUIDANCE: Record<string, string> = {
  pending_review: 'admin-blocked — needs a decision from us',
  awaiting_kyc: 'trader-blocked — nudge the trader to finish identity verification',
  pending: 'awaiting automated evaluation — check the eval pipeline',
  approved: 'approved — waiting on a manual payment run',
  processing: 'rail claimed — reconcile the Mercury/Wise send leg',
}

const STATUS_ORDER = ['pending_review', 'awaiting_kyc', 'processing', 'approved', 'pending']

type StaleRow = Awaited<ReturnType<typeof getStalePayoutRequests>>[number]

async function recentlyPagedIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set<string>()
  try {
    const { rows } = await sql.query(
      `SELECT DISTINCT payout_request_id
         FROM payout_events
        WHERE event_type = $1
          AND stage = $2
          AND payout_request_id = ANY($3::text[])
          AND created_at > NOW() - ($4 || ' hours')::interval`,
      [STALE_PAGE_EVENT, STALE_PAGE_STAGE, ids, String(PAGE_SUPPRESSION_HOURS)],
    )
    return new Set(rows.map(r => String(r.payout_request_id)))
  } catch (err: any) {
    console.error('[cron/withdrawal-failure-monitor] suppression read failed (paging anyway):', err?.message)
    return new Set<string>()
  }
}

function groupByStatus(rows: StaleRow[]): Array<[string, StaleRow[]]> {

  const groups: Array<[string, StaleRow[]]> = []
  const indexByStatus: Record<string, number> = {}
  for (const row of rows) {
    const status = String(row.status || 'unknown')
    const at = indexByStatus[status]
    if (at === undefined) {
      indexByStatus[status] = groups.length
      groups.push([status, [row]])
    } else {
      groups[at][1].push(row)
    }
  }
  return groups.sort((a, b) => {
    const ai = STATUS_ORDER.indexOf(a[0])
    const bi = STATUS_ORDER.indexOf(b[0])

    return (ai < 0 ? STATUS_ORDER.length : ai) - (bi < 0 ? STATUS_ORDER.length : bi)
  })
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const stale = await getStalePayoutRequests(STALE_HOURS)
    if (stale.length === 0) {
      return NextResponse.json({ ok: true, stale: 0 })
    }

    const suppressed = await recentlyPagedIds(stale.map(s => s.id))
    const fresh = stale.filter(s => !suppressed.has(s.id))
    const byStatus = groupByStatus(stale)
    const counts = Object.fromEntries(byStatus.map(([status, rows]) => [status, rows.length]))

    if (fresh.length === 0) {

      console.log(
        `[cron/withdrawal-failure-monitor] ${stale.length} stuck payouts, all paged within ${PAGE_SUPPRESSION_HOURS}h — suppressed. `
        + byStatus.map(([status, rows]) => `${status}=${rows.length}`).join(' '),
      )
      return NextResponse.json({ ok: true, stale: stale.length, paged: 0, suppressed: stale.length, counts })
    }

    const freshIds = new Set(fresh.map(s => s.id))
    const sections = byStatus.map(([status, rows]) => {
      const guidance = STATUS_GUIDANCE[status] || 'no automatic exit — triage manually'
      const newRows = rows.filter(r => freshIds.has(r.id))
      const shown = newRows.slice(0, MAX_ROWS_PER_STATUS).map(r =>
        `  • payout ${r.id} (user ${r.userId}) — $${r.amount}, ${r.hoursOpen}h open`,
      )
      const hidden = rows.length - shown.length
      return [
        `${status} — ${rows.length} open (${guidance})`,
        ...shown,
        ...(hidden > 0 ? [`  …and ${hidden} more not listed.`] : []),
      ].join('\n')
    })

    const title = `Stuck payout requests (${stale.length} open >${STALE_HOURS}h, ${fresh.length} new)`
    const message = `Payout requests stuck in a non-terminal state for more than ${STALE_HOURS}h:\n\n${sections.join('\n\n')}`

    let paged = 0
    if (DISCORD_BOT_INTERNAL_URL && DISCORD_BOT_INTERNAL_SECRET) {
      let delivered = false
      try {

        const resp = await fetch(`${DISCORD_BOT_INTERNAL_URL.replace(/\/$/, '')}/escalation-alert`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${DISCORD_BOT_INTERNAL_SECRET}`,
          },
          body: JSON.stringify({
            category: 'ops_alert',
            surface: 'cron/withdrawal-failure-monitor',
            summary: `${title}\n\n${message}`.slice(0, 1000),
          }),
        })
        delivered = resp.ok
        if (!resp.ok) console.error(`[cron/withdrawal-failure-monitor] bot alert rejected: HTTP ${resp.status}`)
      } catch (err: any) {
        console.error('[cron/withdrawal-failure-monitor] bot alert failed:', err?.message)
      }

      if (delivered) {
        for (const row of fresh) {
          await recordPayoutEvent({
            payoutRequestId: row.id,
            eventType: STALE_PAGE_EVENT,
            stage: STALE_PAGE_STAGE,
            actor: 'cron/withdrawal-failure-monitor',
            actorKind: 'system',
            visibility: 'internal',
            message: `stale payout paged: status=${row.status}, ${row.hoursOpen}h open`,
          })
        }
        paged = fresh.length
      }
    } else {
      console.warn(`[cron/withdrawal-failure-monitor] ${stale.length} stuck payouts but no DISCORD_BOT_INTERNAL_URL — logging only`)
      console.warn(`${title}\n${message}`)
    }

    return NextResponse.json({
      ok: true,
      stale: stale.length,
      paged,
      suppressed: stale.length - fresh.length,
      counts,
    })
  } catch (err: any) {
    console.error('[cron/withdrawal-failure-monitor] failed:', err?.message)
    return NextResponse.json({ ok: true, error: err?.message }, { status: 200 })
  }
}
