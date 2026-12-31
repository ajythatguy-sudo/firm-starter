import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { postEscalationAlert } from '@/lib/discord-bot-client'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()

    const { rows } = await sql`
      SELECT id, user_id, amount, created_at,
             max_mae_pct, profit_concentration_top1_pct,
             bot_like_instant_wins, hard_doublings_count, scheduled_event_instances,
             cross_account_hedge_instances
      FROM payout_requests
      WHERE status = 'paid'
        AND created_at > NOW() - INTERVAL '2 days'
        AND (
          max_mae_pct >= 50
          OR profit_concentration_top1_pct >= 75
          OR bot_like_instant_wins >= 5
          OR hard_doublings_count >= 5
          OR scheduled_event_instances >= 4
          OR cross_account_hedge_instances >= 2
        )
      ORDER BY created_at DESC
    `

    if (rows.length > 0) {
      const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
      const ids = rows.map(r => r.id).slice(0, 10).join(', ')

      await postEscalationAlert({
        category: 'payout_conduct_audit',
        surface: 'cron',
        summary:
          `⚠️ INVARIANT BREACH: ${rows.length} payout(s) PAID in the last 2 days despite a SEVERE conduct flag ` +
          `(total $${Math.round(total)}). The conduct DENY gate may have regressed — investigate before more pay out. ` +
          `Payout ids: ${ids}`,
      }).catch(() => {})
      console.error(
        `[Cron payout-conduct-audit] paid-despite-severe = ${rows.length} ($${Math.round(total)}): ${ids}`,
      )
    }

    return NextResponse.json({ ok: true, paidDespiteSevere: rows.length })
  } catch (error: any) {
    console.error('[Cron payout-conduct-audit] error:', error?.message || error)

    return NextResponse.json({ error: 'payout-conduct-audit failed', detail: error?.message }, { status: 200 })
  }
}
