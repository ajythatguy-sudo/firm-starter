import 'server-only'

import { sql } from '@vercel/postgres'
import type { TradeseaLaunchEvent } from '@/lib/tradesea-launch-funnel'
import { pseudonymizeTradeseaLaunchSessionId } from '@/lib/tradesea-launch-pseudonym'

export async function recordTradeseaLaunchEvent(event: TradeseaLaunchEvent): Promise<void> {
  await sql.query(
    `INSERT INTO tradesea_launch_events (
       session_id, event_type, surface, placement, account_size, occurred_at
     ) VALUES ($1, $2, $3, $4, $5, NOW())`,
    [
      pseudonymizeTradeseaLaunchSessionId(event.sessionId),
      event.eventType,
      event.surface,
      event.metadata?.placement ?? null,
      event.metadata?.accountSize ?? null,
    ],
  )
}

export async function cleanupOldTradeseaLaunchEvents(
  daysOld = 180,
  batchSize = 10_000,
): Promise<number> {
  try {
    const result = await sql.query(
      `DELETE FROM tradesea_launch_events
        WHERE ctid IN (
          SELECT ctid
          FROM tradesea_launch_events
          WHERE occurred_at < NOW() - INTERVAL '1 day' * $1
          ORDER BY occurred_at ASC
          LIMIT $2
        )`,
      [daysOld, batchSize],
    )
    return result.rowCount ?? 0
  } catch (error: any) {

    if (error?.code !== '42P01') {
      console.error('[TradeSea launch analytics] cleanup error:', error?.message || error)
    }
    return 0
  }
}
