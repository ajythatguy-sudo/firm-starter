import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { sql } from '@vercel/postgres'
import { ensureSchema } from '@/lib/db'
import { dispatchAutomation, repinDailyNextDueAt, repinWeeklyNextDueAt } from '@/lib/discord-automations'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  await ensureSchema()

  const { rows: due } = await sql.query(
    `UPDATE discord_automations
        SET next_due_at = next_due_at + (interval_minutes || ' minutes')::interval,
            updated_at  = NOW()
      WHERE id IN (
        SELECT id FROM discord_automations
         WHERE enabled = TRUE
           AND next_due_at IS NOT NULL
           AND next_due_at <= NOW()
         ORDER BY next_due_at ASC
         LIMIT 10
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, name, message_type, channel_id, body, params,
                interval_minutes, daily_local_time, daily_local_tz, weekly_dow`,
  )

  if (due.length === 0) {
    return NextResponse.json({ ok: true, sent: 0 })
  }

  let sent = 0
  let failed = 0

  for (const a of due) {
    const result = await dispatchAutomation(a)
    if (result.ok) sent++
    else failed++

    if (a.weekly_dow !== null && a.weekly_dow !== undefined) {
      await repinWeeklyNextDueAt(a.id)
    } else if (a.daily_local_time) {
      await repinDailyNextDueAt(a.id)
    }
  }

  return NextResponse.json({ ok: true, sent, failed, total: due.length })
}
